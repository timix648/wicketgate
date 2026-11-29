// POST /api/lane-request { rollupId } -> { id }: ask for an instant-exit lane on a rollup that has
// none. The team's lane desk checks the rollup qualifies (live qledger-v1, every batch matching
// re-execution, no fraud upheld in 24 h, no lane yet), opens the lane through the LaneHub with
// starting liquidity, and stakes two watchers in it. Anyone can then add liquidity from the wallet.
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
    const store = getStore();
    const ip = (req.headers.get("x-forwarded-for") ?? "local").split(",")[0].trim();
    if ((await store.hit(`lanereq-ip:${ip}`, 3600)) > 3) return fail(429, "Three lane requests an hour per visitor");
    if ((await store.hit("lanereq-all", 3600)) > 10) return fail(429, "The lane desk has had ten requests this hour; try again later");
    const id = randomUUID(), now = Date.now();
    const earlier = await store.claim(`lanereq:${rollupId}`, id, 3600);
    if (earlier) return json({ id: earlier, duplicate: true }, 200);
    const item: QueueItem = { id, rollupId: "lane", status: "queued", createdAt: now, updatedAt: now, target: rollupId };
    await store.put(item, "lane");
    return json({ id }, 202);
  });
}
