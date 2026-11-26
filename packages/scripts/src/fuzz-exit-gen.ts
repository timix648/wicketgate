// Differential fuzz fixture: random exit trees built with the watchers' own TypeScript code
// (packages/core/src/exit-tree.ts), replayed by contracts/test/ExitTreeFuzz.t.sol against the real
// ExitPool deployed at FUZZ_POOL. Recipients are real exit addresses: each is derived here exactly as
// ExitPool.exitAddressFor does (CREATE2 from the pool, salt keccak256(abi.encode(beneficiary, salt)),
// the ExitAddress creation code), so honest proofs must be accepted by instantExit and tampered
// ones refused. Seeded, so the fixture is reproducible.
// Usage: npx tsx src/fuzz-exit-gen.ts [trees=120] [seed=26112026]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { encodeAbiParameters, getContractAddress, keccak256, type Address, type Hex } from "viem";
import { hexToBech32 } from "@qorechain/rdk";
import { buildExitTree, exitLeaf } from "@wicketgate/core/exit-tree";

export const FUZZ_POOL = "0x5eed00000000000000000000000000000000f022" as Address;
const TREES = Number(process.argv[2] ?? 120);
let seed = BigInt(process.argv[3] ?? 26112026);
const rnd = () => { seed = (seed * 6364136223846793005n + 1442695040888963407n) & ((1n << 64n) - 1n); return seed; };
// the high bits: a power-of-two LCG's low bits cycle quickly (period 256 for the low 8), which would repeat addresses
const pick = (n: number) => Number((rnd() >> 33n) % BigInt(n));
const bytes = (n: number) => `0x${Array.from({ length: n }, () => pick(256).toString(16).padStart(2, "0")).join("")}` as Hex;
const initHash = keccak256(JSON.parse(readFileSync(new URL("../../../contracts/out/ExitAddress.sol/ExitAddress.json", import.meta.url), "utf8")).bytecode.object as Hex);
const exitAddressFor = (beneficiary: Address, salt: Hex) =>
  getContractAddress({ opcode: "CREATE2", from: FUZZ_POOL, salt: keccak256(encodeAbiParameters([{ type: "address" }, { type: "bytes32" }], [beneficiary, salt])), bytecodeHash: initHash });

const trees = [];
for (let t = 0; t < TREES; t++) {
  const size = 1 + pick(t < 30 ? 4 : 48); // many tiny trees (edge cases) and many up to 48 leaves
  const start = BigInt(pick(1_000_000));
  const meta: { beneficiary: Address; salt: Hex }[] = [];
  let next = start;
  const ws = Array.from({ length: size }, () => {
    const beneficiary = bytes(20) as Address, salt = bytes(32);
    meta.push({ beneficiary, salt });
    // strictly increasing global indexes with gaps, as real batches have (indexes are unique)
    const index = next;
    next += BigInt(1 + pick(3));
    return { index, recipient: hexToBech32(exitAddressFor(beneficiary, salt), "qor"), amount: BigInt(1 + pick(500_000)) };
  });
  const tree = buildExitTree(ws);
  const byIndex = new Map(ws.map((w, i) => [w.index, meta[i]]));
  const e = tree.entries;
  trees.push({
    root: tree.root,
    beneficiaries: e.map((x) => byIndex.get(x.withdrawal.index)!.beneficiary),
    salts: e.map((x) => byIndex.get(x.withdrawal.index)!.salt),
    indexes: e.map((x) => x.withdrawal.index.toString()),
    exitAddrs: e.map((x) => x.recipientEvm),
    amounts: e.map((x) => x.withdrawal.amount.toString()),
    leaves: e.map((x) => exitLeaf(x.withdrawal.index, x.recipientEvm, x.withdrawal.amount)),
    proofLens: e.map((x) => x.proof.length),
    proofFlat: e.flatMap((x) => x.proof),
  });
}
// one small file per tree: Solidity tests never free memory, so each reads only what it needs
const out = new URL("../../../contracts/test/fixtures/exit-fuzz/", import.meta.url);
mkdirSync(out, { recursive: true });
trees.forEach((t, i) => writeFileSync(new URL(`${i}.json`, out), JSON.stringify(t)));
writeFileSync(new URL("meta.json", out), JSON.stringify({ seed: String(process.argv[3] ?? 26112026), pool: FUZZ_POOL, count: trees.length }));
console.log(`wrote ${trees.length} trees, ${trees.reduce((s, t) => s + t.leaves.length, 0)} leaves, for the pool at ${FUZZ_POOL}`);
