// GET /api/lanes: every LaneHub lane, read from the chain on the server and cached, so the /lanes page
// does not scan each lane's history from the browser (about 70 s on a cold load). The scan itself keeps
// its progress (lib/lanes.ts), so a refresh reads only the blocks since the last one.
//
// Nobody waits for a refresh once there is a copy: an old copy is served at once and the refresh runs
// after the response, and the CDN keeps serving its last copy for a day while it asks for a new one.
// Only the very first request on a fresh instance waits for the scan.
import { NextResponse, after } from "next/server";
import { fetchLanes, lanesToJson } from "../../../lib/lanes";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const FRESH_MS = 60_000;

let cache: { at: number; body: unknown } | undefined;
let inflight: Promise<void> | undefined;

function refresh() {
  // bounded, so one stuck read cannot leave every later request waiting on it
  inflight ??= Promise.race([
    fetchLanes(),
    new Promise<never>((_, no) => setTimeout(() => no(new Error("reading the lanes took too long; try again")), 100_000)),
  ])
    .then((rows) => {
      cache = { at: Date.now(), body: { checkedAt: new Date().toISOString(), lanes: lanesToJson(rows) } };
    })
    .finally(() => {
      inflight = undefined;
    });
  return inflight;
}

export async function GET() {
  try {
    if (!cache) await refresh();
    else if (Date.now() - cache.at > FRESH_MS) after(() => refresh().catch(() => {})); // keep serving the old copy if the chain is slow
    return NextResponse.json(cache!.body, {
      headers: { "cache-control": "public, s-maxage=60, stale-while-revalidate=86400" },
    });
  } catch (e: any) {
    return NextResponse.json({ error: String(e?.shortMessage ?? e?.message ?? e) }, { status: 502, headers: { "cache-control": "no-store" } });
  }
}
