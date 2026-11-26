// GET /api/stark: SDIQT's own report of which sdiqt-1 batches carry a STARK validity proof
// (https://sdiqt.xyz/api/batches), relayed and cached for 5 minutes. DISPLAY ONLY: Wicketgate never
// uses it for a verdict, an attestation or a payout. Our watchers re-execute every batch themselves.
import { guarded, json } from "../../../lib/server/http";

export const dynamic = "force-dynamic";
let cache: { at: number; body: unknown } | undefined;

export async function GET() {
  return guarded(async () => {
    if (cache && Date.now() - cache.at < 5 * 60_000) return json(cache.body);
    const r = await fetch("https://sdiqt.xyz/api/batches", { cache: "no-store", signal: AbortSignal.timeout(8000) }).catch(() => undefined);
    const d: any = r?.ok ? await r.json().catch(() => null) : null;
    const body = { source: "https://sdiqt.xyz/api/batches", rollupId: "sdiqt-1", available: !!d, batches: Object.fromEntries((d?.batches ?? []).map((b: any) => [String(b.batch_index), { proven: b.proven === true, validity: String(b.validity ?? "") }])) };
    cache = { at: Date.now(), body };
    return json(body);
  });
}
