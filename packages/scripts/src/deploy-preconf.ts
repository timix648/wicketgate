// Deploys PreconfPool and makes it ready to pay: funds the two pre-confirmers (PRECONF_1, PRECONF_2),
// registers their ML-DSA-87 keys with proof of possession, bonds both, and adds liquidity.
// Everything is sent from ADMIN_B (ADMIN_A and the watchers are busy sending their own transactions);
// the pool's owner, the only key that can take liquidity out, is ADMIN_B too. Writes deployments/preconf.json.
// Usage: npx tsx src/deploy-preconf.ts
import { existsSync, writeFileSync } from "node:fs";
import type { Address } from "viem";
import { account } from "@wicketgate/core/env";
import { balanceUqor, explorerTx, pqcStatus, qor, registerPqc, sendNative } from "@wicketgate/core/chain";
import { artifact, closeWindow, openWindow, publicClient, walletFor, windowBudget } from "@wicketgate/core/evm";
import type { UnifiedAccount } from "@qorechain/sdk";

const ROOT = new URL("../../../", import.meta.url);
const OUT = new URL("deployments/preconf.json", ROOT);
const QOR = 10n ** 18n;
const FEE_BPS = 20; // 0.2%
const MAX_PAYOUT = 2n * QOR;
const BOND_UQOR = 6_000_000n; // 6 QOR each
const LIQUIDITY_UQOR = 8_000_000n; // 8 QOR
const GAS_UQOR = 2_000_000n; // left with each signer for its own transactions

async function evmTx(acc: UnifiedAccount, target: Address | undefined, valueUqor: bigint, fn: () => Promise<`0x${string}`>) {
  await openWindow(acc, { blocks: 300, maxTxs: 1, maxValueUqor: await windowBudget(1, 3_000_000n, valueUqor), ...(target ? { allowedTargets: [target] } : {}) });
  try {
    const hash = await fn();
    const rc = await publicClient.waitForTransactionReceipt({ hash });
    if (rc.status !== "success") throw new Error(`reverted: ${hash}`);
    return rc;
  } finally {
    await closeWindow(acc);
  }
}

async function main() {
  if (existsSync(OUT)) throw new Error(`${OUT.pathname} exists: PreconfPool is already deployed`);
  const B = await account("ADMIN_B");
  const signers = [await account("PRECONF_1"), await account("PRECONF_2")];
  const pp = artifact("PreconfPool");

  for (const s of signers) {
    const want = BOND_UQOR + GAS_UQOR;
    const have = await balanceUqor(s.cosmos);
    if (have < want) {
      const r = await sendNative(B, [{ typeUrl: "/cosmos.bank.v1beta1.MsgSend", value: { fromAddress: B.cosmos, toAddress: s.cosmos, amount: [{ denom: "uqor", amount: String(want - have) }] } }]);
      console.log(`sent ${qor(want - have)} to ${s.evm}: ${explorerTx(r.transactionHash)}`);
    }
    if (!(await pqcStatus(s.cosmos)).registered) {
      const r = await registerPqc(s);
      console.log(`ML-DSA-87 key of ${s.evm} registered: ${explorerTx(r.transactionHash)}`);
    }
  }

  const dep = await evmTx(B, undefined, 0n, () => walletFor(B).deployContract({ abi: pp.abi, bytecode: pp.bytecode, args: [B.evm, FEE_BPS, MAX_PAYOUT] } as any));
  const pool = dep.contractAddress as Address;
  console.log(`PreconfPool: ${pool} (block ${dep.blockNumber}, tx ${dep.transactionHash})`);

  for (const s of signers) {
    const rc = await evmTx(s, pool, BOND_UQOR, () => walletFor(s).writeContract({ address: pool, abi: pp.abi, functionName: "bond", args: [], value: BOND_UQOR * 10n ** 12n, gas: 300_000n } as any));
    console.log(`bonded ${qor(BOND_UQOR)} from ${s.evm}: ${rc.transactionHash}`);
  }
  const rc = await evmTx(B, pool, LIQUIDITY_UQOR, () => walletFor(B).writeContract({ address: pool, abi: pp.abi, functionName: "fund", args: [], value: LIQUIDITY_UQOR * 10n ** 12n, gas: 200_000n } as any));
  console.log(`funded ${qor(LIQUIDITY_UQOR)} of liquidity: ${rc.transactionHash}`);

  writeFileSync(OUT, JSON.stringify({
    pool, block: Number(dep.blockNumber), deployTx: dep.transactionHash, owner: B.evm, feeBps: FEE_BPS,
    maxPayoutWei: MAX_PAYOUT.toString(), signers: signers.map((s) => ({ evm: s.evm, cosmos: s.cosmos })),
    deployedAt: new Date().toISOString(),
  }, null, 2) + "\n");
  console.log(`wrote ${OUT.pathname}`);
}
main().catch((e) => { console.error(e.shortMessage ?? e.message ?? e); process.exitCode = 1; });
