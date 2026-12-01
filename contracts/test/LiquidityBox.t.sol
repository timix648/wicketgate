// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {ExitPool} from "../src/ExitPool.sol";
import {WatcherRegistry} from "../src/WatcherRegistry.sol";
import {LiquidityBox, ILanePool, ILaneHub} from "../src/LiquidityBox.sol";

contract FakeHub is ILaneHub {
    mapping(address => bytes32) public r;
    function add(address pool) external { r[pool] = keccak256("lane"); }
    function rollupOfPool(address pool) external view returns (bytes32) { return r[pool]; }
}

contract LiquidityBoxTest is Test {
    ExitPool pool;
    ExitPool lane;
    FakeHub hub;
    LiquidityBox box;
    address user = address(0xA11CE);
    address stranger = address(0xBAD);
    bytes32 constant SECRET = keccak256("the user's backup-derived secret");

    function setUp() public {
        WatcherRegistry reg = new WatcherRegistry(address(1), address(2), 1 ether, 3600);
        pool = new ExitPool(address(1), address(2), reg);
        WatcherRegistry reg2 = new WatcherRegistry(address(1), address(2), 1 ether, 3600);
        lane = new ExitPool(address(1), address(2), reg2);
        hub = new FakeHub();
        hub.add(address(lane));
        box = new LiquidityBox(ILanePool(address(pool)), hub, ILaneHub(address(0)));
        vm.deal(user, 100 ether);
        vm.deal(stranger, 100 ether);
    }

    function _h(bytes32 s) internal pure returns (bytes32) { return keccak256(abi.encode(s)); }
    function _c(bytes32 s) internal pure returns (bytes32) { return keccak256(abi.encode(_h(s))); }

    /// QoreX's plain transfer to an address (a bank send: no code runs)
    function _send(address from, address to, uint256 amt) internal {
        vm.prank(from);
        (bool ok,) = to.call{value: amt}("");
        require(ok);
    }

    function _deposit(address p, uint256 amt) internal {
        _send(user, box.depositSlot(user, p, _c(SECRET)), amt);
        vm.prank(stranger); // anyone may move it in
        box.fundFor(user, p, _c(SECRET));
    }

    function test_depositThenWithdrawReturnsEverythingToTheUser() public {
        _deposit(address(pool), 10 ether);
        assertGt(box.sharesOf(user, address(pool)), 0);
        assertEq(address(pool).balance, 10 ether);
        uint256 before = user.balance;
        _send(user, box.withdrawSlot(user, address(pool), _h(SECRET)), 0.01 ether);
        vm.prank(stranger);
        box.withdrawFor(user, address(pool), _h(SECRET));
        assertApproxEqAbs(user.balance, before + 10 ether, 1e9, "the position and the request come back to the user");
        assertEq(box.sharesOf(user, address(pool)), 0);
        assertEq(stranger.balance, 100 ether, "the caller gets nothing");
    }

    function test_aStrangerCannotTriggerAWithdrawalWithoutTheSecret() public {
        _deposit(address(pool), 10 ether);
        bytes32 c = box.commitOf(user, address(pool)); // public on chain
        // the commitment is public, but the withdraw address needs h, which is never published before use
        vm.startPrank(stranger);
        vm.expectRevert(LiquidityBox.WrongCommit.selector);
        box.withdrawFor(user, address(pool), c);
        vm.expectRevert(LiquidityBox.WrongCommit.selector);
        box.withdrawFor(user, address(pool), keccak256("a guess"));
        vm.stopPrank();
        assertGt(box.sharesOf(user, address(pool)), 0, "the position is untouched");
    }

    function test_noWithdrawalWithoutTheUsersRequestTransfer() public {
        _deposit(address(pool), 10 ether);
        vm.expectRevert(LiquidityBox.NothingToMove.selector);
        box.withdrawFor(user, address(pool), _h(SECRET));
    }

    function test_aRevealedSecretIsNeverUsableAgain() public {
        _deposit(address(pool), 10 ether);
        _send(user, box.withdrawSlot(user, address(pool), _h(SECRET)), 0.01 ether);
        box.withdrawFor(user, address(pool), _h(SECRET)); // h is now public
        // the user deposits again with the next round's secret
        bytes32 s2 = keccak256(abi.encode(SECRET, uint256(1)));
        _send(user, box.depositSlot(user, address(pool), _c(s2)), 5 ether);
        box.fundFor(user, address(pool), _c(s2));
        // a stranger replays the old h and pays the old withdraw slot: refused
        _send(stranger, box.withdrawSlot(user, address(pool), _h(SECRET)), 0.01 ether);
        vm.prank(stranger);
        vm.expectRevert(LiquidityBox.WrongCommit.selector);
        box.withdrawFor(user, address(pool), _h(SECRET));
        assertGt(box.sharesOf(user, address(pool)), 0);
    }

    function test_aStrangerCannotReplaceTheCommitmentOfAnOpenPosition() public {
        _deposit(address(pool), 10 ether);
        bytes32 mine = keccak256("stranger's own secret");
        _send(stranger, box.depositSlot(user, address(pool), _c(mine)), 1 ether);
        vm.prank(stranger);
        vm.expectRevert(LiquidityBox.WrongCommit.selector);
        box.fundFor(user, address(pool), _c(mine));
    }

    function test_depositsAddUpAndWorkForLanes() public {
        _deposit(address(lane), 3 ether);
        _deposit(address(lane), 2 ether);
        assertEq(address(lane).balance, 5 ether);
        uint256 before = user.balance;
        _send(user, box.withdrawSlot(user, address(lane), _h(SECRET)), 0.01 ether);
        box.withdrawFor(user, address(lane), _h(SECRET));
        assertApproxEqAbs(user.balance, before + 5 ether, 1e9);
    }

    function test_refusesUnknownPoolsAndEmptySlots() public {
        address fake = address(new FakeHub());
        vm.expectRevert(LiquidityBox.UnknownPool.selector);
        box.fundFor(user, fake, _c(SECRET));
        vm.expectRevert(LiquidityBox.NothingToMove.selector);
        box.fundFor(user, address(pool), _c(SECRET));
    }

    function testFuzz_moneyOnlyEverReachesTheUser(uint96 amt, uint96 ask, address caller) public {
        vm.assume(caller != user && caller != address(box) && caller != address(pool) && uint160(caller) > 0x1000);
        amt = uint96(bound(amt, 1e12, 50 ether));
        ask = uint96(bound(ask, 1, 1 ether));
        _deposit(address(pool), amt);
        uint256 callerBefore = caller.balance;
        uint256 userBefore = user.balance;
        _send(user, box.withdrawSlot(user, address(pool), _h(SECRET)), ask);
        vm.prank(caller);
        box.withdrawFor(user, address(pool), _h(SECRET));
        assertEq(caller.balance, callerBefore);
        assertApproxEqAbs(user.balance, userBefore + amt, 1e9);
        assertEq(address(box).balance, 0, "the box keeps nothing");
    }

    function test_secondHubLanesAreServedOnlyWhenSet() public {
        WatcherRegistry reg3 = new WatcherRegistry(address(1), address(2), 1 ether, 3600);
        ExitPool lane2 = new ExitPool(address(1), address(2), reg3);
        FakeHub hubV2 = new FakeHub();
        hubV2.add(address(lane2));
        // the box above has no second hub: a v2 lane is not its pool
        assertFalse(box.isPool(address(lane2)));
        LiquidityBox both = new LiquidityBox(ILanePool(address(pool)), hub, ILaneHub(address(hubV2)));
        assertTrue(both.isPool(address(pool)));
        assertTrue(both.isPool(address(lane)));
        assertTrue(both.isPool(address(lane2)));
        assertFalse(both.isPool(stranger));
    }
}
