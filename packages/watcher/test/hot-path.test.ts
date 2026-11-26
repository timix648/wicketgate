// The hot path against a simulated chain: real qledger batches built with the RDK's own executor,
// fed to the real Watcher. Only the network is replaced: inbox reads come from the simulated inbox,
// batch reads from the simulated chain, and the challenge transaction is captured, not broadcast.
import { beforeEach, describe, expect, it, vi } from "vitest";

const sent: any[] = [];
vi.mock("@wicketgate/core/chain", async (orig) => ({
  ...(await orig<any>()),
  sendNative: vi.fn(async (_acc: unknown, msgs: any[]) => { sent.push(...msgs); return { transactionHash: `FAKE${sent.length}` }; }),
}));

import {
  EMPTY_INBOX_ACC, QLEDGER_DEPOSIT_POSTER_PREFIX, QledgerLedger, createRdkRegistry, encodeQledgerDeposit, encodeQledgerTx,
  executeQledger, hexToBech32, inboxRangeHash, qledgerAccumulate, qledgerKeypairFromSeed, signQledgerTx, submitBatchMsg,
  bytesToHex, postRollupDataMsg, postedDataHash, type QledgerEntry,
} from "@qorechain/rdk";
import { inboxEntriesFromWs } from "@wicketgate/core/ws-entries";
import { TxBody, TxRaw } from "cosmjs-types/cosmos/tx/v1beta1/tx";
import { submittedBatchesFromTx } from "@wicketgate/core/batch-msg";
import { Watcher, warmUpFraudPath } from "../src/watcher.js";

const CHAIN = "qorechain-diana";
const ROLLUP = "sim-rollup";
const env = { chainId: CHAIN, rollupId: ROLLUP };
const alice = qledgerKeypairFromSeed(new Uint8Array(32).fill(1));
const toAddr = hexToBech32(`0x${"ab".repeat(20)}`, "qor");
const dep = (amount: bigint): QledgerEntry => ({ height: 1n, poster: `${QLEDGER_DEPOSIT_POSTER_PREFIX}qor1depositor`, payload: encodeQledgerDeposit(alice.accountId, amount) });
const wd = (nonce: number, amount: bigint): QledgerEntry => ({
  height: 1n, poster: "qor1poster",
  payload: encodeQledgerTx(signQledgerTx({ chainId: CHAIN, rollupId: ROLLUP, secretKey: alice.secretKey, publicKey: alice.publicKey, nonce, amount, recipient: toAddr })),
});
// the watcher keeps roots as 0x-prefixed lowercase hex
const hex = (u: Uint8Array | string) => `0x${(typeof u === "string" ? u : bytesToHex(u)).replace(/^0x/, "").toLowerCase()}`;
const flip = (u: Uint8Array) => { const c = Uint8Array.from(u); c[0] ^= 1; return c; };

// the simulated inbox: entries 1..4; batch 0 covers (0,2], batch 1 covers (2,4]
const inbox: QledgerEntry[] = [dep(10_000_000n), wd(0, 1_000_000n), dep(5_000_000n), wd(1, 2_000_000n)];
const range = (from: number, to: number) => inbox.slice(from, to);
const accAt = (n: number) => (n === 0 ? EMPTY_INBOX_ACC : qledgerAccumulate({ chainId: CHAIN, rollupId: ROLLUP, from: 0, accFrom: EMPTY_INBOX_ACC, entries: range(0, n) }));

// batch 0 honestly, giving the watcher's tip
const ledger0 = new QledgerLedger();
const r0 = executeQledger(env, ledger0, range(0, 2));
// batch 1, honest roots
const r1 = executeQledger(env, ledger0.clone(), range(2, 4));
const dataHash1 = inboxRangeHash({ chainId: CHAIN, rollupId: ROLLUP, from: 2, to: 4, accFrom: accAt(2), accTo: accAt(4) });

const reg = createRdkRegistry() as any;
function submissionTx(over: { stateRoot?: Uint8Array; withdrawalsRoot?: Uint8Array; prevStateRoot?: Uint8Array } = {}) {
  const m = submitBatchMsg({
    sequencer: "qor1sequencer", rollupId: ROLLUP, batchIndex: 1, txCount: 2, dataHash: dataHash1,
    prevStateRoot: over.prevStateRoot ?? r0.stateRoot, stateRoot: over.stateRoot ?? r1.stateRoot, withdrawalsRoot: over.withdrawalsRoot ?? r1.withdrawalsRoot,
  });
  const bodyBytes = TxBody.encode(TxBody.fromPartial({ messages: [{ typeUrl: m.typeUrl, value: reg.encode(m) }] })).finish();
  return Buffer.from(TxRaw.encode(TxRaw.fromPartial({ bodyBytes, authInfoBytes: new Uint8Array(), signatures: [] })).finish()).toString("base64");
}

function watcher() {
  const logs: string[] = [];
  const w = new Watcher({
    rollups: [ROLLUP], mode: "challenge", feedDir: "/tmp/wg-hot-test", pool: `0x${"11".repeat(20)}` as any,
    me: { cosmos: "qor1watcher", evm: `0x${"22".repeat(20)}` } as any, log: (m: string) => logs.push(m),
  } as any);
  const reads = { batch: 0, entries: 0 };
  // the network, simulated
  // stands in for the reader's network part only; it caches the way the real one does
  (w as any).readEntries = async (_r: string, from: number, to: number, _acc: unknown, _hot: boolean, key: string) => {
    reads.entries++;
    const got = range(from, to);
    (w as any).entryCache.set(key, got);
    return got;
  };
  (w as any).hotRest = { getBatch: async () => { reads.batch++; return chainBatch; } };
  (w as any).tips.set(ROLLUP, { next: 1, end: 2, root: hex(r0.stateRoot), ledger: ledger0.clone(), acc: accAt(2) });
  return { w, logs, reads };
}
let chainBatch: any;
const hx = (u: Uint8Array) => Buffer.from(u).toString("hex"); // the chain serves roots as hex
function setChainBatch(stateRoot: Uint8Array, withdrawalsRoot: Uint8Array) {
  chainBatch = { status: "submitted", inboxStart: 2, inboxEnd: 4, stateRoot: hx(stateRoot), prevStateRoot: hx(r0.stateRoot), dataHash: hx(dataHash1), withdrawalsRoot: hx(withdrawalsRoot) };
}

beforeEach(() => { sent.length = 0; });

describe("the hot path, on a simulated chain", () => {
  it("passes an honest batch decoded from its transaction, with no batch read, and advances its tip", async () => {
    setChainBatch(r1.stateRoot, r1.withdrawalsRoot);
    const { w, logs, reads } = watcher();
    const [sub] = submittedBatchesFromTx(submissionTx());
    await w.hotCheck(ROLLUP, 1, sub);
    expect(reads.batch).toBe(0);
    expect(sent).toHaveLength(0);
    expect(logs.join("\n")).toMatch(/batch 1 matches.*decoded from its transaction/);
    expect((w as any).tips.get(ROLLUP)).toMatchObject({ next: 2, end: 4, root: hex(r1.stateRoot) });
  });

  it("challenges a forged state root at once, with a fraud proof the RDK's own check accepts", async () => {
    setChainBatch(flip(r1.stateRoot), r1.withdrawalsRoot);
    const { w, logs, reads } = watcher();
    const [sub] = submittedBatchesFromTx(submissionTx({ stateRoot: flip(r1.stateRoot) }));
    await w.hotCheck(ROLLUP, 1, sub);
    expect(reads.batch).toBe(0);
    expect(sent).toHaveLength(1);
    expect(sent[0].typeUrl).toMatch(/MsgChallengeBatch$/);
    expect(Number(sent[0].value.batchIndex)).toBe(1);
    expect(logs.join("\n")).toMatch(/batch 1 is WRONG/);
    expect((w as any).tips.get(ROLLUP).next).toBe(1); // never builds on a wrong batch
  });

  it("challenges a fabricated withdrawals root (the batch 12 kind of lie)", async () => {
    const fake = flip(r1.withdrawalsRoot);
    setChainBatch(r1.stateRoot, fake);
    const { w } = watcher();
    const [sub] = submittedBatchesFromTx(submissionTx({ withdrawalsRoot: fake }));
    await w.hotCheck(ROLLUP, 1, sub);
    expect(sent).toHaveLength(1);
  });

  it("does not trust a decoded batch that does not build on its tip: reads the chain's record instead", async () => {
    setChainBatch(r1.stateRoot, r1.withdrawalsRoot);
    const { w, logs, reads } = watcher();
    const [sub] = submittedBatchesFromTx(submissionTx({ prevStateRoot: flip(r0.stateRoot) }));
    await w.hotCheck(ROLLUP, 1, sub);
    expect(reads.batch).toBe(1);
    expect(sent).toHaveLength(0);
    expect(logs.join("\n")).toMatch(/batch 1 matches.*read from the chain/);
  });

  it("re-executes the inbox ahead, so the landing batch is only compared", async () => {
    setChainBatch(flip(r1.stateRoot), r1.withdrawalsRoot);
    const { w, logs, reads } = watcher();
    w.prefetch(ROLLUP, 4);
    await vi.waitFor(() => expect(logs.join("\n")).toMatch(/read ahead and re-executed inbox 3..4/), { timeout: 3000 });
    const [sub] = submittedBatchesFromTx(submissionTx({ stateRoot: flip(r1.stateRoot) }));
    await w.hotCheck(ROLLUP, 1, sub);
    expect(reads.entries).toBe(1); // read once, ahead of the batch
    expect(sent).toHaveLength(1);
    expect(logs.join("\n")).toMatch(/re-executed ahead/);
  });

  it("after the start-up warm-up, sends the challenge within 500 ms of the announcement (no network read, no retry)", async () => {
    warmUpFraudPath();
    setChainBatch(flip(r1.stateRoot), r1.withdrawalsRoot);
    const { w, logs } = watcher();
    w.prefetch(ROLLUP, 4);
    await vi.waitFor(() => expect(logs.join("\n")).toMatch(/read ahead and re-executed/), { timeout: 3000 });
    const [sub] = submittedBatchesFromTx(submissionTx({ stateRoot: flip(r1.stateRoot) }));
    await w.hotCheck(ROLLUP, 1, sub);
    const ms = Number(logs.join("\n").match(/challenge FAKE\d+ (\d+) ms after the announcement/)?.[1]);
    console.log(`announcement to challenge sent: ${ms} ms`);
    // typically 30 to 50 ms; the bound only has to catch a read or a retry (seconds), not CPU load
    expect(ms).toBeLessThan(500);
  });

  it("challenges a second, different forgery at the same index (the chain reuses a rejected index)", async () => {
    const { w } = watcher();
    setChainBatch(flip(r1.stateRoot), r1.withdrawalsRoot);
    await w.hotCheck(ROLLUP, 1, submittedBatchesFromTx(submissionTx({ stateRoot: flip(r1.stateRoot) }))[0]);
    const fake = flip(r1.withdrawalsRoot);
    setChainBatch(r1.stateRoot, fake);
    await w.hotCheck(ROLLUP, 1, submittedBatchesFromTx(submissionTx({ withdrawalsRoot: fake }))[0]);
    expect(sent).toHaveLength(2);
  });

  it("takes inbox entries from the websocket, checked against the chain's accumulator, with no read at all", async () => {
    setChainBatch(flip(r1.stateRoot), r1.withdrawalsRoot);
    const { w, reads, logs } = watcher();
    // batch 1's inbox as the websocket delivers it: entry 3 is a deposit event, entry 4 a post (raw tx + events)
    const accHex = (n: number) => { const a = accAt(n); return typeof a === "string" ? a.replace(/^0x/, "") : Buffer.from(a).toString("hex"); };
    w.ingest(inboxEntriesFromWs({ events: {
      "rdk_rollup_deposit.rollup_id": [ROLLUP], "rdk_rollup_deposit.sequence": ["3"], "rdk_rollup_deposit.account": [Buffer.from(alice.accountId).toString("hex")],
      "rdk_rollup_deposit.amount": ["5000000uqor"], "rdk_rollup_deposit.depositor": ["qor1depositor"], "rdk_rollup_deposit.inbox_acc": [accHex(3)],
    }, data: { value: { TxResult: { height: "1", tx: "", result: { code: 0 } } } } }));
    const e4 = inbox[3];
    const m = postRollupDataMsg({ poster: "qor1poster", rollupId: ROLLUP, data: e4.payload });
    const bodyBytes = TxBody.encode(TxBody.fromPartial({ messages: [{ typeUrl: m.typeUrl, value: reg.encode(m) }] })).finish();
    const tx = Buffer.from(TxRaw.encode(TxRaw.fromPartial({ bodyBytes, authInfoBytes: new Uint8Array(), signatures: [] })).finish()).toString("base64");
    w.ingest(inboxEntriesFromWs({ events: {
      "rdk_data_posted.rollup_id": [ROLLUP], "rdk_data_posted.sequence": ["4"], "rdk_data_posted.poster": ["qor1poster"],
      "rdk_data_posted.data_hash": [Buffer.from(postedDataHash(e4.payload)).toString("hex")], "rdk_data_posted.inbox_acc": [accHex(4)],
    }, data: { value: { TxResult: { height: "1", tx, result: { code: 0 } } } } }));
    w.prefetch(ROLLUP, 4);
    await vi.waitFor(() => expect(logs.join("\n")).toMatch(/re-executed inbox 3..4 \(2 entries, from the websocket\)/), { timeout: 3000 });
    await w.hotCheck(ROLLUP, 1, submittedBatchesFromTx(submissionTx({ stateRoot: flip(r1.stateRoot) }))[0]);
    expect(reads).toEqual({ batch: 0, entries: 0 });
    expect(sent).toHaveLength(1);
  });

  it("does not use websocket entries whose accumulator does not match the chain's", async () => {
    setChainBatch(r1.stateRoot, r1.withdrawalsRoot);
    const { w, reads } = watcher();
    const items = [3, 4].map((seq) => ({ rollupId: ROLLUP, seq, entry: inbox[seq - 1], inboxAcc: "ab".repeat(32) }));
    w.ingest(items);
    await w.hotCheck(ROLLUP, 1, submittedBatchesFromTx(submissionTx())[0]);
    expect(reads.entries).toBe(1); // fell back to reading the chain
    expect(sent).toHaveLength(0);
  });

  it("sends one challenge when the websocket delivers the same batch twice at once", async () => {
    setChainBatch(flip(r1.stateRoot), r1.withdrawalsRoot);
    const { w } = watcher();
    const [sub] = submittedBatchesFromTx(submissionTx({ stateRoot: flip(r1.stateRoot) }));
    await Promise.all([w.hotCheck(ROLLUP, 1, sub), w.hotCheck(ROLLUP, 1, sub)]);
    expect(sent).toHaveLength(1);
  });
});
