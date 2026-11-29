// POST /api/drip { accountId } -> { id }: test QOR for a new wallet. QoreX 0.4.5 cannot sign a rollup
// deposit yet (MsgDepositToRollup is not among the messages it can show), so a visitor who connects
// QoreX could never put money into wicketgate-pay. Instead the team's demo account deposits 2 test QOR
// straight into the visitor's rollup account: nothing is held for them, the deposit is theirs on the
// rollup once it is batched. Once per rollup account, rate-limited per visitor and overall.
import { randomUUID } from "node:crypto";
import { getStore, type QueueItem } from "../../../lib/server/store";
import { fail, guarded, json, readJson } from "../../../lib/server/http";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  return guarded(async () => {
    const parsed = await readJson(req, 1024);
    if ("error" in parsed) return parsed.error;
    const accountId = String((parsed.body as any)?.accountId ?? "").replace(/^0x/, "").toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(accountId)) return fail(400, "accountId must be a rollup account id: 64 hex characters");
    const store = getStore();
    const ip = (req.headers.get("x-forwarded-for") ?? "local").split(",")[0].trim();
    if ((await store.hit(`drip-ip:${ip}`, 1800)) > 1) return fail(429, "One test deposit per visitor every 30 minutes");
    if ((await store.hit("drip-all", 3600)) > 10) return fail(429, "The test-funds account has made its 10 deposits for this hour; try again later");
    const id = randomUUID(), now = Date.now();
    const earlier = await store.claim(`drip-acct:${accountId}`, id, 60 * 60 * 24 * 30);
    if (earlier) return fail(409, "This rollup account already received test funds");
    const item: QueueItem = { id, rollupId: "wicketgate-pay", status: "queued", createdAt: now, updatedAt: now, accountId };
    await store.put(item, "drip");
    return json({ id }, 202);
  });
}
