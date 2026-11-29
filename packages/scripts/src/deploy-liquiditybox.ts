// Deploys LiquidityBox for the main pool and every LaneHub lane; writes deployments/liquiditybox.json.
// Usage: npx tsx src/deploy-liquiditybox.ts
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { account } from "@wicketgate/core/env";
import { artifact, closeWindow, openWindow, publicClient, walletFor, windowBudget } from "@wicketgate/core/evm";

const ROOT = new URL("../../../", import.meta.url);
const OUT = new URL("deployments/liquiditybox.json", ROOT);
async function main() {
  if (existsSync(OUT)) throw new Error(`${OUT.pathname} exists`);
  const main = JSON.parse(readFileSync(new URL("deployments/diana.json", ROOT), "utf8")).pool;
  const hub = JSON.parse(readFileSync(new URL("deployments/lanehub.json", ROOT), "utf8")).hub;
  const B = await account("ADMIN_B");
  const lb = artifact("LiquidityBox");
  await openWindow(B, { blocks: 300, maxTxs: 1, maxValueUqor: await windowBudget(1, 3_000_000n) });
  try {
    const hash = await walletFor(B).deployContract({ abi: lb.abi, bytecode: lb.bytecode, args: [main, hub] } as any);
    const rc = await publicClient.waitForTransactionReceipt({ hash });
    if (rc.status !== "success" || !rc.contractAddress) throw new Error(`deploy failed ${hash}`);
    writeFileSync(OUT, JSON.stringify({ box: rc.contractAddress, block: Number(rc.blockNumber), deployTx: hash, mainPool: main, hub, deployedAt: new Date().toISOString() }, null, 2) + "\n");
    console.log(`LiquidityBox ${rc.contractAddress} (tx ${hash})`);
  } finally {
    await closeWindow(B);
  }
}
main().catch((e) => { console.error(e.shortMessage ?? e.message ?? e); process.exitCode = 1; });
