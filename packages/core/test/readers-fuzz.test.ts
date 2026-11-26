// Differential fuzz of Wicketgate's two independent inbox readers: robustRest + the RDK fetcher (W1, W2)
// and the independent reader (W5). Random inbox histories, each post delivered in a randomly chosen
// transaction shape, random payload sizes and random batch ranges: both readers must return exactly
// the same entries, and both must refuse a history whose transaction carries bytes other than the
// chain committed to. A disagreement would mean one reader can be blinded or fooled where the other
// is not. Seeded, so a failure reproduces.
import { describe, expect, it } from "vitest";
import { EMPTY_INBOX_ACC, fetchQledgerEntries, postedDataHash, qledgerAccumulate, type RestClient } from "@qorechain/rdk";
import { fetchEntriesIndependent } from "../src/independent-entries.ts";
import { robustRest } from "../src/robust-rest.ts";

const CHAIN = "qorechain-diana", R = "fuzz-rollup", POST = "/qorechain.rdk.v1.MsgPostRollupData", POSTER = "qor1posterxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx";
let seed = 20261126n;
const rnd = () => { seed = (seed * 6364136223846793005n + 1442695040888963407n) & ((1n << 64n) - 1n); return Number(seed >> 33n); };
const bytes = (n: number) => Uint8Array.from({ length: n }, () => rnd() % 256);
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");
const post = (p: Uint8Array) => ({ "@type": POST, poster: POSTER, rollup_id: R, data: b64(p) });
const SHAPES: ((p: Uint8Array) => any[])[] = [
  (p) => [post(p)],
  (p) => [{ "@type": "/cosmos.authz.v1beta1.MsgExec", grantee: "qor1g", msgs: [post(p)] }],
  (p) => [{ "@type": "/cosmos.authz.v1beta1.MsgExec", msgs: [{ "@type": "/cosmos.authz.v1beta1.MsgExec", msgs: [post(p)] }] }],
  (p) => [{ "@type": "/cosmos.group.v1.MsgSubmitProposal", messages: [post(p)], exec: "EXEC_TRY" }],
  (p) => [{ "@type": "/some.account.v1.MsgExecuteCosmos", cosmos_messages: [{ inner: post(p) }] }],
];

// One more shape, the one RDK 0.9.1 added: a group proposal executed LATER. The posted bytes sit in
// the transaction that submitted the proposal; the rdk_data_posted event sits in the later
// transaction that executes it (group MsgExec, or a MsgVote that executes it).
const LATER = SHAPES.length;

function history(n: number, tamperAt = -1) {
  const payloads = Array.from({ length: n }, () => bytes(1 + (rnd() % 400)));
  const entries = payloads.map((p, i) => ({ height: BigInt(100 + i), poster: POSTER, payload: p }));
  const submits: any[] = [];
  const txs = payloads.map((p, i) => {
    const carried = i === tamperAt ? (() => { const c = Uint8Array.from(p); c[rnd() % c.length] ^= 1 + (rnd() % 255); return c; })() : p;
    const shape = rnd() % (SHAPES.length + 1);
    const events: any[] = [{ type: "rdk_data_posted", attributes: [{ key: "rollup_id", value: R }, { key: "sequence", value: String(i + 1) }, { key: "poster", value: POSTER }, { key: "data_hash", value: hex(postedDataHash(p)) }] }];
    if (shape !== LATER) return { txhash: `TX${i}`, height: String(100 + i), tx: { body: { messages: SHAPES[shape](carried) } }, events };
    const pid = String(5000 + i);
    submits.push({ txhash: `SUB${i}`, height: String(40 + i), tx: { body: { messages: [{ "@type": "/cosmos.group.v1.MsgSubmitProposal", messages: [post(carried)], exec: "EXEC_UNSPECIFIED" }] } }, events: [{ type: "cosmos.group.v1.EventSubmitProposal", attributes: [{ key: "proposal_id", value: `"${pid}"` }] }] });
    const exec = rnd() % 2 ? { "@type": "/cosmos.group.v1.MsgExec", proposal_id: pid, executor: "qor1x" } : { "@type": "/cosmos.group.v1.MsgVote", proposal_id: pid, voter: "qor1v", option: "VOTE_OPTION_YES", exec: "EXEC_TRY" };
    events.push({ type: "cosmos.group.v1.EventExec", attributes: [{ key: "proposal_id", value: `"${pid}"` }, { key: "result", value: "PROPOSAL_EXECUTOR_RESULT_SUCCESS" }] });
    return { txhash: `TX${i}`, height: String(100 + i), tx: { body: { messages: [exec] } }, events };
  });
  return { payloads, entries, txs, submits };
}

function rest(txs: any[], entries: any[], submits: any[] = []): RestClient {
  return {
    searchTxs: async (q: string) => {
      if (q.startsWith("rdk_data_posted")) return structuredClone(txs);
      const id = q.match(/EventSubmitProposal\.proposal_id='"?(\d+)"?'/)?.[1];
      return id ? structuredClone(submits.filter((t) => t.events[0].attributes[0].value === `"${id}"`)) : [];
    },
    getPostedData: async (_r: string, to: any) => ({ inboxAcc: hex(qledgerAccumulate({ chainId: CHAIN, rollupId: R, from: 0n, accFrom: EMPTY_INBOX_ACC, entries: entries.slice(0, Number(to)) } as any)) }),
    getInbox: async () => ({ headSequence: entries.length, headAcc: hex(qledgerAccumulate({ chainId: CHAIN, rollupId: R, from: 0n, accFrom: EMPTY_INBOX_ACC, entries } as any)) }),
  } as unknown as RestClient;
}

describe("differential fuzz: the two inbox readers", () => {
  it("agree on 300 random honest histories in random transaction shapes", async () => {
    for (let c = 0; c < 300; c++) {
      const n = 1 + (rnd() % 24);
      const { payloads, entries, txs, submits } = history(n);
      const to = 1 + (rnd() % n);
      const input = { chainId: CHAIN, rollupId: R, from: 0, to, accFrom: EMPTY_INBOX_ACC };
      const a = await fetchQledgerEntries(robustRest(rest(txs, entries, submits)), input as any);
      const b = await fetchEntriesIndependent(rest(txs, entries, submits), input as any);
      expect(a.map((e: any) => hex(e.payload)), `case ${c}`).toEqual(payloads.slice(0, to).map(hex));
      expect(b.map((e: any) => hex(e.payload)), `case ${c}`).toEqual(a.map((e: any) => hex(e.payload)));
    }
  });

  it("both refuse 200 random histories where one transaction carries other bytes than the chain committed to", async () => {
    for (let c = 0; c < 200; c++) {
      const n = 1 + (rnd() % 24);
      const at = rnd() % n;
      const { entries, txs, submits } = history(n, at);
      const input = { chainId: CHAIN, rollupId: R, from: 0, to: n, accFrom: EMPTY_INBOX_ACC };
      await expect(fetchQledgerEntries(robustRest(rest(txs, entries, submits)), input as any), `case ${c}`).rejects.toThrow();
      await expect(fetchEntriesIndependent(rest(txs, entries, submits), input as any), `case ${c}`).rejects.toThrow();
    }
  });
});
