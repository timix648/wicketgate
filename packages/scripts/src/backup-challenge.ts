// Backup challenger: the second line of defence for one known batch. It waits until the batch is
// rejected (normally by a watcher, in seconds); if it is still open after --after seconds, it rebuilds
// the ledger from the chain, builds the RDK fraud proof for that batch, checks it with the RDK's own
// fraud check, and sends it from --as. With --dry-run it only builds and checks the proof.
//   npx tsx src/backup-challenge.ts <rollup> <batch-index> [--as W2] [--after 60] [--dry-run]
import {
  RestClient, QledgerLedger, EMPTY_INBOX_ACC, executeQledger, qledgerAccumulate,
  buildQledgerFraudProof, checkQledgerFraud, challengeBatchMsg,
} from "@qorechain/rdk";
import { account, NET } from "@wicketgate/core/env";
import { sendNative, sendWithGasRetry, challengeGas, explorerTx } from "@wicketgate/core/chain";
import { robustRest, fetchQledgerEntriesPruneSafe } from "@wicketgate/core/robust-rest";
import { politeFetch } from "@wicketgate/core/polite";

const args = process.argv.slice(2);
const opt = (n: string, d?: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d; };
const [ID, IDX] = args.filter((a, i) => !a.startsWith("--") && !args[i - 1]?.match(/^--(as|after)$/));
const INDEX = Number(IDX);
const AS = opt("as", "W2")!;
const AFTER = Number(opt("after", "60"));
const DRY = args.includes("--dry-run");
const rest = robustRest(new RestClient(NET.rest, { fetch: politeFetch as any }));
const env = { chainId: NET.chainId, rollupId: ID };
const log = (m: string) => console.log(`${new Date().toISOString()} [backup ${ID} #${INDEX}] ${m}`);
const hex = (v: unknown) => String(v ?? "").replace(/^0x/, "").toLowerCase();

async function proofFor(b: any) {
  // the ledger and accumulator just before this batch: every earlier batch that was not rejected
  const ledger = new QledgerLedger();
  let acc: Uint8Array | string = EMPTY_INBOX_ACC;
  for (let i = 0; i < INDEX; i++) {
    const x = await rest.getBatch(ID, i);
    if (x.status === "rejected") continue;
    const e = await fetchQledgerEntriesPruneSafe(rest, { ...env, from: x.inboxStart, to: x.inboxEnd, accFrom: acc });
    executeQledger(env, ledger, e);
    acc = qledgerAccumulate({ ...env, from: x.inboxStart, accFrom: acc, entries: e });
  }
  const entries = await fetchQledgerEntriesPruneSafe(rest, { ...env, from: b.inboxStart, to: b.inboxEnd, accFrom: acc });
  const honest = executeQledger(env, ledger.clone(), entries);
  const wrong = hex(Buffer.from(honest.stateRoot).toString("hex")) !== hex(b.stateRoot)
    || (hex(Buffer.from(honest.withdrawalsRoot).toString("hex")) !== hex(b.withdrawalsRoot) && !(hex(b.withdrawalsRoot) === "" && honest.withdrawals.length === 0));
  const { proof } = buildQledgerFraudProof(env, ledger, acc, entries);
  const claim = { inboxStart: b.inboxStart, inboxEnd: b.inboxEnd, dataHash: b.dataHash, prevStateRoot: b.prevStateRoot, stateRoot: b.stateRoot, withdrawalsRoot: b.withdrawalsRoot ?? "" };
  return { wrong, proof, holds: checkQledgerFraud(env, claim, proof) };
}

async function main() {
  if (!ID || !Number.isInteger(INDEX)) throw new Error("usage: backup-challenge <rollup> <batch-index> [--as W2] [--after 60] [--dry-run]");
  const t0 = Date.now();
  let b = await rest.getBatch(ID, INDEX);
  if (DRY) {
    const p = await proofFor(b);
    log(`dry run: batch status ${b.status}; re-execution says ${p.wrong ? "WRONG" : "correct"}; RDK fraud check on our proof: ${p.holds ? "HOLDS" : "does not hold"}`);
    return;
  }
  while (b.status === "submitted" && Date.now() - t0 < AFTER * 1000) {
    await new Promise((r) => setTimeout(r, 3000));
    b = await rest.getBatch(ID, INDEX);
  }
  if (b.status !== "submitted") { log(`batch is ${b.status}; nothing to do (${Math.round((Date.now() - t0) / 1000)} s)`); return; }
  log(`still open after ${AFTER} s: building the fraud proof from the chain`);
  const p = await proofFor(b);
  if (!p.wrong || !p.holds) { log(`NOT sending: re-execution says ${p.wrong ? "wrong" : "correct"}, fraud check ${p.holds ? "holds" : "does not hold"}`); process.exitCode = 1; return; }
  const me = await account(AS);
  try {
    const r = await sendWithGasRetry(me, [challengeBatchMsg({ challenger: me.cosmos, rollupId: ID, batchIndex: INDEX, proof: p.proof })], { gas: challengeGas(p.proof), log });
    log(`CHALLENGED from ${AS}: ${explorerTx(r.transactionHash)}`);
  } catch (e: any) {
    if (/is rejected|already rejected|already finalized/i.test(String(e?.message))) log("a watcher got there first: already rejected");
    else throw e;
  }
}
main().catch((e) => { console.error(e?.shortMessage ?? e?.message ?? e); process.exitCode = 1; });
