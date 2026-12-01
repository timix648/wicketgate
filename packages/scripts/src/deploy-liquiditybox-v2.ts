// LiquidityBox v2: the same box, also serving lanes from LaneHub v2 (lanes opened from QoreX).
// The v1 box stays as it is; positions in it are untouched. Writes deployments/liquiditybox-v2.json.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { Address, Hex } from "viem";
import { account, NET } from "@wicketgate/core/env";
import { artifact, closeWindow, openWindow, publicClient, walletFor, windowBudget } from "@wicketgate/core/evm";
const ROOT = new URL("../../../", import.meta.url);
const OUT = new URL("deployments/liquiditybox-v2.json", ROOT);
const j = (f: string) => JSON.parse(readFileSync(new URL(`deployments/${f}`, ROOT), "utf8"));
if (existsSync(OUT)) { console.log("already deployed:", j("liquiditybox-v2.json").box); process.exit(0); }
const mainPool = j("diana.json").pool as Address, hub1 = j("lanehub.json").hub as Address, hub2 = j("lanehub-v2.json").hub as Address;
const code = JSON.parse(readFileSync(new URL("contracts/out/LiquidityBox.sol/LiquidityBox.json", ROOT), "utf8")).bytecode.object as Hex;
const A = await account("ADMIN_A");
await openWindow(A, { blocks: 300, maxTxs: 1, maxValueUqor: await windowBudget(1, 2_500_000n) });
try {
  const hash = await walletFor(A).deployContract({ abi: artifact("LiquidityBox").abi, bytecode: code, args: [mainPool, hub1, hub2], gas: 2_500_000n } as any);
  const rc = await publicClient.waitForTransactionReceipt({ hash });
  if (rc.status !== "success" || !rc.contractAddress) throw new Error(`deploy failed: ${hash}`);
  writeFileSync(OUT, JSON.stringify({ network: NET.chainId, version: 2, box: rc.contractAddress, mainPool, hub: hub1, hub2, deployTx: hash, deployBlock: Number(rc.blockNumber), deployedAt: new Date().toISOString() }, null, 2) + "\n");
  console.log(`LiquidityBox v2 at ${rc.contractAddress} (tx ${hash})`);
} finally { await closeWindow(A); }
