// Rollup alerts: subscribe a webhook to be told when Wicketgate's watchers find a wrong batch on a
// rollup. Each alert is signed with the watcher's ML-DSA-87 key, verifiable against the key the chain
// holds for it (see packages/core/src/alerts.ts and `npx tsx src/verify-alert.ts`).
//   POST   /api/alerts { rollupId, url, sealTo? } -> { id, secret }   (url must be https; sealTo: a qor1 address
//          with an ML-KEM key in the chain's KEM registry, to receive alerts sealed so only it can read them)
//   DELETE /api/alerts { id, secret }     -> { ok: true }
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { getStore, type QueueItem } from "../../../lib/server/store";
import { fail, guarded, json, readJson, ROLLUP_ID } from "../../../lib/server/http";
import { NET } from "../../../lib/config";

export const dynamic = "force-dynamic";
const PER_HOUR = 10;
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

export async function POST(req: Request) {
  return guarded(async () => {
    const parsed = await readJson(req, 2048);
    if ("error" in parsed) return parsed.error;
    const { rollupId, url, sealTo } = parsed.body as { rollupId?: unknown; url?: unknown; sealTo?: unknown };
    if (typeof rollupId !== "string" || !ROLLUP_ID.test(rollupId)) return fail(400, "rollupId is missing or malformed");
    let u: URL;
    try { u = new URL(String(url)); } catch { return fail(400, "url must be a full https URL"); }
    if (u.protocol !== "https:" || u.username || u.password || /^(localhost|127\.|10\.|192\.168\.|169\.254\.)/.test(u.hostname)) return fail(400, "url must be a public https URL");
    if (sealTo !== undefined && (typeof sealTo !== "string" || !/^qor1[02-9ac-hj-np-z]{38,58}$/.test(sealTo))) return fail(400, "sealTo must be a qor1 address");
    if (typeof sealTo === "string") {
      const kem = await fetch(`${NET.rest}/qorechain/pqc/v1/kem/${sealTo}`).then((r) => r.json()).catch(() => null);
      if (!kem?.found) return fail(400, `${sealTo} has no ML-KEM key in the chain's KEM registry; register one (MsgRegisterKEMKey) to receive sealed alerts`);
    }
    const exists = await fetch(`${NET.rest}/qorechain/rdk/v1/rollup/${rollupId}`).then((r) => r.ok).catch(() => false);
    if (!exists) return fail(404, `No rollup ${rollupId} on ${NET.chainId}`);
    const store = getStore();
    const ip = (req.headers.get("x-forwarded-for") ?? "local").split(",")[0].trim();
    if ((await store.hit(`alert-sub:${ip}`, 3600)) > PER_HOUR) return fail(429, `At most ${PER_HOUR} subscriptions an hour`);
    // one active subscription per URL and rollup (an unsubscribed URL may subscribe again)
    if ((await store.pending("alert", rollupId, 500)).some((x) => x.url === u.toString())) return fail(409, "That URL is already subscribed to this rollup");
    const id = randomUUID(), secret = randomBytes(24).toString("base64url"), now = Date.now();
    const item: QueueItem = { id, rollupId, status: "queued", createdAt: now, updatedAt: now, url: u.toString(), secretHash: sha(secret), ...(typeof sealTo === "string" ? { sealTo } : {}) };
    await store.put(item, "alert");
    return json({ id, secret, rollupId, url: u.toString(), ...(typeof sealTo === "string" ? { sealTo } : {}), note: typeof sealTo === "string" ? "Keep the secret to unsubscribe. Alerts are POSTed as JSON { sealed, watcher }: a QoreSeal envelope only the key of sealTo opens, holding { alert, signature } signed with the watcher's ML-DSA-87 key." : "Keep the secret to unsubscribe. Alerts are POSTed as JSON { alert, signature }, signed with the watcher's ML-DSA-87 key." }, 201);
  });
}

export async function DELETE(req: Request) {
  return guarded(async () => {
    const parsed = await readJson(req, 1024);
    if ("error" in parsed) return parsed.error;
    const { id, secret } = parsed.body as { id?: unknown; secret?: unknown };
    if (typeof id !== "string" || typeof secret !== "string") return fail(400, "id and secret are required");
    const store = getStore();
    const item = await store.get("alert", id);
    if (!item || item.status !== "queued" || item.secretHash !== sha(secret)) return fail(404, "No such subscription");
    await store.put({ ...item, status: "cancelled", updatedAt: Date.now() }, "alert");
    await store.unqueue("alert", item);
    return json({ ok: true });
  });
}
