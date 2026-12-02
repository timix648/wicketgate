// POST /api/lane-request { rollupId, own: { opener, openerQor, feeBps } } -> { id }: open an instant-exit
// lane in your own name from QoreX. The team's lane desk checks the rollup qualifies (live qledger-v1,
// every batch matching re-execution, no fraud upheld in 24 h), plans the lane on LaneHub v2 with you
// as admin A, co-signs it as admin B, and stakes two watchers once your transaction has opened it.
import { randomUUID } from "node:crypto";
import { getStore, type QueueItem } from "../../../lib/server/store";
import { fail, guarded, json, readJson, ROLLUP_ID } from "../../../lib/server/http";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  return guarded(async () => {
    const parsed = await readJson(req, 512);
    if ("error" in parsed) return parsed.error;
    const rollupId = String((parsed.body as any)?.rollupId ?? "");
    if (!ROLLUP_ID.test(rollupId)) return fail(400, "rollupId is required");
    // { own: { opener, openerQor, feeBps } }: open the lane in the visitor's own name from QoreX
    const o = (parsed.body as any)?.own;
    const own = o === undefined ? undefined : {
      opener: String(o?.opener ?? ""), openerQor: String(o?.openerQor ?? ""), feeBps: Number(o?.feeBps ?? 30),
    };
    // lanes are opened in the visitor's own name from QoreX; the team no longer opens them on request
    if (!own) return fail(400, "Open the lane in your own name from QoreX on /lanes: own { opener, openerQor, feeBps } is required");
    if (own && (!/^0x[0-9a-fA-F]{40}$/.test(own.opener) || !/^qor1[02-9ac-hj-np-z]{38,58}$/.test(own.openerQor) || !Number.isInteger(own.feeBps) || own.feeBps < 5 || own.feeBps > 300)) {
      return fail(400, "own needs your EVM address, your qor1 address and a fee between 5 and 300 basis points");
    }
    const store = getStore();
    const ip = (req.headers.get("x-forwarded-for") ?? "local").split(",")[0].trim();
    if ((await store.hit(`lanereq-ip:${ip}`, 3600)) > 3) return fail(429, "Three lane requests an hour per visitor");
    if ((await store.hit("lanereq-all", 3600)) > 10) return fail(429, "The lane desk has had ten requests this hour; try again later");
    const id = randomUUID(), now = Date.now();
    const earlier = await store.claim(own ? `lanereq:${rollupId}:${own.opener.toLowerCase()}` : `lanereq:${rollupId}`, id, own ? 600 : 3600);
    if (earlier) return json({ id: earlier, duplicate: true }, 200);
    const item: QueueItem = { id, rollupId: "lane", status: "queued", createdAt: now, updatedAt: now, target: rollupId, ...(own ? { own, phase: "plan" } : {}) };
    await store.put(item, "lane");
    return json({ id }, 202);
  });
}
