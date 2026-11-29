// A pre-confirmed exit on any rollup the pre-confirmers vouch for, end to end, from the DEMO account:
// deposit into DEMO's own ledger account on that rollup, post a withdrawal to PreconfPool's exit
// address straight after it, ask both pre-confirmers to vouch (each replays the inbox itself, so the
// deposit needs no batch either), and take the payout. Prints each step's time.
// Usage: npx tsx src/preconf-any-rollup.ts <rollup-id> [QOR, default 0.5]
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import type { Address, Hex } from "viem";
import { depositToRollupMsg, encodeQledgerTx, hexToBech32, postRollupDataMsg, signQledgerTx } from "@qorechain/rdk";
import { account, ledgerKey, NET, STATE_DIR } from "@wicketgate/core/env";
import { explorerTx, sendNative } from "@wicketgate/core/chain";
import { artifact, closeWindow, openWindow, publicClient, walletFor, windowBudget, withAccountLock } from "@wicketgate/core/evm";
import { rollupKeyOf } from "@wicketgate/core/preconf";

const rollupId = process.argv[2];
const amountUqor = BigInt(Math.round(Number(process.argv[3] ?? "0.5") * 1e6));
const POOL = JSON.parse(readFileSync(new URL("../../../deployments/preconf.json", import.meta.url), "utf8")).pool as Address;
const PP = artifact("PreconfPool").abi;
const SIGNERS = (process.env.WICKETGATE_PRECONF_SIGNERS ?? "http://127.0.0.1:8791,http://127.0.0.1:8792").split(",");
const t0 = Date.now();
const at = () => `${((Date.now() - t0) / 1000).toFixed(1)} s`;

async function main() {
  if (!rollupId) throw new Error("usage: preconf-any-rollup.ts <rollup-id> [QOR]");
  const D = await account("DEMO");
  const lk = await ledgerKey("DEMO");
  // the next nonce of DEMO's ledger account on this rollup, from the team watchers' feed
  const feedFile = join(STATE_DIR, "feed-w5", `${rollupId}.json`);
  const myId = Buffer.from(lk.accountId).toString("hex");
  const acct = existsSync(feedFile) ? (JSON.parse(readFileSync(feedFile, "utf8")).accounts ?? []).find((x: any) => String(x.id).replace(/^0x/, "") === myId) : undefined;
  const nonce = BigInt(acct?.nonce ?? 0);
  console.log(`${rollupId}: DEMO's ledger nonce ${nonce}`);

  const dep = await sendNative(D, [depositToRollupMsg({ depositor: D.cosmos, rollupId, account: lk.accountId, amount: (amountUqor < 1_000_000n ? 1_000_000n : amountUqor + 100_000n).toString() })], { gas: 500_000 });
  console.log(`[${at()}] deposited QOR into DEMO's account on ${rollupId}: ${explorerTx(dep.transactionHash)}`);

  const salt = `0x${randomBytes(32).toString("hex")}` as Hex;
  const exitAddr = (await publicClient.readContract({ address: POOL, abi: PP, functionName: "exitAddressFor", args: [D.evm, salt] })) as Address;
  const wd = signQledgerTx({ chainId: NET.chainId, rollupId, secretKey: lk.secretKey, publicKey: lk.publicKey, nonce: BigInt(nonce), amount: amountUqor, recipient: hexToBech32(exitAddr, "qor") });
  const posted = await sendNative(D, [postRollupDataMsg({ poster: D.cosmos, rollupId, data: encodeQledgerTx(wd) })], { gas: 700_000 });
  const postedAt = Date.now();
  console.log(`[${at()}] withdrawal of ${Number(amountUqor) / 1e6} QOR to the pool's exit address ${exitAddr} posted: ${explorerTx(posted.transactionHash)}`);

  const deadline = Math.floor(Date.now() / 1000) + 4 * 3600;
  const body = JSON.stringify({ rollupId, beneficiary: D.evm, salt, amountUqor: amountUqor.toString(), deadline });
  const sigs: any[] = SIGNERS.map(() => undefined);
  let why = "";
  for (let i = 0; i < 90 && sigs.some((x) => !x); i++) {
    await Promise.all(SIGNERS.map(async (u, k) => {
      if (sigs[k]) return;
      const r = await fetch(`${u}/sign`, { method: "POST", headers: { "content-type": "application/json" }, body });
      const j: any = await r.json().catch(() => ({}));
      if (r.ok) sigs[k] = j; else why = `${r.status} ${j.error}`;
    }));
    if (sigs.some((x) => !x)) await new Promise((r) => setTimeout(r, 1000));
  }
  if (sigs.some((x) => !x)) throw new Error(`the pre-confirmers did not vouch: ${why}`);
  const [a, b] = sigs;
  console.log(`[${at()}] both pre-confirmers vouched for inbox entry ${a.inboxIndex} (${a.signer.slice(0, 10)}, ${b.signer.slice(0, 10)})`);

  const terms = { rollupKey: rollupKeyOf(rollupId), inboxIndex: BigInt(a.inboxIndex), beneficiary: D.evm, amountUqor, salt, deadline: BigInt(deadline) };
  await withAccountLock(D, async () => {
    await openWindow(D, { blocks: 300, maxTxs: 1, maxValueUqor: await windowBudget(1, 1_500_000n), allowedTargets: [POOL] });
    try {
      const hash = await walletFor(D).writeContract({ address: POOL, abi: PP, functionName: "pay", args: [terms, a.signer, a.signature, b.signer, b.signature], gas: 1_500_000n } as any);
      const rc = await publicClient.waitForTransactionReceipt({ hash });
      console.log(`[${at()}] paid by PreconfPool ${((Date.now() - postedAt) / 1000).toFixed(1)} s after the withdrawal was posted: ${rc.status} ${hash}`);
    } finally {
      await closeWindow(D);
    }
  });
}
main().catch((e) => { console.error(e?.shortMessage ?? e?.message ?? e); process.exitCode = 1; });
