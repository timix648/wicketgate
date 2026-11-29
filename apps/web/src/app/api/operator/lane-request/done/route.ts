// Operator: POST /api/operator/lane-request/done { id, status: "working" | "done" | "failed", step?, pool?, error? }
import { getStore } from "../../../../../lib/server/store";
import { fail, guarded, json, operatorAuth, readJson } from "../../../../../lib/server/http";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const denied = operatorAuth(req);
  if (denied) return denied;
  return guarded(async () => {
    const parsed = await readJson(req, 2048);
    if ("error" in parsed) return parsed.error;
    const { id, status, step, pool, error } = parsed.body as any;
    if (typeof id !== "string" || !["working", "done", "failed"].includes(status)) return fail(400, "id and status are required");
    const store = getStore();
    const it = await store.get("lane", id);
    if (!it) return fail(404, "No such request");
    await store.put({ ...it, status, updatedAt: Date.now(), ...(typeof step === "string" ? { step: step.slice(0, 200) } : {}), ...(typeof pool === "string" && /^0x[0-9a-fA-F]{40}$/.test(pool) ? { pool } : {}), ...(typeof error === "string" ? { error: error.slice(0, 300) } : {}) }, "lane");
    if (status !== "working") await store.unqueue("lane", it);
    return json({ ok: true });
  });
}
