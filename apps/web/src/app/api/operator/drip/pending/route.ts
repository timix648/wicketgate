// Operator: GET /api/operator/drip/pending -> [{ id, accountId }]: test deposits waiting for the runner.
import { getStore } from "../../../../../lib/server/store";
import { guarded, json, operatorAuth } from "../../../../../lib/server/http";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const denied = operatorAuth(req);
  if (denied) return denied;
  return guarded(async () => json((await getStore().pending("drip", "wicketgate-pay", 10)).map((x) => ({ id: x.id, accountId: x.accountId }))));
}
