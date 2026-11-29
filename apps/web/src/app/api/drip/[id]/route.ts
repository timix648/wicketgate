// GET /api/drip/{id} -> { status, txHash?, error? }: whether the test deposit was made.
import { getStore } from "../../../../lib/server/store";
import { fail, guarded, json } from "../../../../lib/server/http";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  return guarded(async () => {
    const { id } = await params;
    const item = await getStore().get("drip", id);
    return item ? json({ status: item.status, txHash: item.txHash ?? null, error: item.error ?? null }) : fail(404, "No such request");
  });
}
