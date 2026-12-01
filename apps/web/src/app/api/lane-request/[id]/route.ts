// GET /api/lane-request/{id} -> { status, target, pool?, error?, step?, plan? }
// POST /api/lane-request/{id} { txHash } -> the visitor's QoreX transaction for an own lane was sent:
// the lane desk confirms on chain that exactly the planned lane opened, then stakes two watchers in it.
import { getStore } from "../../../../lib/server/store";
import { fail, guarded, json, readJson } from "../../../../lib/server/http";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  return guarded(async () => {
    const it = await getStore().get("lane", (await params).id);
    if (!it) return fail(404, "No such request");
    return json({ status: it.status, target: it.target, pool: it.pool ?? null, error: it.error ?? null, step: it.step ?? null, ...(it.status === "sign" ? { plan: it.plan ?? null } : {}) });
  });
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return guarded(async () => {
    const parsed = await readJson(req, 512);
    if ("error" in parsed) return parsed.error;
    const txHash = String((parsed.body as any)?.txHash ?? "");
    if (!/^[0-9A-Fa-f]{64}$/.test(txHash)) return fail(400, "txHash is required");
    const store = getStore();
    const it = await store.get("lane", (await params).id);
    if (!it) return fail(404, "No such request");
    if (!it.own || it.status !== "sign") return fail(409, "This request is not waiting for your transaction");
    await store.put({ ...it, status: "queued", phase: "opened", openTx: txHash.toUpperCase(), updatedAt: Date.now(), step: "your transaction is in: confirming the lane on chain" }, "lane");
    return json({ ok: true }, 202);
  });
}
