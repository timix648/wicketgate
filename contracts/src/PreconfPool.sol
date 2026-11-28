// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.24;

import {PQGuard} from "./lib/PQGuard.sol";
import {ExitAddress} from "./ExitAddress.sol";

/// @title PreconfPool
/// @notice Pays a rollup withdrawal before any batch contains it.
///
/// On a based rollup the inbox lives on QoreChain and every batch must consume it in order, so a
/// withdrawal's outcome is fixed the moment it is posted. Two bonded pre-confirmers re-execute the
/// inbox up to that entry and sign, with their ML-DSA-87 keys (checked on chain by the pqcVerify
/// precompile), that entry `inboxIndex` of `rollupKey` withdraws `amountUqor` to the exit address this
/// pool derives for (`beneficiary`, `salt`). With two signatures the pool pays the beneficiary at
/// once. When the batch is final and the chain pays the exit address, the pool sweeps it and is
/// repaid. If that has not happened by the signed deadline (the withdrawal was not real, or the
/// rollup stopped batching), the signers' locked bonds repay the pool instead.
///
/// The pool never pays more than the two signers lock: each locks half of every payout, so a false
/// pre-confirmation can cost the signers, never the pool. Nothing here touches Wicketgate's ExitPool,
/// its watchers or its lanes.
contract PreconfPool {
    bytes32 public constant PRECONF_TYPEHASH = keccak256("wicketgate.preconf.v1");
    bytes32 public constant OWNER_TYPEHASH = keccak256("wicketgate.preconf.owner.v1");
    uint256 public constant UQOR_TO_WEI = 1e12; // 1 QOR = 1e6 uqor = 1e18 wei
    uint64 public constant MIN_DEADLINE = 3600; // at least the challenge window from now
    uint64 public constant MAX_DEADLINE = 6 hours;
    uint64 public constant UNBOND_DELAY = 6 hours; // longer than any open pre-confirmation

    enum Status { None, Open, Settled, Defaulted }

    struct Signer {
        uint256 bond; // total bonded, including what is locked
        uint256 locked; // locked behind open payouts
        uint64 unbondAt; // 0 = not leaving
    }

    struct Preconf {
        address beneficiary;
        bytes32 salt;
        address signerA;
        address signerB;
        uint256 amountWei; // what the chain will pay the exit address
        uint256 paidWei; // what the beneficiary received (amount minus fee)
        uint256 lockedEach;
        uint64 deadline;
        Status status;
    }

    address public immutable owner;
    uint16 public immutable feeBps;
    uint256 public immutable maxPayoutWei;

    /// Liquidity that may pay new pre-confirmations (bonds are kept apart from it).
    uint256 public liquidity;
    uint256 public ownerNonce;
    mapping(address => Signer) public signers;
    mapping(bytes32 => Preconf) public preconfs; // id = keccak(rollupKey, inboxIndex)
    mapping(address => bytes32) public preconfOfExit;

    event Bonded(address indexed signer, uint256 amountWei, uint256 bondWei);
    event UnbondRequested(address indexed signer, uint64 at);
    event Unbonded(address indexed signer, uint256 amountWei);
    event Funded(address indexed from, uint256 amountWei);
    event Withdrawn(address indexed to, uint256 amountWei);
    event Preconfirmed(
        bytes32 indexed id, bytes32 indexed rollupKey, uint64 inboxIndex, address beneficiary, address exitAddr,
        uint256 amountWei, uint256 paidWei, address signerA, address signerB, uint64 deadline
    );
    event Settled(bytes32 indexed id, uint256 receivedWei);
    event Defaulted(bytes32 indexed id, uint256 slashedWei);
    event ClaimedUnconfirmed(address indexed beneficiary, address exitAddr, uint256 amountWei);

    error NotOwner();
    error NoProvenKey();
    error ZeroAmount();
    error StillLocked();
    error NotLeaving();
    error TooEarly();
    error SameSigner();
    error NotBonded(address signer);
    error AlreadyPreconfirmed();
    error BadDeadline();
    error TooLarge();
    error NoLiquidity();
    error BondTooSmall(address signer);
    error NotOpen();
    error NotPaidYet();
    error AlreadyPaid();
    error TransferFailed();

    constructor(address owner_, uint16 feeBps_, uint256 maxPayoutWei_) {
        require(feeBps_ <= 500, "fee above 5%");
        owner = owner_;
        feeBps = feeBps_;
        maxPayoutWei = maxPayoutWei_;
    }

    // =================================================================== liquidity

    /// @notice Anyone may add liquidity; it can only leave through the owner's ML-DSA-87 signature.
    function fund() external payable {
        if (msg.value == 0) revert ZeroAmount();
        liquidity += msg.value;
        emit Funded(msg.sender, msg.value);
    }

    receive() external payable {
        if (msg.sender.code.length == 0) {
            liquidity += msg.value;
            emit Funded(msg.sender, msg.value);
        }
        // sweeps from exit addresses arrive here too; settle() accounts for them
    }

    function ownerMessage(address to, uint256 amountWei, uint256 nonce) public view returns (bytes memory) {
        return abi.encode(OWNER_TYPEHASH, block.chainid, address(this), to, amountWei, nonce);
    }

    /// @notice Take idle liquidity out: needs the owner's ML-DSA-87 signature, not only its EVM key.
    function withdrawLiquidity(address payable to, uint256 amountWei, bytes calldata sig) external {
        if (msg.sender != owner) revert NotOwner();
        PQGuard.requireSigned(owner, ownerMessage(to, amountWei, ownerNonce), sig);
        ownerNonce++;
        if (amountWei > liquidity) revert NoLiquidity();
        liquidity -= amountWei;
        _send(to, amountWei);
        emit Withdrawn(to, amountWei);
    }

    // =================================================================== bonds

    /// @notice Become (or top up) a pre-confirmer. Needs an ML-DSA-87 key registered with proof of possession.
    function bond() external payable {
        if (msg.value == 0) revert ZeroAmount();
        if (!PQGuard.hasProvenKey(msg.sender)) revert NoProvenKey();
        Signer storage s = signers[msg.sender];
        s.bond += msg.value;
        s.unbondAt = 0;
        emit Bonded(msg.sender, msg.value, s.bond);
    }

    function requestUnbond() external {
        Signer storage s = signers[msg.sender];
        if (s.bond == 0) revert NotBonded(msg.sender);
        s.unbondAt = uint64(block.timestamp) + UNBOND_DELAY;
        emit UnbondRequested(msg.sender, s.unbondAt);
    }

    /// @notice Take the unlocked bond back after the delay. A leaving signer cannot pre-confirm.
    function unbond() external {
        Signer storage s = signers[msg.sender];
        if (s.unbondAt == 0) revert NotLeaving();
        if (block.timestamp < s.unbondAt) revert TooEarly();
        if (s.locked != 0) revert StillLocked();
        uint256 amt = s.bond;
        s.bond = 0;
        s.unbondAt = 0;
        _send(payable(msg.sender), amt);
        emit Unbonded(msg.sender, amt);
    }

    function freeBond(address signer) public view returns (uint256) {
        Signer storage s = signers[signer];
        return s.unbondAt != 0 ? 0 : s.bond - s.locked;
    }

    // =================================================================== pre-confirmations

    function preconfId(bytes32 rollupKey, uint64 inboxIndex) public pure returns (bytes32) {
        return keccak256(abi.encode(rollupKey, inboxIndex));
    }

    /// @notice What the two pre-confirmers vouch for: inbox entry `inboxIndex` of `rollupKey`
    /// withdraws `amountUqor` to the exit address this pool derives for (`beneficiary`, `salt`).
    struct Terms {
        bytes32 rollupKey;
        uint64 inboxIndex;
        address payable beneficiary;
        uint256 amountUqor;
        bytes32 salt;
        uint64 deadline;
    }

    /// @notice The bytes each pre-confirmer signs with its ML-DSA-87 key.
    function preconfMessage(Terms memory t) public view returns (bytes memory) {
        return abi.encode(
            PRECONF_TYPEHASH, block.chainid, address(this), t.rollupKey, t.inboxIndex, t.beneficiary, t.amountUqor, t.salt, t.deadline
        );
    }

    /// @notice Where the rollup withdrawal must be paid for this pool to be repaid.
    function exitAddressFor(address beneficiary, bytes32 salt) public view returns (address) {
        bytes32 h = keccak256(
            abi.encodePacked(bytes1(0xff), address(this), _exitSalt(beneficiary, salt), keccak256(type(ExitAddress).creationCode))
        );
        return address(uint160(uint256(h)));
    }

    /// @notice Pay a withdrawal that two bonded pre-confirmers have signed for. Anyone may submit it.
    function pay(Terms calldata t, address signerA, bytes calldata sigA, address signerB, bytes calldata sigB)
        external
        returns (bytes32 id)
    {
        if (signerA == signerB) revert SameSigner();
        id = preconfId(t.rollupKey, t.inboxIndex);
        if (preconfs[id].status != Status.None) revert AlreadyPreconfirmed();
        if (t.deadline < block.timestamp + MIN_DEADLINE || t.deadline > block.timestamp + MAX_DEADLINE) revert BadDeadline();
        uint256 amountWei = t.amountUqor * UQOR_TO_WEI;
        if (amountWei == 0) revert ZeroAmount();
        if (amountWei > maxPayoutWei) revert TooLarge();

        bytes memory m = preconfMessage(t);
        PQGuard.requireSigned(signerA, m, sigA);
        PQGuard.requireSigned(signerB, m, sigB);

        // each signer locks half (rounded up), so together they cover everything paid out
        uint256 lockedEach = (amountWei + 1) / 2;
        _lock(signerA, lockedEach);
        _lock(signerB, lockedEach);

        uint256 payout = amountWei - (amountWei * feeBps) / 10_000;
        if (payout > liquidity) revert NoLiquidity();
        liquidity -= payout;
        _record(id, t, signerA, signerB, amountWei, payout, lockedEach);
        _send(t.beneficiary, payout);
    }

    function _record(
        bytes32 id,
        Terms calldata t,
        address signerA,
        address signerB,
        uint256 amountWei,
        uint256 payout,
        uint256 lockedEach
    ) private {
        address exitAddr = exitAddressFor(t.beneficiary, t.salt);
        if (preconfOfExit[exitAddr] != bytes32(0)) revert AlreadyPreconfirmed();
        preconfOfExit[exitAddr] = id;
        preconfs[id] = Preconf({
            beneficiary: t.beneficiary,
            salt: t.salt,
            signerA: signerA,
            signerB: signerB,
            amountWei: amountWei,
            paidWei: payout,
            lockedEach: lockedEach,
            deadline: t.deadline,
            status: Status.Open
        });
        _announce(id, t.rollupKey, t.inboxIndex, exitAddr);
    }

    function _announce(bytes32 id, bytes32 rollupKey, uint64 inboxIndex, address exitAddr) private {
        Preconf storage p = preconfs[id];
        emit Preconfirmed(
            id, rollupKey, inboxIndex, p.beneficiary, exitAddr, p.amountWei, p.paidWei, p.signerA, p.signerB, p.deadline
        );
    }

    /// @notice The chain has paid the exit address: sweep it into the pool and free the bonds. Anyone may call.
    function settle(bytes32 id) external {
        Preconf storage p = preconfs[id];
        if (p.status != Status.Open) revert NotOpen();
        address exitAddr = exitAddressFor(p.beneficiary, p.salt);
        if (exitAddr.balance < p.amountWei) revert NotPaidYet();
        uint256 received = _sweep(p.beneficiary, p.salt, exitAddr);
        p.status = Status.Settled;
        liquidity += received; // the payout back plus the fee
        signers[p.signerA].locked -= p.lockedEach;
        signers[p.signerB].locked -= p.lockedEach;
        emit Settled(id, received);
    }

    /// @notice Past the deadline and still unpaid: the signers' locked bonds repay the pool. Anyone may call.
    function markDefault(bytes32 id) external {
        Preconf storage p = preconfs[id];
        if (p.status != Status.Open) revert NotOpen();
        if (block.timestamp <= p.deadline) revert TooEarly();
        address exitAddr = exitAddressFor(p.beneficiary, p.salt);
        if (exitAddr.balance >= p.amountWei) revert AlreadyPaid();
        p.status = Status.Defaulted;
        uint256 slashed = _slash(p.signerA, p.lockedEach) + _slash(p.signerB, p.lockedEach);
        liquidity += slashed;
        emit Defaulted(id, slashed);
    }

    /// @notice A late payment after a default still reaches someone: the beneficiary already has its
    /// money, so whatever the chain paid goes to the pool (which then owes nothing to anyone).
    function sweepLate(bytes32 id) external {
        Preconf storage p = preconfs[id];
        if (p.status != Status.Defaulted) revert NotOpen();
        address exitAddr = exitAddressFor(p.beneficiary, p.salt);
        uint256 received = _sweep(p.beneficiary, p.salt, exitAddr);
        liquidity += received;
    }

    /// @notice A withdrawal that reached its exit address without ever being pre-confirmed (no signer
    /// vouched in time) belongs to its beneficiary: anyone may send it there. The exit is then sealed,
    /// so a signature made earlier can never be used to pay it a second time.
    bytes32 public constant CLAIMED = keccak256("wicketgate.preconf.claimed");

    function claimUnconfirmed(address payable beneficiary, bytes32 salt) external returns (uint256 amount) {
        address exitAddr = exitAddressFor(beneficiary, salt);
        if (preconfOfExit[exitAddr] != bytes32(0)) revert AlreadyPreconfirmed();
        if (exitAddr.balance == 0) revert NotPaidYet();
        preconfOfExit[exitAddr] = CLAIMED;
        amount = _sweep(beneficiary, salt, exitAddr);
        _send(beneficiary, amount);
        emit ClaimedUnconfirmed(beneficiary, exitAddr, amount);
    }

    // =================================================================== internals

    function _lock(address signer, uint256 amt) private {
        if (!PQGuard.hasProvenKey(signer)) revert NotBonded(signer);
        if (freeBond(signer) < amt) revert BondTooSmall(signer);
        signers[signer].locked += amt;
    }

    function _slash(address signer, uint256 amt) private returns (uint256) {
        Signer storage s = signers[signer];
        s.locked -= amt;
        s.bond -= amt;
        return amt;
    }

    function _exitSalt(address beneficiary, bytes32 salt) private pure returns (bytes32) {
        return keccak256(abi.encode(beneficiary, salt));
    }

    function _sweep(address beneficiary, bytes32 salt, address exitAddr) private returns (uint256) {
        if (exitAddr.code.length == 0) {
            new ExitAddress{salt: _exitSalt(beneficiary, salt)}();
        }
        return ExitAddress(payable(exitAddr)).sweep(payable(address(this)));
    }

    function _send(address payable to, uint256 amt) private {
        (bool ok,) = to.call{value: amt}("");
        if (!ok) revert TransferFailed();
    }
}
