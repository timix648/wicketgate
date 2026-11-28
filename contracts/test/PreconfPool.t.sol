// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {PreconfPool} from "../src/PreconfPool.sol";
import {PQGuard} from "../src/lib/PQGuard.sol";
import {MockPQC} from "./utils/MockPQC.sol";

/// The pre-confirmation pool against simulated PQC precompiles (the same MockPQC the ExitPool tests use).
contract PreconfPoolTest is Test {
    address constant VERIFY = 0x0000000000000000000000000000000000000a01;
    address constant STATUS = 0x0000000000000000000000000000000000000a02;

    PreconfPool pool;
    address owner = makeAddr("owner");
    address sA = makeAddr("signerA");
    address sB = makeAddr("signerB");
    address sC = makeAddr("signerC");
    address payable user = payable(makeAddr("user"));
    bytes32 constant ROLLUP = keccak256("wicketgate-pay");
    bytes32 constant SALT = keccak256("salt-1");

    function setUp() public {
        MockPQC impl = new MockPQC();
        vm.etch(VERIFY, address(impl).code);
        vm.etch(STATUS, address(impl).code);
        for (uint256 i = 0; i < 4; i++) giveKey([owner, sA, sB, sC][i]);
        pool = new PreconfPool(owner, 50, 20 ether); // 0.5% fee, at most 20 QOR per payout
        vm.deal(address(this), 1000 ether);
        pool.fund{value: 100 ether}();
        _bond(sA, 50 ether);
        _bond(sB, 50 ether);
        vm.warp(1_800_000_000);
    }

    // ---------------------------------------------------------------- helpers

    function pubkeyOf(address a) internal pure returns (bytes memory pk) {
        pk = new bytes(2592);
        bytes32 h = keccak256(abi.encode("pk", a));
        assembly { mstore(add(pk, 32), h) }
    }

    function giveKey(address a) internal {
        MockPQC(STATUS).setKey(a, true, 1, pubkeyOf(a), true);
    }

    function sign(address a, bytes memory m) internal pure returns (bytes memory sig) {
        sig = new bytes(4627);
        bytes32 h = keccak256(abi.encode(keccak256(pubkeyOf(a)), keccak256(m)));
        assembly { mstore(add(sig, 32), h) }
    }

    function _bond(address s, uint256 amt) internal {
        vm.deal(s, amt);
        vm.prank(s);
        pool.bond{value: amt}();
    }

    function _deadline() internal view returns (uint64) {
        return uint64(block.timestamp + 2 hours);
    }

    function T(uint64 idx, address payable who, uint256 uqor, bytes32 salt, uint64 dl) internal pure returns (PreconfPool.Terms memory) {
        return PreconfPool.Terms(ROLLUP, idx, who, uqor, salt, dl);
    }

    function _pay(uint64 idx, uint256 uqor) internal returns (bytes32) {
        PreconfPool.Terms memory t = T(idx, user, uqor, SALT, _deadline());
        bytes memory m = pool.preconfMessage(t);
        return pool.pay(t, sA, sign(sA, m), sB, sign(sB, m));
    }

    // ---------------------------------------------------------------- honest path

    function test_paysAtOnceAndIsRepaidByTheChain() public {
        bytes32 id = _pay(128, 2_500_000); // 2.5 QOR
        assertEq(user.balance, 2.5 ether - (2.5 ether * 50) / 10_000, "user paid minus fee, before any batch");
        (,,,, uint256 amountWei, uint256 paidWei, uint256 lockedEach,, PreconfPool.Status st) = pool.preconfs(id);
        assertEq(amountWei, 2.5 ether);
        assertEq(uint8(st), uint8(PreconfPool.Status.Open));
        (, uint256 lockedA,) = pool.signers(sA);
        assertEq(lockedA, lockedEach);
        assertEq(lockedEach * 2 >= amountWei, true, "the two bonds cover the whole payout");

        // the batch finalises and the chain pays the exit address
        address exitAddr = pool.exitAddressFor(user, SALT);
        vm.deal(exitAddr, 2.5 ether);
        uint256 before = pool.liquidity();
        pool.settle(id);
        assertEq(pool.liquidity(), before + 2.5 ether, "repaid in full, fee included");
        assertGt(pool.liquidity(), 100 ether - paidWei + paidWei, "the pool earned the fee");
        (, lockedA,) = pool.signers(sA);
        assertEq(lockedA, 0, "bonds unlocked");
    }

    // ---------------------------------------------------------------- never pre-confirmed

    function test_anUnconfirmedWithdrawalStillReachesItsOwnerAndSealsTheExit() public {
        address exitAddr = pool.exitAddressFor(user, SALT);
        vm.expectRevert(PreconfPool.NotPaidYet.selector);
        pool.claimUnconfirmed(user, SALT);
        // no signer vouched; the batch finalises and the chain pays the exit address
        vm.deal(exitAddr, 1 ether);
        uint256 liq = pool.liquidity();
        vm.prank(address(0xBEEF)); // anyone may send it on
        assertEq(pool.claimUnconfirmed(user, SALT), 1 ether);
        assertEq(user.balance, 1 ether, "the owner has the withdrawal");
        assertEq(pool.liquidity(), liq, "the pool's liquidity is untouched");
        // a signature made earlier can no longer pay it a second time
        PreconfPool.Terms memory t = T(9, user, 1_000_000, SALT, _deadline());
        bytes memory m = pool.preconfMessage(t);
        bytes memory a = sign(sA, m);
        bytes memory b = sign(sB, m);
        vm.expectRevert(PreconfPool.AlreadyPreconfirmed.selector);
        pool.pay(t, sA, a, sB, b);
    }

    function test_aPreconfirmedExitCannotBeClaimedAsUnconfirmed() public {
        _pay(10, 1_000_000);
        vm.deal(pool.exitAddressFor(user, SALT), 1 ether);
        vm.expectRevert(PreconfPool.AlreadyPreconfirmed.selector);
        pool.claimUnconfirmed(user, SALT);
    }

    // ---------------------------------------------------------------- a false pre-confirmation

    function test_fakeWithdrawalSlashesTheSignersNotThePool() public {
        bytes32 id = _pay(7, 10_000_000); // 10 QOR, never actually paid by the chain
        vm.expectRevert(PreconfPool.TooEarly.selector);
        pool.markDefault(id);
        vm.expectRevert(PreconfPool.NotPaidYet.selector);
        pool.settle(id);

        vm.warp(block.timestamp + 3 hours);
        uint256 liqBefore = pool.liquidity();
        pool.markDefault(id);
        assertEq(pool.liquidity(), liqBefore + 10 ether, "the slashed bonds repay the pool");
        assertEq(liqBefore + 10 ether >= 100 ether - 0.05 ether, true, "the pool lost nothing but kept the fee");
        (uint256 bondA,,) = pool.signers(sA);
        assertEq(bondA, 45 ether, "signer A lost its half");
        (uint256 bondB,,) = pool.signers(sB);
        assertEq(bondB, 45 ether, "signer B lost its half");
    }

    function test_latePaymentAfterDefaultGoesToThePool() public {
        bytes32 id = _pay(9, 4_000_000);
        vm.warp(block.timestamp + 3 hours);
        pool.markDefault(id);
        vm.deal(pool.exitAddressFor(user, SALT), 4 ether);
        uint256 before = pool.liquidity();
        pool.sweepLate(id);
        assertEq(pool.liquidity(), before + 4 ether);
    }

    // ---------------------------------------------------------------- refusals

    function test_refusesAForgedSignature() public {
        uint64 dl = _deadline();
        bytes memory m = pool.preconfMessage(T(1, user, 1_000_000, SALT, dl));
        bytes memory forged = sign(sC, m); // signed by someone else's key
        vm.expectRevert(abi.encodeWithSelector(PQGuard.BadSignature.selector, sB));
        pool.pay(T(1, user, 1_000_000, SALT, dl), sA, sign(sA, m), sB, forged);
    }

    function test_refusesASignatureOverDifferentTerms() public {
        uint64 dl = _deadline();
        bytes memory honest = pool.preconfMessage(T(1, user, 1_000_000, SALT, dl));
        // the same signatures cannot pay a larger amount or a different person
        vm.expectRevert(abi.encodeWithSelector(PQGuard.BadSignature.selector, sA));
        pool.pay(T(1, user, 9_000_000, SALT, dl), sA, sign(sA, honest), sB, sign(sB, honest));
        vm.expectRevert(abi.encodeWithSelector(PQGuard.BadSignature.selector, sA));
        pool.pay(T(1, payable(makeAddr("thief")), 1_000_000, SALT, dl), sA, sign(sA, honest), sB, sign(sB, honest));
    }

    function test_refusesOneSignerTwice() public {
        uint64 dl = _deadline();
        bytes memory m = pool.preconfMessage(T(1, user, 1_000_000, SALT, dl));
        vm.expectRevert(PreconfPool.SameSigner.selector);
        pool.pay(T(1, user, 1_000_000, SALT, dl), sA, sign(sA, m), sA, sign(sA, m));
    }

    function test_refusesPayingTheSameInboxEntryTwice() public {
        _pay(5, 1_000_000);
        uint64 dl = _deadline();
        bytes memory m = pool.preconfMessage(T(5, user, 1_000_000, keccak256("other"), dl));
        vm.expectRevert(PreconfPool.AlreadyPreconfirmed.selector);
        pool.pay(T(5, user, 1_000_000, keccak256("other"), dl), sA, sign(sA, m), sB, sign(sB, m));
    }

    function test_refusesAnUnbondedSigner() public {
        uint64 dl = _deadline();
        bytes memory m = pool.preconfMessage(T(1, user, 1_000_000, SALT, dl));
        vm.expectRevert(abi.encodeWithSelector(PreconfPool.BondTooSmall.selector, sC));
        pool.pay(T(1, user, 1_000_000, SALT, dl), sA, sign(sA, m), sC, sign(sC, m));
    }

    function test_refusesMoreThanTheBondsCover() public {
        PreconfPool big = new PreconfPool(owner, 50, 100 ether);
        big.fund{value: 200 ether}();
        vm.deal(sA, 5 ether); vm.prank(sA); big.bond{value: 5 ether}();
        vm.deal(sB, 5 ether); vm.prank(sB); big.bond{value: 5 ether}();
        uint64 dl = _deadline();
        bytes memory m = big.preconfMessage(T(1, user, 20_000_000, SALT, dl)); // 20 QOR > 2 x 5 QOR
        vm.expectRevert(abi.encodeWithSelector(PreconfPool.BondTooSmall.selector, sA));
        big.pay(T(1, user, 20_000_000, SALT, dl), sA, sign(sA, m), sB, sign(sB, m));
    }

    function test_refusesAboveTheCapAndBadDeadlines() public {
        uint64 dl = _deadline();
        bytes memory m = pool.preconfMessage(T(1, user, 21_000_000, SALT, dl));
        vm.expectRevert(PreconfPool.TooLarge.selector);
        pool.pay(T(1, user, 21_000_000, SALT, dl), sA, sign(sA, m), sB, sign(sB, m));
        uint64 soon = uint64(block.timestamp + 10 minutes); // shorter than the challenge window
        m = pool.preconfMessage(T(1, user, 1_000_000, SALT, soon));
        vm.expectRevert(PreconfPool.BadDeadline.selector);
        pool.pay(T(1, user, 1_000_000, SALT, soon), sA, sign(sA, m), sB, sign(sB, m));
    }

    function test_aLeavingSignerCannotPreconfirmAndCannotTakeLockedBond() public {
        bytes32 id = _pay(3, 2_000_000);
        vm.prank(sA);
        pool.requestUnbond();
        uint64 dl = _deadline();
        bytes memory m = pool.preconfMessage(T(4, user, 1_000_000, keccak256("s4"), dl));
        vm.expectRevert(abi.encodeWithSelector(PreconfPool.BondTooSmall.selector, sA));
        pool.pay(T(4, user, 1_000_000, keccak256("s4"), dl), sA, sign(sA, m), sB, sign(sB, m));
        vm.warp(block.timestamp + 7 hours);
        vm.prank(sA);
        vm.expectRevert(PreconfPool.StillLocked.selector);
        pool.unbond();
        vm.deal(pool.exitAddressFor(user, SALT), 2 ether);
        pool.settle(id);
        vm.prank(sA);
        pool.unbond();
        assertEq(sA.balance, 50 ether, "bond returned once nothing is locked");
    }

    function test_liquidityLeavesOnlyWithTheOwnersPostQuantumSignature() public {
        address payable to = payable(makeAddr("treasury"));
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(PQGuard.BadSignature.selector, owner));
        pool.withdrawLiquidity(to, 1 ether, new bytes(4627)); // a stolen EVM key alone is not enough
        bytes memory m = pool.ownerMessage(to, 1 ether, pool.ownerNonce());
        vm.prank(owner);
        pool.withdrawLiquidity(to, 1 ether, sign(owner, m));
        assertEq(to.balance, 1 ether);
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(PQGuard.BadSignature.selector, owner));
        pool.withdrawLiquidity(to, 1 ether, sign(owner, m)); // the nonce moved: no replay
    }

    function test_bondNeedsAProvenKey() public {
        address noKey = makeAddr("noKey");
        vm.deal(noKey, 1 ether);
        vm.prank(noKey);
        vm.expectRevert(PreconfPool.NoProvenKey.selector);
        pool.bond{value: 1 ether}();
    }

    /// Fuzz: whatever is paid and however it ends, the pool's liquidity never ends below where it started.
    function testFuzz_poolNeverLoses(uint64 idx, uint32 uqor, bool chainPays) public {
        uqor = uint32(bound(uqor, 1, 20_000_000));
        uint256 start = pool.liquidity();
        bytes32 id = _pay(idx, uqor);
        if (chainPays) {
            vm.deal(pool.exitAddressFor(user, SALT), uint256(uqor) * 1e12);
            pool.settle(id);
        } else {
            vm.warp(block.timestamp + 3 hours);
            pool.markDefault(id);
        }
        assertGe(pool.liquidity(), start, "never below the starting liquidity");
    }
}
