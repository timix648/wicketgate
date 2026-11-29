// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {SignerBoard, IPreconfSigners} from "../src/SignerBoard.sol";

contract FakePool is IPreconfSigners {
    mapping(address => uint256) public bondOf;
    function setBond(address a, uint256 b) external { bondOf[a] = b; }
    function signers(address a) external view returns (uint256, uint256, uint64) { return (bondOf[a], 0, 0); }
}

contract SignerBoardTest is Test {
    FakePool pool;
    SignerBoard board;
    address alice = address(0xA11CE);
    address bob = address(0xB0B);

    function setUp() public {
        pool = new FakePool();
        board = new SignerBoard(pool);
        pool.setBond(alice, 1 ether);
    }

    function test_aBondedSignerAnnouncesAndIsListedOnce() public {
        vm.prank(alice);
        board.announce("https://signer.example.org/preconf");
        vm.prank(alice);
        board.announce("https://signer2.example.org");
        (address[] memory who, string[] memory ep, uint256[] memory bond) = board.list();
        assertEq(who.length, 1);
        assertEq(who[0], alice);
        assertEq(ep[0], "https://signer2.example.org");
        assertEq(bond[0], 1 ether);
    }

    function test_refusesAnUnbondedCaller() public {
        vm.prank(bob);
        vm.expectRevert(SignerBoard.NotBonded.selector);
        board.announce("https://bob.example.org");
    }

    function test_refusesBadEndpoints() public {
        string[6] memory bad = ["http://plain.example.org", "https://", "ftp://x.example.org/abc", "https://a b.example.org", "https://x.example.org/\"x", "https://x.example.org/<script>"];
        for (uint256 i; i < bad.length; i++) {
            vm.prank(alice);
            vm.expectRevert(SignerBoard.BadEndpoint.selector);
            board.announce(bad[i]);
        }
        string memory long = "https://";
        for (uint256 i; i < 40; i++) long = string.concat(long, "abcde");
        vm.prank(alice);
        vm.expectRevert(SignerBoard.BadEndpoint.selector);
        board.announce(long);
    }

    function test_withdrawClearsTheEndpointAndTheListShowsBondLive() public {
        vm.prank(alice);
        board.announce("https://signer.example.org");
        vm.prank(alice);
        board.withdraw();
        pool.setBond(alice, 0);
        (, string[] memory ep, uint256[] memory bond) = board.list();
        assertEq(bytes(ep[0]).length, 0);
        assertEq(bond[0], 0);
    }
}
