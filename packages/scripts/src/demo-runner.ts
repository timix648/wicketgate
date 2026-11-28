// Live instant-exit demo runner. Takes visitors' demo requests from the app (POST /api/demo) and,
// for each, runs one real instant exit from the DEMO account on wicketgate-pay, reporting every step:
//   routed:  the cheapest pool that can pay now (Wicketgate's main pool or a LaneHub lane)
//   posted:  a signed 0.5 QOR withdrawal to that pool's exit address, posted to the rollup inbox
//   batched: the batch that carries it, submitted by the operator
//   attested: the watchers that re-executed it and confirmed it with ML-DSA-87 signatures
//   paid:    the instant exit, paid before the batch can finalise
// The money returns to the DEMO account. One job at a time.
// Usage: npx tsx src/demo-runner.ts   (needs WICKETGATE_RELAY_URL / WICKETGATE_RELAY_TOKEN, the app's operator API)
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { encodeAbiParameters, keccak256, toHex, type Address, type Hex } from "viem";
import { postRollupDataMsg, signQledgerTx, encodeQledgerTx, hexToBech32, bytesToHex } from "@qorechain/rdk";
import { account, ledgerKey, NET, STATE_DIR } from "@wicketgate/core/env";
import { sendNative } from "@wicketgate/core/chain";
import { artifact, closeWindow, openWindow, publicClient, walletFor, windowBudget, withAccountLock } from "@wicketgate/core/evm";
import { verifyExitProof, exitLeaf } from "@wicketgate/core/exit-tree";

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

async function route() {
  const wei = AMOUNT_UQOR * 10n ** 12n;
  const options = [];
  for (const pool of [MAIN, ...LANES]) {
    const lane = await read<any[]>(pool, "lanes", [KEY]);
    if (!lane[5]) continue;
    const [bps, risk, idle, out, paused] = await Promise.all([read<bigint>(pool, "feeBpsFor", [KEY, wei]), read<any[]>(pool, "risk", [KEY]), read<bigint>(pool, "idleLiquidity"), read<bigint>(pool, "laneOutstanding", [KEY]), read<boolean>(pool, "paused")]);
    const fee = (wei * bps) / 10_000n + BigInt(risk[4]);
    const ok = !paused && fee < wei && wei - fee <= idle && (BigInt(risk[2]) === 0n || wei <= BigInt(risk[2])) && (BigInt(risk[3]) === 0n || out + wei <= BigInt(risk[3]));
    options.push({ pool, label: pool === MAIN ? "Wicketgate main pool" : "LaneHub lane", feeQor: Number(fee) / 1e18, ok });
  }
  options.sort((a, b) => Number(b.ok) - Number(a.ok) || a.feeQor - b.feeQor);
  return { best: options.find((o) => o.ok), options };
}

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
  const nonce = feedNonce > lastNonce ? feedNonce : lastNonce + 1n;
  const salt = `0x${randomBytes(32).toString("hex")}` as Hex;
  const exitAddr = await read<Address>(r.best.pool, "exitAddressFor", [D.evm, salt]);
  const wd = signQledgerTx({ chainId: NET.chainId, rollupId: ROLLUP, secretKey: lk.secretKey, publicKey: lk.publicKey, nonce, amount: AMOUNT_UQOR, recipient: hexToBech32(exitAddr, "qor") });
  const posted = await sendNative(D, [postRollupDataMsg({ poster: D.cosmos, rollupId: ROLLUP, data: encodeQledgerTx(wd) })], { gas: 700_000 });
  lastNonce = nonce;
  const postedAt = now();
  await report(id, "running", { posted: { at: postedAt, tx: posted.transactionHash, amountQor: 0.5, exitAddr } });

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

for (;;) {
  try {
    const jobs = (await (await fetch(`${RELAY}/demo/pending`, { headers: H })).json()) as { id: string }[];
    for (const j of jobs) {
      log(`job ${j.id}`);
      await runOne(j.id).catch(async (e) => { log(`job ${j.id} failed: ${e?.shortMessage ?? e?.message ?? e}`); await report(j.id, "failed", {}, String(e?.shortMessage ?? e?.message ?? e)); });
    }
  } catch (e: any) {
    log(`poll failed: ${e?.message ?? e}`);
  }
  await sleep(5000);
}
