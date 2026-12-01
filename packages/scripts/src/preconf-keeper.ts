// Settles PreconfPool. For every open pre-confirmation: once the batch carrying its inbox entry has
// finalised, it executes the withdrawal to the pool's exit address and calls settle, which sweeps
// it back into the pool and frees both signers' bonds. Past the deadline and still unpaid, it calls
// markDefault (the signers' bonds repay the pool); a payment that arrives after that is swept in.
// Sends from PRECONF_1, which otherwise only signs off chain.
// Usage: npx tsx src/preconf-keeper.ts [--interval 30]
import { readFileSync } from "node:fs";
import { RestClient, executeWithdrawalMsg, isRestNotFound, qledgerWithdrawalProof, qledgerWithdrawalsRoot, bytesToHex } from "@qorechain/rdk";
import { getAddress, type Address, type Hex } from "viem";
import { account, NET } from "@wicketgate/core/env";
import { explorerTx, sendNative } from "@wicketgate/core/chain";
import { artifact, closeWindow, getEventsChunked, openWindow, publicClient, walletFor, windowBudget, withAccountLock } from "@wicketgate/core/evm";
import { InboxFollower, rollupKeyOf } from "@wicketgate/core/preconf";
import { discoverRollups } from "@wicketgate/core/preconf-policy";
import { recipientAddress } from "@wicketgate/core/exit-tree";
import { politeFetch } from "@wicketgate/core/polite";
import { robustRest } from "@wicketgate/core/robust-rest";

const arg = (k: string, d: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const INTERVAL_MS = Number(arg("interval", "30")) * 1000;
// rollups are found from the chain (any rollup a pre-confirmation names), as the signers find them
const DEP = JSON.parse(readFileSync(new URL("../../../deployments/preconf.json", import.meta.url), "utf8"));
const POOL = getAddress(DEP.pool) as Address;
const PP = artifact("PreconfPool").abi;
const rest = robustRest(new RestClient(NET.rest, { fetch: politeFetch as any }));
const log = (m: string) => console.log(`${new Date().toISOString()} [preconf-keeper] ${m}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const hx = (v: Uint8Array | string) => (typeof v === "string" ? v : bytesToHex(v)).replace(/^0x/, "").toLowerCase();

const followers = new Map<string, InboxFollower>(); // rollupKey -> replay, made on first need
let idsByKey = new Map<string, string>();
async function followerFor(rollupKey: Hex): Promise<InboxFollower | undefined> {
  const k = rollupKey.toLowerCase();
  if (!idsByKey.has(k)) idsByKey = new Map((await discoverRollups()).map((r) => [rollupKeyOf(r.rollupId).toLowerCase(), r.rollupId]));
  const id = idsByKey.get(k);
  if (!id) return undefined;
  if (!followers.has(k)) followers.set(k, new InboxFollower(id));
  return followers.get(k);
}
const batches = new Map<string, any[]>(); // rollupId -> batches read so far (finalised ones never change)
const executed = new Set<string>();
const failures = new Map<string, number>();
const backoffUntil = new Map<string, number>();
let fromBlock = BigInt(DEP.block);
const known = new Map<Hex, { rollupKey: Hex; inboxIndex: number; exitAddr: Address }>();

async function batchFor(rollupId: string, inboxIndex: number) {
  const list = batches.get(rollupId) ?? [];
  batches.set(rollupId, list);
  // re-read the tail: a batch may move from submitted to finalised
  while (list.length && list[list.length - 1].status !== "finalized") list.pop();
  for (let i = list.length; ; i++) {
    try { list.push(await rest.getBatch(rollupId, i)); } catch (e) { if (isRestNotFound(e)) break; throw e; }
  }
  return list.find((b) => b.status !== "rejected" && Number(b.inboxStart) < inboxIndex && inboxIndex <= Number(b.inboxEnd));
}

async function evmCall(me: any, functionName: string, args: unknown[]) {
  return withAccountLock(me, async () => {
    await openWindow(me, { blocks: 300, maxTxs: 1, maxValueUqor: await windowBudget(1, 400_000n), allowedTargets: [POOL] });
    try {
      const hash = await walletFor(me).writeContract({ address: POOL, abi: PP, functionName, args, gas: 400_000n } as any);
      const rc = await publicClient.waitForTransactionReceipt({ hash });
      log(`${functionName}(${String(args[0]).slice(0, 10)}): ${rc.status} ${hash}`);
    } finally {
      await closeWindow(me);
    }
  });
}

async function round(me: any) {
  const head = await publicClient.getBlockNumber();
  if (head >= fromBlock) {
    for (const ev of await getEventsChunked({ address: POOL, abi: PP as any, eventName: "Preconfirmed", fromBlock, toBlock: head })) {
      known.set(ev.args.id, { rollupKey: ev.args.rollupKey, inboxIndex: Number(ev.args.inboxIndex), exitAddr: getAddress(ev.args.exitAddr) });
    }
    fromBlock = head + 1n;
  }
  const now = BigInt(Math.floor(Date.now() / 1000));
  for (const [id, p] of known) {
    const rec = (await publicClient.readContract({ address: POOL, abi: PP, functionName: "preconfs", args: [id] })) as any[];
    const [, , , , amountWei, , , deadline, status] = rec;
    const bal = await publicClient.getBalance({ address: p.exitAddr });
    if (Number(status) === 2) { known.delete(id); continue; } // settled
    const defaulted = Number(status) === 3;
    if (defaulted && bal > 0n) { await evmCall(me, "sweepLate", [id]); continue; } // a late payment: back into the pool
    if (!defaulted && bal >= BigInt(amountWei)) { await evmCall(me, "settle", [id]); continue; }
    // Not paid yet. Fetch the payment if a valid final batch carries it, even past the deadline: a
    // default is only for a withdrawal no batch will pay (on 1 Dec a keeper without fee money let
    // deadlines pass on payments that were waiting to be executed, and defaults followed).
    const f = await followerFor(p.rollupKey);
    if (!f) continue;
    const giveUp = async (why: string) => {
      if (!defaulted && now > BigInt(deadline)) { log(`${id.slice(0, 10)}: ${why}; marking the default`); await evmCall(me, "markDefault", [id]); }
      else if (defaulted && now > BigInt(deadline) + 86_400n) known.delete(id);
    };
    if (executed.has(id) || (backoffUntil.get(id) ?? 0) > Date.now()) continue;
    await f.catchUp();
    const b = await batchFor(f.rollupId, p.inboxIndex);
    if (!b) { if (now > BigInt(deadline) + 6n * 3600n) await giveUp("still not batched 6 hours past the deadline"); continue; }
    if (b.status === "rejected") { await giveUp(`batch ${b.batchIndex} was rejected`); continue; }
    if (b.status !== "finalized") continue; // its batch is still in its challenge window
    const ws = f.batchWithdrawals(Number(b.inboxStart), Number(b.inboxEnd));
    if (hx(qledgerWithdrawalsRoot(NET.chainId, f.rollupId, ws)) !== hx(b.withdrawalsRoot)) {
      log(`${f.rollupId} batch ${b.batchIndex}: its withdrawals root differs from our replay; not executing from it`);
      continue;
    }
    const k = ws.findIndex((w) => recipientAddress(w.recipient) === p.exitAddr);
    if (k < 0) { await giveUp(`final batch ${b.batchIndex} does not carry this withdrawal`); continue; }
    const w = ws[k];
    try {
      const r = await sendNative(me, [executeWithdrawalMsg({
        submitter: me.cosmos, rollupId: f.rollupId, batchIndex: Number(b.batchIndex), withdrawalIndex: w.index.toString(),
        recipient: w.recipient, denom: "uqor", amount: w.amount.toString(), proof: qledgerWithdrawalProof(NET.chainId, f.rollupId, ws, k),
      })], { gas: 600_000 });
      executed.add(id);
      log(`executed withdrawal ${w.index} of ${f.rollupId} batch ${b.batchIndex} to ${p.exitAddr}: ${explorerTx(r.transactionHash)}`);
    } catch (e: any) {
      const msg = String(e?.message ?? e);
      if (/withdrawal already executed/.test(msg)) {
        // done already (by us earlier, or by anyone): never pay for this transaction again. The balance
        // check settles an open one next round; a defaulted one with nothing left to sweep is finished.
        executed.add(id);
        if (defaulted && bal === 0n) known.delete(id);
        continue;
      }
      // any other failure: back off this one for an hour after three tries, so a stuck exit cannot
      // drain the keeper's fee money (1 Dec: 542 failed retries cost about 50 QOR)
      const n = (failures.get(id) ?? 0) + 1;
      failures.set(id, n);
      if (n >= 3) { backoffUntil.set(id, Date.now() + 3_600_000); failures.delete(id); }
      log(`execute withdrawal for ${id.slice(0, 10)}: ${msg.slice(0, 160)}`);
    }
  }
}

async function main() {
  const me = await account("PRECONF_1");
  log(`following ${POOL} for every rollup it pre-confirms, from block ${fromBlock}`);
  for (;;) {
    await round(me).catch((e) => log(`round: ${e?.shortMessage ?? e?.message ?? e}`));
    await sleep(INTERVAL_MS);
  }
}
main();
