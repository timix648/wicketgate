// GET /api/lanes: every LaneHub lane, read from the chain on the server and cached, so the /lanes page
// does not scan each lane's history from the browser (about 70 s on a cold load). The scan itself keeps
// its progress (lib/lanes.ts), so a refresh reads only the blocks since the last one.
import { NextResponse } from "next/server";
import { fetchLanes, lanesToJson } from "../../../lib/lanes";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

let cache: { at: number; body: unknown } | undefined;
let inflight: Promise<unknown> | undefined;

export async function GET() {
  try {
    if (!cache || Date.now() - cache.at > 60_000) {
      inflight ??= fetchLanes().then((rows) => { cache = { at: Date.now(), body: { checkedAt: new Date().toISOString(), lanes: lanesToJson(rows) } }; }).finally(() => { inflight = undefined; });
      await inflight;
    }
    // the CDN may serve this for a minute, and a stale copy for ten while it refreshes
    return NextResponse.json(cache!.body, { headers: { "cache-control": "public, s-maxage=60, stale-while-revalidate=600" } });
  } catch (e: any) {
    return NextResponse.json({ error: String(e?.shortMessage ?? e?.message ?? e) }, { status: 502, headers: { "cache-control": "no-store" } });
  }
}
