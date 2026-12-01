// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.24;

interface ILanePool {
    function deposit() external payable returns (uint256 minted);
    function withdraw(uint256 shareAmount) external returns (uint256 amount);
}

interface ILaneHub {
    function rollupOfPool(address pool) external view returns (bytes32);
}

/// @notice A one-use address that only the box can empty (CREATE2, like ExitAddress).
contract Slot {
    address public immutable box;
    error NotBox();
    constructor() { box = msg.sender; }
    function sweep(address payable to) external returns (uint256 amount) {
        if (msg.sender != box) revert NotBox();
        amount = address(this).balance;
        (bool ok,) = to.call{value: amount}("");
        require(ok);
    }
    receive() external payable {}
}

/// @title LiquidityBox
/// @notice Lets a QoreX user provide liquidity to any Wicketgate pool with plain QOR transfers only,
/// since QoreX signs a transfer for a website but not yet an EVM or cross-VM call.
///
/// Deposit: the user's browser derives a secret `s` for (user, pool) from the user's Wicketgate backup.
/// QoreX sends QOR to depositSlot(user, pool, C) with C = keccak(keccak(s)); then anyone calls
/// fundFor(user, pool, C), which moves it into the pool and credits the user's shares.
///
/// Withdraw: QoreX sends any small amount to withdrawSlot(user, pool, h) with h = keccak(s). That address
/// cannot be computed without the backup, so nobody else can ask for the withdrawal. Then anyone calls
/// withdrawFor(user, pool, h): the contract checks keccak(h) == C and pays the user's whole position,
/// plus what was sent to the slot, to the user. The commitment is then cleared, so the next deposit
/// uses a fresh secret and a revealed h is never usable again. Funds only ever move to `user`.
contract LiquidityBox {
    ILanePool public immutable mainPool;
    ILaneHub public immutable hub;
    /// @notice A second LaneHub whose lanes the box also serves (LaneHub v2: lanes opened from QoreX); zero for none.
    ILaneHub public immutable hub2;

    mapping(address => mapping(address => uint256)) public sharesOf; // user => pool => shares
    mapping(address => mapping(address => bytes32)) public commitOf; // user => pool => keccak(keccak(s))
    mapping(address => mapping(address => uint256)) public roundOf;  // user => pool => withdrawals made

    bool private _entered;

    event Funded(address indexed user, address indexed pool, uint256 amountWei, uint256 shares);
    event Withdrawn(address indexed user, address indexed pool, uint256 shares, uint256 amountWei);

    error UnknownPool();
    error NothingToMove();
    error WrongCommit();
    error Reentry();
    error TransferFailed();

    modifier nonReentrant() {
        if (_entered) revert Reentry();
        _entered = true;
        _;
        _entered = false;
    }

    constructor(ILanePool mainPool_, ILaneHub hub_, ILaneHub hub2_) {
        mainPool = mainPool_;
        hub = hub_;
        hub2 = hub2_;
    }

    /// @notice Pools the box serves: Wicketgate's main pool and every lane opened through either LaneHub.
    function isPool(address pool) public view returns (bool) {
        return pool == address(mainPool) || hub.rollupOfPool(pool) != bytes32(0)
            || (address(hub2) != address(0) && hub2.rollupOfPool(pool) != bytes32(0));
    }

    function _salt(uint8 kind, address user, address pool, bytes32 tag) private pure returns (bytes32) {
        return keccak256(abi.encode("wicketgate.liquidity-box.v1", kind, user, pool, tag));
    }

    function _slot(bytes32 salt) private view returns (address) {
        return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), salt, keccak256(type(Slot).creationCode))))));
    }

    /// @notice Where QoreX sends the QOR to add to `pool` for `user` (C = keccak(keccak(secret))).
    function depositSlot(address user, address pool, bytes32 commit) public view returns (address) {
        return _slot(_salt(0, user, pool, commit));
    }

    /// @notice Where QoreX sends a small amount to ask for the withdrawal (h = keccak(secret)).
    function withdrawSlot(address user, address pool, bytes32 h) public view returns (address) {
        return _slot(_salt(1, user, pool, h));
    }

    function _empty(bytes32 salt) private returns (uint256) {
        address s = _slot(salt);
        if (s.code.length == 0) {
            address made = address(new Slot{salt: salt}());
            require(made == s);
        }
        return Slot(payable(s)).sweep(payable(address(this)));
    }

    /// @notice Move what arrived at depositSlot(user, pool, commit) into `pool`, credited to `user`. Anyone may call.
    function fundFor(address user, address pool, bytes32 commit) external nonReentrant returns (uint256 minted) {
        if (!isPool(pool)) revert UnknownPool();
        bytes32 current = commitOf[user][pool];
        if (current != bytes32(0) && current != commit) revert WrongCommit();
        if (commit == bytes32(0)) revert WrongCommit();
        uint256 amount = _empty(_salt(0, user, pool, commit));
        if (amount == 0) revert NothingToMove();
        commitOf[user][pool] = commit;
        minted = ILanePool(pool).deposit{value: amount}();
        sharesOf[user][pool] += minted;
        emit Funded(user, pool, amount, minted);
    }

    /// @notice Pay `user`'s whole position in `pool` to `user`, once the user has asked through
    /// withdrawSlot(user, pool, h). Anyone may call; the money goes to `user` only.
    function withdrawFor(address user, address pool, bytes32 h) external nonReentrant returns (uint256 paid) {
        bytes32 commit = commitOf[user][pool];
        if (commit == bytes32(0) || keccak256(abi.encode(h)) != commit) revert WrongCommit();
        uint256 asked = _empty(_salt(1, user, pool, h));
        if (asked == 0) revert NothingToMove(); // the user's own request transfer, the only trigger
        uint256 shares = sharesOf[user][pool];
        sharesOf[user][pool] = 0;
        commitOf[user][pool] = bytes32(0);
        roundOf[user][pool] += 1;
        uint256 amount = shares == 0 ? 0 : ILanePool(pool).withdraw(shares);
        paid = amount + asked;
        (bool ok,) = payable(user).call{value: paid}("");
        if (!ok) revert TransferFailed();
        emit Withdrawn(user, pool, shares, amount);
    }

    receive() external payable {}
}
