// GET /api/kem/{kem|account}/{address}: the chain's KEM-registry and PQC-account records for the
// exit operator, relayed because the chain's REST endpoint sends no CORS headers. Only the exit
// operator's two records pass. The relay cannot substitute a key: the wallet checks the key
// against the fingerprint pinned in the app and the operator's card signature (core/sealed-exit).
import { EXIT_OPERATOR } from "@wicketgate/core/sealed-exit";
import { NET } from "../../../../lib/config";
import { fail, guarded, json } from "../../../../lib/server/http";

export const dynamic = "force-dynamic";

const CACHE = new Map<string, { at: number; body: unknown }>();

export async function GET(_req: Request, { params }: { params: Promise<{ path: string[] }> }) {
  return guarded(async () => {
    const { path } = await params;
    if (path.length !== 2 || !["kem", "account"].includes(path[0]) || path[1] !== EXIT_OPERATOR.address) return fail(404, "Only the exit operator's KEM and account records are relayed");
    // the exit operator's key changes rarely: answer from the last good copy for 10 minutes, and fall back
    // to it (however old) when the chain's API is rate-limiting or down
    const key = path.join("/");
    const hit = CACHE.get(key);
    if (hit && Date.now() - hit.at < 10 * 60_000) return json(hit.body);
    // the chain's API sometimes fails a request in passing (rate limits, 5xx): retry briefly before giving up
    let res: Response | undefined;
    for (let i = 0; i < 4; i++) {
      res = await fetch(`${NET.rest}/qorechain/pqc/v1/${path[0]}/${path[1]}`, { cache: "no-store" }).catch(() => undefined);
      if (res?.ok) break;
      await new Promise((r) => setTimeout(r, 700 * (i + 1)));
    }
    if (!res?.ok) return hit ? json(hit.body) : fail(502, `The chain answered ${res?.status ?? "nothing"}`);
    const body = await res.json();
    CACHE.set(key, { at: Date.now(), body });
    return json(body);
  });
}
