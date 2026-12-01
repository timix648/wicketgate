// Deploys LaneHub v2 beside the live hub (deployments/lanehub.json stays as it is). v2 pins the lane
// contracts that also accept an admin's signature made through QoreX. Writes deployments/lanehub-v2.json.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { keccak256, type Hex } from "viem";
import { account, NET } from "@wicketgate/core/env";
import { artifact, closeWindow, openWindow, publicClient, walletFor, windowBudget } from "@wicketgate/core/evm";
const ROOT = new URL("../../../", import.meta.url);
const OUT = new URL("deployments/lanehub-v2.json", ROOT);
const rawCode = (name: string) => JSON.parse(readFileSync(new URL(`contracts/out/${name}.sol/${name}.json`, ROOT), "utf8")).bytecode.object as Hex;
if (existsSync(OUT)) { console.log("already deployed:", JSON.parse(readFileSync(OUT, "utf8")).hub); process.exit(0); }
const A = await account("ADMIN_A");
const poolHash = keccak256(rawCode("ExitPool")), regHash = keccak256(rawCode("WatcherRegistry"));
await openWindow(A, { blocks: 300, maxTxs: 1, maxValueUqor: await windowBudget(1, 3_000_000n) });
try {
  const hash = await walletFor(A).deployContract({ abi: artifact("LaneHub").abi, bytecode: rawCode("LaneHub"), args: [poolHash, regHash], gas: 3_000_000n } as any);
  const rc = await publicClient.waitForTransactionReceipt({ hash });
  if (rc.status !== "success" || !rc.contractAddress) throw new Error(`LaneHub v2 deploy failed: ${hash}`);
  writeFileSync(OUT, JSON.stringify({ network: NET.chainId, version: 2, hub: rc.contractAddress, deployTx: hash, deployBlock: Number(rc.blockNumber), poolCodeHash: poolHash, registryCodeHash: regHash, note: "lane admins may sign through QoreX (qorechain-msg-v1 domain)", deployedAt: new Date().toISOString() }, null, 2) + "\n");
  console.log(`LaneHub v2 at ${rc.contractAddress} (tx ${hash})`);
} finally { await closeWindow(A); }
