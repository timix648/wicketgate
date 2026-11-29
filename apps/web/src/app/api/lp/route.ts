// POST /api/lp { action: "fund" | "withdraw", user, pool, tag } -> { id }: after QoreX has sent the
// plain transfer to the user's LiquidityBox slot, ask the relay to move it (fundFor / withdrawFor).
// Anyone could make those calls; the relay just saves the user the trouble. `tag` is the commitment
// for a deposit, or the user's withdraw key for a withdrawal (it reaches only this queue and then
// the chain, where it is used once). Money only ever moves to `user`.
import { randomUUID } from "node:crypto";
import { getStore, type QueueItem } from "../../../lib/server/store";
import { fail, guarded, json, readJson } from "../../../lib/server/http";

export const dynamic = "force-dynamic";
const ADDR = /^0x[0-9a-fA-F]{40}$/, TAG = /^0x[0-9a-fA-F]{64}$/;

export async function POST(req: Request) {
  return guarded(async () => {
    const parsed = await readJson(req, 1024);
    if ("error" in parsed) return parsed.error;
    const { action, user, pool, tag } = parsed.body as any;
    if ((action !== "fund" && action !== "withdraw") || !ADDR.test(user) || !ADDR.test(pool) || !TAG.test(tag)) return fail(400, "action (fund or withdraw), user, pool and tag are required");
    const store = getStore();
    const ip = (req.headers.get("x-forwarded-for") ?? "local").split(",")[0].trim();
    if ((await store.hit(`lp-ip:${ip}`, 600)) > 10) return fail(429, "Too many requests from this visitor; wait a few minutes");
    const id = randomUUID(), now = Date.now();
    const item: QueueItem = { id, rollupId: "lp", status: "queued", createdAt: now, updatedAt: now, action, user, pool, tag };
    await store.put(item, "lp");
    return json({ id }, 202);
  });
}
