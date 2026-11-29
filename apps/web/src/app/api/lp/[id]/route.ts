// GET /api/lp/{id} -> { status, txHash?, error? }
import { getStore } from "../../../../lib/server/store";
import { fail, guarded, json } from "../../../../lib/server/http";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  return guarded(async () => {
    const item = await getStore().get("lp", (await params).id);
    return item ? json({ status: item.status, txHash: item.txHash ?? null, error: item.error ?? null }) : fail(404, "No such request");
  });
}
