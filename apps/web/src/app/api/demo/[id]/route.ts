// GET /api/demo/{id} -> { status, steps }: the live exit's progress, step by step.
import { getStore } from "../../../../lib/server/store";
import { fail, guarded, json } from "../../../../lib/server/http";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  return guarded(async () => {
    const { id } = await params;
    const item = await getStore().get("demo", id);
    return item ? json({ status: item.status, steps: item.steps ?? {}, error: item.error ?? null, createdAt: item.createdAt }) : fail(404, "No such demo");
  });
}
