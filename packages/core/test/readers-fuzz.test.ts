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

function history(n: number, tamperAt = -1) {
  const payloads = Array.from({ length: n }, () => bytes(1 + (rnd() % 400)));
  const entries = payloads.map((p, i) => ({ height: BigInt(100 + i), poster: POSTER, payload: p }));
  const txs = payloads.map((p, i) => {
    const carried = i === tamperAt ? (() => { const c = Uint8Array.from(p); c[rnd() % c.length] ^= 1 + (rnd() % 255); return c; })() : p;
    return { txhash: `TX${i}`, height: String(100 + i), tx: { body: { messages: SHAPES[rnd() % SHAPES.length](carried) } }, events: [{ type: "rdk_data_posted", attributes: [{ key: "rollup_id", value: R }, { key: "sequence", value: String(i + 1) }, { key: "poster", value: POSTER }, { key: "data_hash", value: hex(postedDataHash(p)) }] }] };
  });
  return { payloads, entries, txs };
}

function rest(txs: any[], entries: any[]): RestClient {
  return {
    searchTxs: async (q: string) => (q.startsWith("rdk_data_posted") ? structuredClone(txs) : []),
    getPostedData: async (_r: string, to: any) => ({ inboxAcc: hex(qledgerAccumulate({ chainId: CHAIN, rollupId: R, from: 0n, accFrom: EMPTY_INBOX_ACC, entries: entries.slice(0, Number(to)) } as any)) }),
    getInbox: async () => ({ headSequence: entries.length, headAcc: hex(qledgerAccumulate({ chainId: CHAIN, rollupId: R, from: 0n, accFrom: EMPTY_INBOX_ACC, entries } as any)) }),
  } as unknown as RestClient;
}

describe("differential fuzz: the two inbox readers", () => {
  it("agree on 300 random honest histories in random transaction shapes", async () => {
    for (let c = 0; c < 300; c++) {
      const n = 1 + (rnd() % 24);
      const { payloads, entries, txs } = history(n);
      const to = 1 + (rnd() % n);
      const input = { chainId: CHAIN, rollupId: R, from: 0, to, accFrom: EMPTY_INBOX_ACC };
      const a = await fetchQledgerEntries(robustRest(rest(txs, entries)), input as any);
      const b = await fetchEntriesIndependent(rest(txs, entries), input as any);
      expect(a.map((e: any) => hex(e.payload)), `case ${c}`).toEqual(payloads.slice(0, to).map(hex));
      expect(b.map((e: any) => hex(e.payload)), `case ${c}`).toEqual(a.map((e: any) => hex(e.payload)));
    }
  });

  it("both refuse 200 random histories where one transaction carries other bytes than the chain committed to", async () => {
    for (let c = 0; c < 200; c++) {
      const n = 1 + (rnd() % 24);
      const at = rnd() % n;
      const { entries, txs } = history(n, at);
      const input = { chainId: CHAIN, rollupId: R, from: 0, to: n, accFrom: EMPTY_INBOX_ACC };
      await expect(fetchQledgerEntries(robustRest(rest(txs, entries)), input as any), `case ${c}`).rejects.toThrow();
      await expect(fetchEntriesIndependent(rest(txs, entries), input as any), `case ${c}`).rejects.toThrow();
    }
  });
});
