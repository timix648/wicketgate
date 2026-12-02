// Writes the last recorded event history (main pools, lanes, pre-confirmation pool) into src/data, so a
// fresh server answers /api/events at once from it and only reads the blocks after it. Run before a release:
//   npx tsx scripts/snapshot-events.ts
import { writeFileSync } from "node:fs";
import { eventsToJson, fetchEvents, type EventSet } from "../src/lib/events";
import { MAIN_POOLS, POOLS } from "../src/lib/config";
import { PRECONF_POOLS } from "../src/lib/preconf";

const sets: Record<EventSet, typeof POOLS> = { main: MAIN_POOLS, lanes: POOLS.filter((p) => p.kind === "lane"), preconf: PRECONF_POOLS };
for (const [set, pools] of Object.entries(sets) as [EventSet, typeof POOLS][]) {
  const t0 = Date.now();
  const log = await fetchEvents(undefined, pools);
  writeFileSync(new URL(`../src/data/events-${set}.json`, import.meta.url), eventsToJson(log));
  console.log(`${set}: ${log.events.length} events to block ${log.toBlock} in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
}
