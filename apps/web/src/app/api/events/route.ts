// GET /api/events?set=main|lanes|preconf (preconf: PreconfPool's events): every ExitPool and WatcherRegistry event since deployment (main pools,
// or the LaneHub lanes' pools), read on the server and kept current, so a first visit does not make the
// browser scan the whole history (dozens of eth_getLogs calls; 14 s or more cold). The browser then reads
// only the blocks after this snapshot. An old copy is served at once and refreshed after the response.
import { NextResponse, after } from "next/server";
import { eventsFromJson, eventsToJson, fetchEvents, type EventLog, type EventSet } from "../../../lib/events";
// the last recorded history, shipped with the site (scripts/snapshot-events.ts): a fresh server answers from it
// at once and reads only the blocks after it, so no visitor waits on a full scan
import seedMain from "../../../data/events-main.json";
import seedLanes from "../../../data/events-lanes.json";
import seedPreconf from "../../../data/events-preconf.json";
import { MAIN_POOLS, POOLS } from "../../../lib/config";
import { PRECONF_POOLS } from "../../../lib/preconf";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const FRESH_MS = 30_000;
const seed = (j: unknown) => eventsFromJson(JSON.stringify(j));
const state: Record<EventSet, { log?: EventLog; at: number; inflight?: Promise<void> }> = {
  main: { log: seed(seedMain), at: 0 },
  lanes: { log: seed(seedLanes), at: 0 },
  preconf: { log: seed(seedPreconf), at: 0 },
};
const poolsOf = (set: EventSet) => (set === "preconf" ? PRECONF_POOLS : set === "lanes" ? POOLS.filter((p) => p.kind === "lane") : MAIN_POOLS);

function refresh(set: EventSet) {
  const s = state[set];
  // bounded, so one stuck read cannot leave every later request waiting on it
  s.inflight ??= Promise.race([
    fetchEvents(s.log, poolsOf(set)),
    new Promise<never>((_, no) => setTimeout(() => no(new Error("reading the chain took too long; try again")), 100_000)),
  ])
    .then((log) => { s.log = log; s.at = Date.now(); })
    .finally(() => { s.inflight = undefined; });
  return s.inflight;
}

export async function GET(req: Request) {
  const asked = new URL(req.url).searchParams.get("set");
  const set: EventSet = asked === "lanes" || asked === "preconf" ? asked : "main";
  try {
    const s = state[set];
    if (!s.log) await refresh(set);
    else if (Date.now() - s.at > FRESH_MS) after(() => refresh(set).catch(() => {}));
    return new NextResponse(eventsToJson(s.log!), {
      headers: { "content-type": "application/json", "cache-control": "public, s-maxage=30, stale-while-revalidate=3600" },
    });
  } catch (e: any) {
    return NextResponse.json({ error: String(e?.shortMessage ?? e?.message ?? e) }, { status: 502, headers: { "cache-control": "no-store" } });
  }
}
