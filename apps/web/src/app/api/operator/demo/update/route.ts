// Operator: POST /api/operator/demo/update { id, status, steps?, error? }: the runner reports progress.
import { getStore } from "../../../../../lib/server/store";
import { fail, guarded, json, operatorAuth, readJson } from "../../../../../lib/server/http";

export const dynamic = "force-dynamic";
const STATUSES = new Set(["running", "paid", "failed"]);

export async function POST(req: Request) {
  const denied = operatorAuth(req);
  if (denied) return denied;
  return guarded(async () => {
    const parsed = await readJson(req, 8192);
    if ("error" in parsed) return parsed.error;
    const { id, status, steps, error } = parsed.body as any;
    if (typeof id !== "string" || !STATUSES.has(status)) return fail(400, "id and a status (running, paid, failed) are required");
    const store = getStore();
    const item = await store.get("demo", id);
    if (!item) return fail(404, "No such demo");
    const next = { ...item, status, updatedAt: Date.now(), steps: { ...(item.steps as object), ...(steps ?? {}) }, ...(typeof error === "string" ? { error: error.slice(0, 300) } : {}) };
    await store.put(next, "demo");
    await store.unqueue("demo", item);
    return json({ ok: true });
  });
}
