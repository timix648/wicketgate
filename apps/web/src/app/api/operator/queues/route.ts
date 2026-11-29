// Operator: GET /api/operator/queues?rollupIds=a,b,c -> { relay: { [rollupId]: [{ id, rollupId, tx }] },
// exits: { [rollupId]: [{ id, rollupId, sealed }] } }. One request for many rollups, so a relay that
// serves every rollup polls the app once instead of twice per rollup (the app's firewall throttles
// a server that polls too often).
import { getStore } from "../../../../lib/server/store";
import type { ExitItem, RelayItem } from "../../../../lib/server/queues";
import { fail, guarded, json, operatorAuth, ROLLUP_ID } from "../../../../lib/server/http";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const denied = operatorAuth(req);
  if (denied) return denied;
  return guarded(async () => {
    const ids = (new URL(req.url).searchParams.get("rollupIds") ?? "").split(",").filter(Boolean);
    if (!ids.length || ids.length > 64 || !ids.every((id) => ROLLUP_ID.test(id))) return fail(400, "rollupIds: 1 to 64 rollup ids, comma separated");
    const store = getStore();
    const relay: Record<string, unknown[]> = {}, exits: Record<string, unknown[]> = {};
    for (const id of ids) {
      const r = (await store.pending("relay", id, 100)) as RelayItem[];
      const e = (await store.pending("exit", id, 100)) as ExitItem[];
      if (r.length) relay[id] = r.map(({ id: i, rollupId, tx }) => ({ id: i, rollupId, tx }));
      if (e.length) exits[id] = e.map(({ id: i, rollupId, sealed }) => ({ id: i, rollupId, sealed }));
    }
    // liquidity requests (LiquidityBox fundFor / withdrawFor) ride along when asked for
    const lp = new URL(req.url).searchParams.get("lp") ? ((await store.pending("lp", "lp", 50)) as any[]).map(({ id, action, user, pool, tag, createdAt }) => ({ id, action, user, pool, tag, createdAt })) : [];
    return json({ relay, exits, lp });
  });
}
