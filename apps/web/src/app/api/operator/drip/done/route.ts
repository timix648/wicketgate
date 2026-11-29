// Operator: POST /api/operator/drip/done { id, status: "done" | "failed", txHash?, error? }.
import { getStore } from "../../../../../lib/server/store";
import { fail, guarded, json, operatorAuth, readJson } from "../../../../../lib/server/http";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const denied = operatorAuth(req);
  if (denied) return denied;
  return guarded(async () => {
    const parsed = await readJson(req, 2048);
    if ("error" in parsed) return parsed.error;
    const { id, status, txHash, error } = parsed.body as any;
    if (typeof id !== "string" || (status !== "done" && status !== "failed")) return fail(400, "id and a status (done, failed) are required");
    const store = getStore();
    const item = await store.get("drip", id);
    if (!item) return fail(404, "No such request");
    const next = { ...item, status, updatedAt: Date.now(), ...(typeof txHash === "string" ? { txHash } : {}), ...(typeof error === "string" ? { error: error.slice(0, 300) } : {}) };
    await store.put(next, "drip");
    await store.unqueue("drip", item);
    return json({ ok: true });
  });
}
