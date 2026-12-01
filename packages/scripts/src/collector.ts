// Collector: pays out every exit that was not paid instantly. When the operator cannot pay an exit
// (the pre-confirmers did not vouch, a pool refused it, a payout reverted), the withdrawal is still
// its owner's: it sits in the rollup's inbox, addressed to the exit address. The operator files it
// here (/api/operator/collect/add). Once the batch that carries the withdrawal is final, this service
//   1. executes the withdrawal on QoreChain to the exit address (MsgExecuteWithdrawal, with its
//      Merkle proof against the batch's withdrawals root, which must match our own replay), then
//   2. sweeps the exit address to the owner: PreconfPool.claimUnconfirmed or the pool's
//      sweepToBeneficiary. Both can be called by anyone and pay only the beneficiary.
// It reports each step back, so the visitor's exit card shows "collected" with the transaction.
// Usage: npx tsx src/collector.ts   (needs WICKETGATE_RELAY_URL / WICKETGATE_RELAY_TOKEN)
import { getAddress, keccak256, toHex, type Address, type Hex } from "viem";
import { RestClient, executeWithdrawalMsg, isRestNotFound, qledgerWithdrawalProof, qledgerWithdrawalsRoot, bytesToHex } from "@qorechain/rdk";
import { account, NET } from "@wicketgate/core/env";
import { explorerTx, sendNative } from "@wicketgate/core/chain";
import { artifact, closeWindow, openWindow, publicClient, walletFor, windowBudget, withAccountLock } from "@wicketgate/core/evm";
import { InboxFollower } from "@wicketgate/core/preconf";
import { robustRest } from "@wicketgate/core/robust-rest";
import { politeFetch } from "@wicketgate/core/polite";
import { recipientAddress } from "@wicketgate/core/exit-tree";

const RELAY = process.env.WICKETGATE_RELAY_URL!, TOKEN = process.env.WICKETGATE_RELAY_TOKEN!;
if (!RELAY || !TOKEN) throw new Error("WICKETGATE_RELAY_URL and WICKETGATE_RELAY_TOKEN are required");
const H = { "content-type": "application/json", authorization: `Bearer ${TOKEN}` };
const ROLE = (process.argv[process.argv.indexOf("--as") + 1] ?? "PRECONF_3") as any;
const INTERVAL_MS = 120_000;
const PP = artifact("PreconfPool").abi, POOL = artifact("ExitPool").abi;
const rest = robustRest(new RestClient(NET.rest, { fetch: politeFetch as any }));
const log = (m: string) => console.log(`${new Date().toISOString()} [collector] ${m}`);
const hx = (v: Uint8Array | string) => (typeof v === "string" ? v : bytesToHex(v)).replace(/^0x/, "").toLowerCase();

interface Job { id: string; target: string; pool: Address; beneficiary: Address; salt: Hex; amountUqor: string; kind: "preconf" | "pool"; createdAt: number; note?: string }

const report = (id: string, body: Record<string, unknown>) =>
  fetch(`${RELAY}/collect/done`, { method: "POST", headers: H, body: JSON.stringify({ id, ...body }) }).catch(() => undefined);

const followers = new Map<string, InboxFollower>();
const follower = (id: string) => { let f = followers.get(id); if (!f) { f = new InboxFollower(id); followers.set(id, f); } return f; };
const batches = new Map<string, any[]>();
async function batchFor(rollupId: string, inboxIndex: number) {
  const list = batches.get(rollupId) ?? [];
  batches.set(rollupId, list);
  while (list.length && list[list.length - 1].status !== "finalized") list.pop();
  for (let i = list.length; ; i++) {
    try { list.push(await rest.getBatch(rollupId, i)); } catch (e) { if (isRestNotFound(e)) break; throw e; }
  }
  return list.find((b) => b.status !== "rejected" && Number(b.inboxStart) < inboxIndex && inboxIndex <= Number(b.inboxEnd));
}

/** Say what a job waits for, once per change, so the exit card can show it. */
const lastNote = new Map<string, string>();
async function waiting(j: Job, note: string) {
  if (lastNote.get(j.id) === note) return;
  lastNote.set(j.id, note);
  await report(j.id, { status: "waiting", note });
}

async function handle(me: any, j: Job) {
  const abi = j.kind === "preconf" ? PP : POOL;
  const exitAddr = getAddress((await publicClient.readContract({ address: j.pool, abi, functionName: "exitAddressFor", args: [j.beneficiary, j.salt] })) as string);
  // already handled by the pool: claimed to its owner, or pre-confirmed (paid early, the pool settles it)
  if (j.kind === "preconf") {
    const mark = (await publicClient.readContract({ address: j.pool, abi: PP, functionName: "preconfOfExit", args: [exitAddr] })) as string;
    if (!/^0x0*$/.test(mark)) {
      const claimed = mark.toLowerCase() === keccak256(toHex("wicketgate.preconf.claimed")).toLowerCase();
      log(`${j.id}: the pool already ${claimed ? "paid this exit to its owner" : "pre-confirmed and paid this exit"}; nothing to collect`);
      await report(j.id, { status: "collected", note: claimed ? "paid to your address by the pool" : "paid early by the pre-confirmation pool" });
      return;
    }
  }
  const want = BigInt(j.amountUqor) * 10n ** 12n;
  const bal = await publicClient.getBalance({ address: exitAddr });
  if (bal >= want) {
    // the withdrawal has been paid to the exit address: sweep it to its owner
    const fn = j.kind === "preconf" ? "claimUnconfirmed" : "sweepToBeneficiary";
    const hash = await withAccountLock(me, async () => {
      await openWindow(me, { blocks: 300, maxTxs: 1, maxValueUqor: await windowBudget(1, 500_000n), allowedTargets: [j.pool] });
      try {
        const h = await walletFor(me).writeContract({ address: j.pool, abi, functionName: fn, args: [j.beneficiary, j.salt], gas: 500_000n } as any);
        const rc = await publicClient.waitForTransactionReceipt({ hash: h });
        if (rc.status !== "success") throw new Error(`${fn} reverted (${h})`);
        return h;
      } finally {
        await closeWindow(me);
      }
    });
    log(`${j.id}: ${Number(want) / 1e18} QOR collected to ${j.beneficiary} with ${fn}: ${hash}`);
    await report(j.id, { status: "collected", txHash: hash, note: `paid to your address with ${fn}` });
    return;
  }
  // find the withdrawal in the inbox, then the batch that carries it
  const f = follower(j.target);
  await f.catchUp();
  const w = f.find(exitAddr, BigInt(j.amountUqor));
  if (!w) {
    if (Date.now() - j.createdAt > 6 * 3600_000) await report(j.id, { status: "failed", error: "no withdrawal to this exit's address is in the rollup's inbox, so there is nothing to collect" });
    else await waiting(j, "looking for the withdrawal in the rollup's inbox");
    return;
  }
  const b = await batchFor(j.target, w.inboxIndex);
  if (!b) return waiting(j, `waiting for ${j.target}'s operator to batch inbox entry ${w.inboxIndex}`);
  if (b.status !== "finalized") return waiting(j, `in batch ${b.batchIndex}; collected once its challenge window closes`);
  const ws = f.batchWithdrawals(Number(b.inboxStart), Number(b.inboxEnd));
  if (hx(qledgerWithdrawalsRoot(NET.chainId, j.target, ws)) !== hx(b.withdrawalsRoot)) {
    log(`${j.target} batch ${b.batchIndex}: its withdrawals root differs from our replay; not executing from it`);
    return waiting(j, `batch ${b.batchIndex} lists withdrawals our replay does not produce; the team is checking it`);
  }
  const k = ws.findIndex((x) => recipientAddress(x.recipient) === exitAddr && x.amount === BigInt(j.amountUqor));
  if (k < 0) return waiting(j, `batch ${b.batchIndex} does not list this withdrawal`);
  const x = ws[k];
  const r = await withAccountLock(me, () => sendNative(me, [executeWithdrawalMsg({
    submitter: me.cosmos, rollupId: j.target, batchIndex: Number(b.batchIndex), withdrawalIndex: x.index.toString(),
    recipient: x.recipient, denom: "uqor", amount: x.amount.toString(), proof: qledgerWithdrawalProof(NET.chainId, j.target, ws, k),
  })], { gas: 600_000 }));
  log(`${j.id}: executed withdrawal ${x.index} of ${j.target} batch ${b.batchIndex} to ${exitAddr}: ${explorerTx(r.transactionHash)}`);
  await waiting(j, `the chain paid the exit address (${r.transactionHash.slice(0, 12)}…); sweeping it to you`);
}

async function main() {
  const me = await account(ROLE);
  log(`collecting unpaid exits as ${ROLE} (${me.evm})`);
  for (;;) {
    try {
      const jobs = (await (await fetch(`${RELAY}/collect/pending`, { headers: H })).json()) as Job[];
      for (const j of jobs) await handle(me, j).catch((e) => log(`${j.id}: ${String(e?.shortMessage ?? e?.message ?? e).split("\n")[0].slice(0, 200)}`));
    } catch (e: any) {
      log(`poll failed: ${e?.message ?? e}`);
    }
    await new Promise((r) => setTimeout(r, INTERVAL_MS));
  }
}
main();
