// Live instant-exit demo runner. Takes visitors' demo requests from the app (POST /api/demo) and,
// for each, runs one real instant exit from the DEMO account on wicketgate-pay, reporting every step:
//   routed:  the cheapest pool that can pay now (the pre-confirmation pool, Wicketgate's main pool
//            or a LaneHub lane)
//   posted:  a signed 0.5 QOR withdrawal to that pool's exit address, posted to the rollup inbox
// then, pre-confirmed (the default when PreconfPool can pay):
//   preconfirmed: two bonded pre-confirmers replayed the inbox and signed for the entry (ML-DSA-87)
//   paid:    paid by PreconfPool before any batch exists; batchedAfter: when the batch came
// or, through a batch-confirmed pool:
//   batched: the batch that carries it, submitted by the operator
//   attested: the watchers that re-executed it and confirmed it with ML-DSA-87 signatures
//   paid:    the instant exit, paid before the batch can finalise
// The money returns to the DEMO account. One job at a time.
// Usage: npx tsx src/demo-runner.ts   (needs WICKETGATE_RELAY_URL / WICKETGATE_RELAY_TOKEN, the app's operator API)
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { encodeAbiParameters, keccak256, toHex, type Address, type Hex } from "viem";
import { postRollupDataMsg, signQledgerTx, encodeQledgerTx, hexToBech32, bytesToHex, depositToRollupMsg, hexToBytes } from "@qorechain/rdk";
import { account, ledgerKey, NET, STATE_DIR } from "@wicketgate/core/env";
import { sendNative } from "@wicketgate/core/chain";
import { artifact, closeWindow, openWindow, publicClient, walletFor, windowBudget, withAccountLock } from "@wicketgate/core/evm";
import { verifyExitProof, exitLeaf } from "@wicketgate/core/exit-tree";
import { rollupKeyOf } from "@wicketgate/core/preconf";
import { collectSignatures } from "@wicketgate/core/preconf-signers";

const ROLLUP = "wicketgate-pay";
const AMOUNT_UQOR = 500_000n;
const ROOT = new URL("../../../", import.meta.url);
const MAIN = JSON.parse(readFileSync(new URL("deployments/diana.json", ROOT), "utf8")).pool as Address;
const LANES = (JSON.parse(readFileSync(new URL("deployments/lanes/index.json", ROOT), "utf8")).lanes as any[]).filter((l) => l.rollupId === ROLLUP).map((l) => l.pool as Address);
// every team watcher on this server writes its own feed; read the freshest, so one paused or
// restarting watcher can never hide a batch from the demo (W1 was paused on 28 Nov and every demo failed)
const FEEDS = ["feed-w1", "feed-w2", "feed-w5"].map((d) => join(STATE_DIR, d, `${ROLLUP}.json`));
const FEED_PICK = () => FEEDS.filter((f) => existsSync(f)).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0] ?? FEEDS[0];
const P = artifact("ExitPool").abi;
const PP = artifact("PreconfPool").abi;
const PRECONF_FILE = new URL("deployments/preconf.json", ROOT);
const PRECONF = existsSync(PRECONF_FILE) ? (JSON.parse(readFileSync(PRECONF_FILE, "utf8")).pool as Address) : undefined;
const SIGNERS = (process.env.WICKETGATE_PRECONF_SIGNERS ?? "http://127.0.0.1:8791,http://127.0.0.1:8792").split(",");
const PRECONF_LABEL = "Pre-confirmation pool";
const KEY = keccak256(toHex(ROLLUP));
const ZERO = `0x${"00".repeat(32)}` as Hex;
const RELAY = process.env.WICKETGATE_RELAY_URL!, TOKEN = process.env.WICKETGATE_RELAY_TOKEN!;
const H = { "content-type": "application/json", authorization: `Bearer ${TOKEN}` };
const now = () => Math.floor(Date.now() / 1000);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (m: string) => console.log(`${new Date().toISOString()} [demo] ${m}`);
const read = <T>(address: Address, functionName: string, args: unknown[] = []) => publicClient.readContract({ address, abi: P, functionName, args }) as Promise<T>;
const feed = () => JSON.parse(readFileSync(FEED_PICK(), "utf8"));
let lastNonce = -1n;

async function report(id: string, status: string, steps: Record<string, unknown> = {}, error?: string) {
  await fetch(`${RELAY}/demo/update`, { method: "POST", headers: H, body: JSON.stringify({ id, status, steps, ...(error ? { error } : {}) }) }).catch(() => undefined);
}

async function preconfOption() {
  if (!PRECONF) return undefined;
  const wei = AMOUNT_UQOR * 10n ** 12n;
  const rd = <T>(functionName: string) => publicClient.readContract({ address: PRECONF, abi: PP, functionName }) as Promise<T>;
  const [liq, bps, max] = await Promise.all([rd<bigint>("liquidity"), rd<number>("feeBps"), rd<bigint>("maxPayoutWei")]);
  const fee = (wei * BigInt(bps)) / 10_000n;
  const up = await Promise.all(SIGNERS.map((u) => fetch(`${u}/health`, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false)));
  return { pool: PRECONF, label: PRECONF_LABEL, kind: "preconf" as const, feeQor: Number(fee) / 1e18, ok: up.every(Boolean) && wei <= max && wei - fee <= liq };
}

async function route() {
  const wei = AMOUNT_UQOR * 10n ** 12n;
  const options: { pool: Address; label: string; kind: "preconf" | "batch"; feeQor: number; ok: boolean }[] = [];
  const pc = await preconfOption().catch(() => undefined);
  if (pc) options.push(pc);
  for (const pool of [MAIN, ...LANES]) {
    const lane = await read<any[]>(pool, "lanes", [KEY]);
    if (!lane[5]) continue;
    const [bps, risk, idle, out, paused] = await Promise.all([read<bigint>(pool, "feeBpsFor", [KEY, wei]), read<any[]>(pool, "risk", [KEY]), read<bigint>(pool, "idleLiquidity"), read<bigint>(pool, "laneOutstanding", [KEY]), read<boolean>(pool, "paused")]);
    const fee = (wei * bps) / 10_000n + BigInt(risk[4]);
    const ok = !paused && fee < wei && wei - fee <= idle && (BigInt(risk[2]) === 0n || wei <= BigInt(risk[2])) && (BigInt(risk[3]) === 0n || out + wei <= BigInt(risk[3]));
    options.push({ pool, label: pool === MAIN ? "Wicketgate main pool" : "LaneHub lane", kind: "batch", feeQor: Number(fee) / 1e18, ok });
  }
  options.sort((a, b) => Number(b.ok) - Number(a.ok) || a.feeQor - b.feeQor);
  return { best: options.find((o) => o.ok), options };
}

/** Jobs whose withdrawal is already on the rollup: never retried, so nothing is posted twice. */
const postedJobs = new Set<string>();

async function runOne(id: string) {
  const t0 = now();
  await report(id, "running", { started: { at: t0 } });
  const D = await account("DEMO");
  const lk = await ledgerKey("DEMO");
  const myId = bytesToHex(lk.accountId).replace(/^0x/, "");
  const r = await route();
  if (!r.best) throw new Error("no pool can pay a 0.5 QOR exit right now");
  await report(id, "running", { routed: { at: now(), pool: r.best.pool, label: r.best.label, feeQor: r.best.feeQor, options: r.options.map((o) => ({ label: o.label, feeQor: o.feeQor, ok: o.ok })) } });

  const feedNonce = BigInt((feed().accounts ?? []).find((a: any) => a.id.replace(/^0x/, "") === myId)?.nonce ?? 0);
  // the inbox's nonce for the demo account (account-state, seconds old) beats the batch feed's, which
  // lags while earlier demos wait for their batch; after a restart it is the only safe source
  let inboxNonce = 0n;
  try {
    const u = process.env.UPSTASH_REDIS_REST_URL, t = process.env.UPSTASH_REDIS_REST_TOKEN;
    if (u && t) { const r: any = await (await fetch(`${u}/get/wg:acct:${ROLLUP}:${myId}`, { headers: { authorization: `Bearer ${t}` } })).json(); if (r.result) inboxNonce = BigInt(JSON.parse(r.result).nonce); }
  } catch {}
  const floor = feedNonce > inboxNonce ? feedNonce : inboxNonce;
  const nonce = floor > lastNonce ? floor : lastNonce + 1n;
  const salt = `0x${randomBytes(32).toString("hex")}` as Hex;
  const preconf = r.best.kind === "preconf";
  const exitAddr = preconf
    ? ((await publicClient.readContract({ address: r.best.pool, abi: PP, functionName: "exitAddressFor", args: [D.evm, salt] })) as Address)
    : await read<Address>(r.best.pool, "exitAddressFor", [D.evm, salt]);
  const wd = signQledgerTx({ chainId: NET.chainId, rollupId: ROLLUP, secretKey: lk.secretKey, publicKey: lk.publicKey, nonce, amount: AMOUNT_UQOR, recipient: hexToBech32(exitAddr, "qor") });
  const posted = await sendNative(D, [postRollupDataMsg({ poster: D.cosmos, rollupId: ROLLUP, data: encodeQledgerTx(wd) })], { gas: 700_000 });
  lastNonce = nonce;
  const postedAt = now();
  postedJobs.add(id);
  await report(id, "running", { posted: { at: postedAt, tx: posted.transactionHash, amountQor: 0.5, exitAddr } });
  if (preconf) return preconfirmed(id, D, r.best.pool, salt, exitAddr, postedAt);

  let batch: any;
  for (let t = 0; t < 120 && !batch; t++) {
    batch = feed().batches?.find((b: any) => (b.withdrawals ?? []).some((w: any) => String(w.recipientEvm).toLowerCase() === exitAddr.toLowerCase()));
    if (!batch) await sleep(3000);
  }
  if (!batch) throw new Error("the batch did not appear within 6 minutes");
  await report(id, "running", { batched: { at: Number(batch.submittedTime ?? now()), index: batch.index, verdict: batch.verdict } });
  if (batch.verdict !== "match") throw new Error(`the watchers found batch ${batch.index} wrong (${batch.verdict}); no pool pays against it`);

  const facts = { stateRoot: batch.stateRoot as Hex, withdrawalsRoot: (batch.withdrawalsRoot === "0x" ? ZERO : batch.withdrawalsRoot) as Hex, exitRoot: batch.exitRoot as Hex };
  const fh = keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "bytes32" }, { type: "bytes32" }], [facts.stateRoot, facts.withdrawalsRoot, facts.exitRoot]));
  const bk = await read<Hex>(r.best.pool, "batchKey", [KEY, BigInt(batch.index)]);
  let rec: any[] = [];
  for (let t = 0; t < 120; t++) {
    rec = await read<any[]>(r.best.pool, "getBatch", [bk]);
    if (rec[1] !== 0n && rec[0] === fh) break;
    await sleep(3000);
  }
  if (rec[1] === 0n) throw new Error("the watchers did not confirm the batch within 6 minutes");
  await report(id, "running", { attested: { at: Number(rec[1]), watchers: rec[7], signature: "ML-DSA-87, verified on chain by pqcVerify" } });

  const w = batch.withdrawals.find((x: any) => String(x.recipientEvm).toLowerCase() === exitAddr.toLowerCase());
  if (!verifyExitProof(w.exitProof, facts.exitRoot, exitLeaf(BigInt(w.index), exitAddr, BigInt(w.amountUqor)))) throw new Error("exit proof does not verify");
  await withAccountLock(D, async () => {
    await openWindow(D, { blocks: 300, maxTxs: 1, maxValueUqor: await windowBudget(1, 600_000n), allowedTargets: [r.best!.pool] });
    try {
      const hash = await walletFor(D).writeContract({ address: r.best!.pool, abi: P, functionName: "instantExit", args: [KEY, BigInt(batch.index), facts, BigInt(w.index), D.evm, salt, AMOUNT_UQOR, w.exitProof], gas: 600_000n } as any);
      const rc = await publicClient.waitForTransactionReceipt({ hash });
      if (rc.status !== "success") throw new Error(`the exit transaction reverted: ${hash}`);
      const paidAt = now();
      await report(id, "paid", { paid: { at: paidAt, tx: hash, pool: r.best!.pool, label: r.best!.label, secondsFromPosted: paidAt - postedAt } });
      log(`${id}: paid in ${paidAt - postedAt} s from posting (${hash})`);
    } finally {
      await closeWindow(D);
    }
  });
}

/** Ask both pre-confirmers to vouch for the posted withdrawal, then take the payout from PreconfPool. */
async function preconfirmed(id: string, D: any, pool: Address, salt: Hex, exitAddr: Address, postedAt: number) {
  const deadline = now() + 4 * 3600; // the batch finalises about 85 minutes after it is submitted
  const body = JSON.stringify({ rollupId: ROLLUP, beneficiary: D.evm, salt, amountUqor: AMOUNT_UQOR.toString(), deadline });
  // any two bonded pre-confirmers: ours, or anyone listed on SignerBoard
  let sigs: { signer: Address; inboxIndex: number; height: number; signature: Hex }[] = [];
  let why = "";
  for (let t = 0; t < 60 && sigs.length < 2; t++) {
    const r = await collectSignatures(body);
    sigs = r.sigs;
    why = r.answers.map((x) => `${x.code} ${x.body?.error ?? ""}`).join("; ");
    if (sigs.length < 2) await sleep(1000);
  }
  if (sigs.length < 2) throw new Error(`the pre-confirmers did not vouch within a minute (${why}); the withdrawal is collected for you with claimUnconfirmed once its batch finalises`);
  const [a, b] = sigs;
  if (a.inboxIndex !== b.inboxIndex) throw new Error("the two pre-confirmers disagree on the inbox entry");
  const batchNow = () => feed().batches?.find((x: any) => Number(x.inboxStart) < a.inboxIndex && a.inboxIndex <= Number(x.inboxEnd));
  await report(id, "running", { preconfirmed: { at: now(), inboxIndex: a.inboxIndex, height: a.height, signers: [a.signer, b.signer], signature: "ML-DSA-87, verified on chain by pqcVerify", batchExists: !!batchNow() } });
  const terms = { rollupKey: rollupKeyOf(ROLLUP), inboxIndex: BigInt(a.inboxIndex), beneficiary: D.evm, amountUqor: AMOUNT_UQOR, salt, deadline: BigInt(deadline) };
  await withAccountLock(D, async () => {
    await openWindow(D, { blocks: 300, maxTxs: 1, maxValueUqor: await windowBudget(1, 1_500_000n), allowedTargets: [pool] });
    try {
      const hash = await walletFor(D).writeContract({ address: pool, abi: PP, functionName: "pay", args: [terms, a.signer, a.signature, b.signer, b.signature], gas: 1_500_000n } as any);
      const rc = await publicClient.waitForTransactionReceipt({ hash });
      if (rc.status !== "success") throw new Error(`the pre-confirmed payout reverted: ${hash}`);
      const paidAt = now();
      const before = !batchNow();
      await report(id, "paid", { paid: { at: paidAt, tx: hash, pool, label: PRECONF_LABEL, secondsFromPosted: paidAt - postedAt, beforeBatch: before, gasUsed: Number(rc.gasUsed) } });
      log(`${id}: pre-confirmed and paid in ${paidAt - postedAt} s from posting, ${before ? "before any batch" : "batch already out"} (${hash})`);
    } finally {
      await closeWindow(D);
    }
  });
  // for the record: when the batch that carries it arrives (the payout did not wait for it). Watched
  // in the background, so the next visitor's live exit starts at once instead of after this batch.
  void (async () => {
    for (let t = 0; t < 120; t++) {
      const bt = batchNow();
      if (bt) { await report(id, "paid", { batchedAfter: { at: Number(bt.submittedTime ?? now()), index: bt.index, verdict: bt.verdict } }); return; }
      await sleep(3000);
    }
  })().catch(() => {});
}

/**
 * Test funds: QoreX 0.4.5 cannot sign MsgDepositToRollup, so a visitor's own wallet cannot fund their
 * rollup account. The DEMO account deposits 2 test QOR into it instead (the app limits this to once
 * per account and 10 an hour).
 */
const DRIP_UQOR = 2_000_000n;
async function drips() {
  const jobs = (await (await fetch(`${RELAY}/drip/pending`, { headers: H })).json()) as { id: string; accountId: string }[];
  for (const j of jobs) {
    const done = (body: Record<string, unknown>) => fetch(`${RELAY}/drip/done`, { method: "POST", headers: H, body: JSON.stringify({ id: j.id, ...body }) }).catch(() => undefined);
    try {
      if (!/^[0-9a-f]{64}$/.test(String(j.accountId))) { await done({ status: "failed", error: "malformed account id" }); continue; }
      const D = await account("DEMO");
      const r = await withAccountLock(D, () => sendNative(D, [depositToRollupMsg({ depositor: D.cosmos, rollupId: ROLLUP, account: hexToBytes(`0x${j.accountId}`), amount: DRIP_UQOR.toString() })], { gas: 500_000 }));
      await done({ status: "done", txHash: r.transactionHash });
      log(`drip ${j.id}: deposited 2 QOR into ${j.accountId.slice(0, 12)}… (${r.transactionHash})`);
    } catch (e: any) {
      await done({ status: "failed", error: String(e?.shortMessage ?? e?.message ?? e).slice(0, 200) });
      log(`drip ${j.id} failed: ${e?.shortMessage ?? e?.message ?? e}`);
    }
  }
}

// the app's API sits behind Vercel's firewall, which challenges a server that polls it too often
// (it did on 29 Nov): test-fund requests are read every 30 s, demo jobs every 5 s as before
let lastDrip = 0;
for (;;) {
  if (Date.now() - lastDrip >= 30_000) {
    lastDrip = Date.now();
    await drips().catch((e) => log(`drip poll failed: ${e?.message ?? e}`));
  }
  try {
    const jobs = (await (await fetch(`${RELAY}/demo/pending`, { headers: H })).json()) as { id: string }[];
    for (const j of jobs) {
      log(`job ${j.id}`);
      // a busy chain API (429, dropped connection) before anything was posted: wait and try again, twice
      for (let attempt = 0; ; attempt++) {
        try { await runOne(j.id); break; } catch (e: any) {
          const msg = String(e?.shortMessage ?? e?.message ?? e);
          if (attempt < 2 && !postedJobs.has(j.id) && /429|fetch failed|ECONNRESET|ETIMEDOUT|timeout|socket/i.test(msg)) {
            log(`job ${j.id}: ${msg.slice(0, 80)}; retrying in 20 s`);
            await sleep(20_000);
            continue;
          }
          log(`job ${j.id} failed: ${msg}`);
          await report(j.id, "failed", {}, msg);
          break;
        }
      }
    }
  } catch (e: any) {
    log(`poll failed: ${e?.message ?? e}`);
  }
  await sleep(8000); // demo jobs every 8 s: with the other pollers this stays under what the app's firewall tolerated
}
