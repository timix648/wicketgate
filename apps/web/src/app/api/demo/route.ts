// POST /api/demo -> { id }: start a live instant exit for a visitor, with no wallet. A runner on the
// team server takes it from a demo account: a real 0.5 QOR withdrawal on wicketgate-pay, routed to
// the cheapest pool, re-executed and attested by the staked watchers, and paid before finality. The
// money returns to the demo account. Rate-limited per visitor and overall.
import { randomUUID } from "node:crypto";
import { getStore, type QueueItem } from "../../../lib/server/store";
import { fail, guarded, json } from "../../../lib/server/http";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  return guarded(async () => {
    const store = getStore();
    const ip = (req.headers.get("x-forwarded-for") ?? "local").split(",")[0].trim();
    if ((await store.hit(`demo-ip:${ip}`, 600)) > 1) return fail(429, "One live exit per visitor every 10 minutes; the last one is still worth watching");
    if ((await store.hit("demo-all", 3600)) > 30) return fail(429, "The demo account has run its 30 live exits for this hour; try again later, or read every past exit on /exits");
    if ((await store.pending("demo", "wicketgate-pay", 10)).length >= 3) return fail(429, "Three live exits are already queued; try again in a few minutes");
    const id = randomUUID(), now = Date.now();
    const item: QueueItem = { id, rollupId: "wicketgate-pay", status: "queued", createdAt: now, updatedAt: now, steps: {} };
    await store.put(item, "demo");
    return json({ id }, 202);
  });
}
