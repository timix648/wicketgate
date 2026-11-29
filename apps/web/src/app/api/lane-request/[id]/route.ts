// GET /api/lane-request/{id} -> { status, target, pool?, error? }
import { getStore } from "../../../../lib/server/store";
import { fail, guarded, json } from "../../../../lib/server/http";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  return guarded(async () => {
    const it = await getStore().get("lane", (await params).id);
    return it ? json({ status: it.status, target: it.target, pool: it.pool ?? null, error: it.error ?? null, step: it.step ?? null }) : fail(404, "No such request");
  });
}
