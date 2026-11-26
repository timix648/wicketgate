// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.24;

import {Base} from "./utils/Base.sol";
import {ExitPool} from "../src/ExitPool.sol";
import {WatcherRegistry} from "../src/WatcherRegistry.sol";

/// Differential fuzz: exit trees built by the watchers' TypeScript code (fixtures/exit-fuzz.json,
/// from packages/scripts/src/fuzz-exit-gen.ts), replayed against the real ExitPool. For every leaf
/// the contract must compute the same leaf and exit address; for sampled leaves an instant exit with
/// the TypeScript proof must be paid, and the same exit with a tampered proof, amount or index, or a
/// second time, must be refused. A disagreement here would freeze or mis-pay real exits.
contract ExitTreeFuzzTest is Base {
    address constant FUZZ_POOL = 0x5eeD00000000000000000000000000000000F022;

    function setUp() public override {
        super.setUp();
        assertEq(vm.parseJsonAddress(vm.readFile(_path("meta")), ".pool"), FUZZ_POOL);
        // the pool under test, at the address the fixture's exit addresses were derived for
        registry = new WatcherRegistry(adminA, adminB, MIN_STAKE, 3 days);
        deployCodeTo("ExitPool.sol:ExitPool", abi.encode(adminA, adminB, registry), FUZZ_POOL);
        pool = ExitPool(payable(FUZZ_POOL));
        adminDo(address(registry), "setPool", abi.encode(address(pool)), "");
        setLane(2, 0);
        joinAll();
        vm.prank(lp);
        pool.deposit{value: 900 ether}();
    }

    function _path(string memory name) internal view returns (string memory) {
        return string.concat(vm.projectRoot(), "/test/fixtures/exit-fuzz/", name, ".json");
    }

    function _proof(string memory json, uint256 i) internal pure returns (bytes32[] memory p) {
        string memory k = "";
        uint256[] memory lens = vm.parseJsonUintArray(json, string.concat(k, ".proofLens"));
        bytes32[] memory flat = vm.parseJsonBytes32Array(json, string.concat(k, ".proofFlat"));
        uint256 off;
        for (uint256 j = 0; j < i; j++) off += lens[j];
        p = new bytes32[](lens[i]);
        for (uint256 j = 0; j < lens[i]; j++) p[j] = flat[off + j];
    }

    struct Tree {
        string json;
        bytes32 root;
        address[] bens;
        bytes32[] salts;
        uint256[] idx;
        address[] exitAddrs;
        uint256[] amts;
        bytes32[] leaves;
    }

    uint256 leavesChecked;
    uint256 exitsPaid;
    uint256 tamperedRefused;

    function _load(uint256 t) internal view returns (Tree memory x) {
        string memory json = vm.readFile(_path(vm.toString(t)));
        x.json = json;
        string memory k = "";
        x.root = vm.parseJsonBytes32(json, string.concat(k, ".root"));
        x.bens = vm.parseJsonAddressArray(json, string.concat(k, ".beneficiaries"));
        x.salts = vm.parseJsonBytes32Array(json, string.concat(k, ".salts"));
        x.idx = vm.parseJsonUintArray(json, string.concat(k, ".indexes"));
        x.exitAddrs = vm.parseJsonAddressArray(json, string.concat(k, ".exitAddrs"));
        x.amts = vm.parseJsonUintArray(json, string.concat(k, ".amounts"));
        x.leaves = vm.parseJsonBytes32Array(json, string.concat(k, ".leaves"));
    }

    function _exit(Tree memory x, uint256 i, uint64 batch, ExitPool.Facts memory f) internal {
        bytes32[] memory p = _proof(x.json, i);
        // tampered: amount, index, and (when there is one) a proof element
        vm.expectRevert();
        pool.instantExit(rollupKey, batch, f, uint64(x.idx[i]), x.bens[i], x.salts[i], x.amts[i] + 1, p);
        vm.expectRevert();
        pool.instantExit(rollupKey, batch, f, uint64(x.idx[i] + 1), x.bens[i], x.salts[i], x.amts[i], p);
        tamperedRefused += 2;
        if (p.length > 0) {
            bytes32 keep = p[0];
            p[0] = bytes32(uint256(keep) ^ 1);
            vm.expectRevert();
            pool.instantExit(rollupKey, batch, f, uint64(x.idx[i]), x.bens[i], x.salts[i], x.amts[i], p);
            p[0] = keep;
            tamperedRefused++;
        }
        // honest: paid with the TypeScript proof, and only once
        pool.instantExit(rollupKey, batch, f, uint64(x.idx[i]), x.bens[i], x.salts[i], x.amts[i], p);
        exitsPaid++;
        vm.expectRevert();
        pool.instantExit(rollupKey, batch, f, uint64(x.idx[i]), x.bens[i], x.salts[i], x.amts[i], p);
        tamperedRefused++;
    }

    function _tree(uint256 t) internal {
        Tree memory x = _load(t);
        for (uint256 i = 0; i < x.leaves.length; i++) {
            assertEq(pool.exitAddressFor(x.bens[i], x.salts[i]), x.exitAddrs[i], "exit address differs between TypeScript and the contract");
            assertEq(pool.exitLeaf(uint64(x.idx[i]), x.exitAddrs[i], x.amts[i]), x.leaves[i], "leaf differs between TypeScript and the contract");
            leavesChecked++;
        }
        uint64 batch = uint64(t + 1);
        ExitPool.Facts memory f = ExitPool.Facts(keccak256(abi.encode("s", t)), keccak256(abi.encode("w", t)), x.root);
        attestAs(w1, batch, f);
        attestAs(w2, batch, f);
        uint256 last = x.leaves.length - 1;
        _exit(x, 0, batch, f); // the first leaf
        if (last > 0) _exit(x, last, batch, f); // the last
        if (last > 1 && last / 2 != 0 && last / 2 != last) _exit(x, last / 2, batch, f); // and a middle one
    }

    function _chunk(uint256 c) internal {
        uint256 n = vm.parseJsonUint(vm.readFile(_path("meta")), ".count");
        for (uint256 t = c * 10; t < n && t < c * 10 + 10; t++) _tree(t);
        emit log_named_uint("trees", n < c * 10 + 10 ? n - c * 10 : 10);
        emit log_named_uint("leaves checked against the contract", leavesChecked);
        emit log_named_uint("instant exits paid with TypeScript proofs", exitsPaid);
        emit log_named_uint("tampered or repeated exits refused", tamperedRefused);
    }

    function test_typescriptTrees_00() public {
        _chunk(0);
    }

    function test_typescriptTrees_01() public {
        _chunk(1);
    }

    function test_typescriptTrees_02() public {
        _chunk(2);
    }

    function test_typescriptTrees_03() public {
        _chunk(3);
    }

    function test_typescriptTrees_04() public {
        _chunk(4);
    }

    function test_typescriptTrees_05() public {
        _chunk(5);
    }

    function test_typescriptTrees_06() public {
        _chunk(6);
    }

    function test_typescriptTrees_07() public {
        _chunk(7);
    }

    function test_typescriptTrees_08() public {
        _chunk(8);
    }

    function test_typescriptTrees_09() public {
        _chunk(9);
    }

    function test_typescriptTrees_10() public {
        _chunk(10);
    }

    function test_typescriptTrees_11() public {
        _chunk(11);
    }
}
