// GET /api/replay?rollupId=<id>&upto=<batch>: everything a browser needs to re-execute a qledger-v1
// rollup from its first batch through batch <upto>: each batch's inbox range and the roots its
// submitter claimed, and every inbox entry. Read from QoreChain server-side (its REST sends no CORS
// headers) with the same prune-safe reader the watchers use, which checks every range against the
// chain's inbox accumulator before returning it. The browser then re-executes with QoreChain's own
// executeQledger and compares roots. Capped so a request stays small; cached for 10 minutes.
import { EMPTY_INBOX_ACC, RestClient, isRestNotFound, qledgerAccumulate } from "@qorechain/rdk";
import { robustRest, fetchQledgerEntriesPruneSafe } from "@wicketgate/core/robust-rest";
import { NET } from "../../../lib/config";
import { fail, guarded, json, ROLLUP_ID } from "../../../lib/server/http";

export const dynamic = "force-dynamic";
export const maxDuration = 60;
const MAX_ENTRIES = 3000;
const cache = new Map<string, { at: number; body: unknown }>();
const hex = (v: Uint8Array | string) => (typeof v === "string" ? v.replace(/^0x/, "") : Buffer.from(v).toString("hex"));

export async function GET(req: Request) {
  return guarded(async () => {
    const u = new URL(req.url);
    const rollupId = u.searchParams.get("rollupId") ?? "";
    const upto = Number(u.searchParams.get("upto"));
    if (!ROLLUP_ID.test(rollupId) || !Number.isInteger(upto) || upto < 0 || upto > 5000) return fail(400, "rollupId and upto (a batch index) are required");
    const key = `${rollupId}:${upto}`;
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < 10 * 60_000) return json(hit.body);
    const rest = robustRest(new RestClient(NET.rest));
    const batches: any[] = [];
    let acc: Uint8Array | string = EMPTY_INBOX_ACC;
    let total = 0;
    for (let i = 0; i <= upto; i++) {
      let b: any;
      try { b = await rest.getBatch(rollupId, i); } catch (e) {
        if (isRestNotFound(e)) return fail(404, `${rollupId} has no batch ${i} on chain (it may not exist yet, or the chain has pruned its record)`);
        throw e;
      }
      if (b.status === "rejected") { batches.push({ index: i, status: "rejected", entries: [] }); continue; }
      const entries = await fetchQledgerEntriesPruneSafe(rest, { chainId: NET.chainId, rollupId, from: b.inboxStart, to: b.inboxEnd, accFrom: acc });
      acc = qledgerAccumulate({ chainId: NET.chainId, rollupId, from: b.inboxStart, accFrom: acc, entries });
      total += entries.length;
      if (total > MAX_ENTRIES) return fail(413, `${rollupId} has more than ${MAX_ENTRIES} entries up to batch ${upto}; re-execute it with the watcher CLI instead`);
      batches.push({
        index: i, status: b.status, inboxStart: Number(b.inboxStart), inboxEnd: Number(b.inboxEnd),
        claimedStateRoot: hex(b.stateRoot), claimedWithdrawalsRoot: b.withdrawalsRoot ? hex(b.withdrawalsRoot) : "",
        entries: entries.map((e: any) => ({ height: Number(e.height), poster: e.poster, payload: hex(e.payload) })),
      });
    }
    const body = { chainId: NET.chainId, rollupId, upto, entries: total, batches, readAt: new Date().toISOString() };
    cache.set(key, { at: Date.now(), body });
    if (cache.size > 200) cache.delete(cache.keys().next().value!);
    return json(body);
  });
}
