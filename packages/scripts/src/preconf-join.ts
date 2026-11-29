// Become a Wicketgate pre-confirmer: anyone can. Uses WG_<NAME>_MNEMONIC from your key file
// (~/.wicketgate/keys.env, mode 600, a fresh testnet-only phrase). It registers the account's
// ML-DSA-87 key with proof of possession if needed, bonds QOR in PreconfPool, and publishes your
// signer's https endpoint on SignerBoard so operators can ask you to vouch. Then run your signer:
//   npx tsx src/preconf-signer.ts --as <NAME> --port 8791 --host 0.0.0.0
// and put it behind https at the endpoint you published. Your bond pays if you vouch for a
// withdrawal that never arrives; it is locked half a payout at a time and freed when it settles.
// Usage: npx tsx src/preconf-join.ts <NAME> <bond QOR> [https endpoint]   (no endpoint: bond only;
// publish later by running it again with one)
import { readFileSync } from "node:fs";
import type { Address } from "viem";
import { account } from "@wicketgate/core/env";
import { balanceUqor, explorerTx, pqcStatus, qor, registerPqc } from "@wicketgate/core/chain";
import { artifact, closeWindow, openWindow, publicClient, walletFor, windowBudget } from "@wicketgate/core/evm";

const [name, bondArg, endpoint] = process.argv.slice(2);
const DEP = JSON.parse(readFileSync(new URL("../../../deployments/preconf.json", import.meta.url), "utf8"));

async function main() {
  if (!name || !bondArg) throw new Error("usage: preconf-join.ts <NAME> <bond QOR> [https endpoint]");
  if (endpoint && !/^https:\/\/[^\s"'<>\\]{4,192}$/.test(endpoint)) throw new Error("the endpoint must be an https URL");
  const me = await account(name);
  const bondUqor = BigInt(Math.round(Number(bondArg) * 1e6));
  const PP = artifact("PreconfPool").abi, SB = artifact("SignerBoard").abi;
  const pool = DEP.pool as Address, board = DEP.signerBoard as Address;
  console.log(`pre-confirmer ${name}: ${me.cosmos} ${me.evm}`);
  const have = await balanceUqor(me.cosmos);
  if (have < bondUqor + 1_000_000n) throw new Error(`balance ${qor(have)}; fund it with at least ${Number(bondUqor) / 1e6 + 1} test QOR first (faucet)`);
  if (!(await pqcStatus(me.cosmos)).registered) {
    const r = await registerPqc(me);
    console.log(`ML-DSA-87 key registered with proof of possession: ${explorerTx(r.transactionHash)}`);
  }
  await openWindow(me, { blocks: 300, maxTxs: 2, maxValueUqor: await windowBudget(2, 400_000n, bondUqor), allowedTargets: [pool, board] });
  try {
    const b = await walletFor(me).writeContract({ address: pool, abi: PP, functionName: "bond", args: [], value: bondUqor * 10n ** 12n, gas: 300_000n } as any);
    console.log(`bonded ${qor(bondUqor)} in PreconfPool: ${(await publicClient.waitForTransactionReceipt({ hash: b })).status} ${b}`);
    if (endpoint) {
      const a = await walletFor(me).writeContract({ address: board, abi: SB, functionName: "announce", args: [endpoint], gas: 300_000n } as any);
      console.log(`published ${endpoint} on SignerBoard: ${(await publicClient.waitForTransactionReceipt({ hash: a })).status} ${a}`);
    }
  } finally {
    await closeWindow(me);
  }
  console.log(`\nNow run your signer: npx tsx src/preconf-signer.ts --as ${name} --port 8791 --host 0.0.0.0${endpoint ? `  (serve it at ${endpoint})` : ""}`);
}
main().catch((e) => { console.error(e.shortMessage ?? e.message ?? e); process.exitCode = 1; });
