// Deploys SignerBoard, where PreconfPool's bonded pre-confirmers publish how to reach them, and
// records it in deployments/preconf.json. Usage: npx tsx src/deploy-signerboard.ts
import { readFileSync, writeFileSync } from "node:fs";
import type { Address } from "viem";
import { account } from "@wicketgate/core/env";
import { artifact, closeWindow, openWindow, publicClient, walletFor, windowBudget } from "@wicketgate/core/evm";

const FILE = new URL("../../../deployments/preconf.json", import.meta.url);
async function main() {
  const dep = JSON.parse(readFileSync(FILE, "utf8"));
  if (dep.signerBoard) throw new Error(`SignerBoard already at ${dep.signerBoard}`);
  const B = await account("ADMIN_B");
  const sb = artifact("SignerBoard");
  await openWindow(B, { blocks: 300, maxTxs: 1, maxValueUqor: await windowBudget(1, 2_000_000n) });
  try {
    const hash = await walletFor(B).deployContract({ abi: sb.abi, bytecode: sb.bytecode, args: [dep.pool] } as any);
    const rc = await publicClient.waitForTransactionReceipt({ hash });
    if (rc.status !== "success" || !rc.contractAddress) throw new Error(`deploy failed: ${hash}`);
    dep.signerBoard = rc.contractAddress as Address;
    dep.signerBoardBlock = Number(rc.blockNumber);
    writeFileSync(FILE, JSON.stringify(dep, null, 2) + "\n");
    console.log(`SignerBoard ${rc.contractAddress} (tx ${hash})`);
  } finally {
    await closeWindow(B);
  }
}
main().catch((e) => { console.error(e.shortMessage ?? e.message ?? e); process.exitCode = 1; });
