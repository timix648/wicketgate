// Operator: GET /api/operator/alerts?rollupId=<id> -> [{ id, url }]: the webhooks to alert for a rollup.
import { getStore } from "../../../../lib/server/store";
import { fail, guarded, json, operatorAuth, ROLLUP_ID } from "../../../../lib/server/http";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const denied = operatorAuth(req);
  if (denied) return denied;
  return guarded(async () => {
    const rollupId = new URL(req.url).searchParams.get("rollupId") ?? "";
    if (!ROLLUP_ID.test(rollupId)) return fail(400, "rollupId is required");
    const subs = await getStore().pending("alert", rollupId, 500);
    return json(subs.map((s) => ({ id: s.id, url: s.url, ...(s.sealTo ? { sealTo: s.sealTo } : {}) })));
  });
}
