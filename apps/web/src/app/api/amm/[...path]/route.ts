// GET /api/amm/pools and /api/amm/quote/exact_in?...: QoreChain's native AMM, relayed because the
// chain's REST sends no CORS headers. Only these two read-only paths pass.
import { NET } from "../../../../lib/config";
import { fail, guarded, json } from "../../../../lib/server/http";

export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ path: string[] }> }) {
  return guarded(async () => {
    const { path } = await params;
    const p = path.join("/");
    if (p !== "pools" && p !== "quote/exact_in") return fail(404, "Only the AMM pool list and exact-in quotes are relayed");
    const qs = new URL(req.url).search;
    const r = await fetch(`${NET.rest}/qorechain/amm/v1/${p}${p === "pools" ? "" : qs}`, { cache: "no-store" });
    const body = await r.json().catch(() => ({}));
    return json(body, r.ok ? 200 : r.status);
  });
}
