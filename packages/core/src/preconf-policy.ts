// Which rollups a pre-confirmer may vouch for. Watching a rollup costs nothing, but vouching for a
// withdrawal puts the signer's bond on the line until a batch carries it and the batch finalises.
// So a pre-confirmer finds every qledger-v1 rollup by itself, as the watchers do, and vouches only
// where that batch will come:
//   - rollups where one of our accounts is a bonded submitter: our operator batches them itself;
//   - any other rollup only while it is visibly live: a batch in the last MAX_IDLE_S seconds and at
//     least MIN_BATCHES_24H in the last day, read from the team watchers' re-execution feed;
//   - and in every case a challenge window short enough to finalise well before the deadline.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { NET, STATE_DIR } from "./env.js";
import { politeFetch } from "./polite.js";

export const MAX_IDLE_S = 30 * 60;
export const MIN_BATCHES_24H = 6;
/** The challenge window may use at most this much of the pool's 4-hour deadline. */
export const MAX_WINDOW_S = 2 * 3600;

export interface Readiness {
  rollupId: string;
  ready: boolean;
  reason: string;
  /** One of our accounts holds a submitter bond here, so we batch it ourselves. */
  ours: boolean;
  lastBatchAgoS?: number;
  batches24h?: number;
  challengeWindowSec?: number;
}

const getJson = async (path: string) => JSON.parse(await (await politeFetch(`${NET.rest}${path}`)).text());

/** Every active qledger-v1 rollup on the chain, as the watchers find them. */
export async function discoverRollups(): Promise<{ rollupId: string; challengeWindowSec: number }[]> {
  const d = await getJson("/qorechain/rdk/v1/rollups?pagination.limit=500");
  return (d.rollups ?? [])
    .filter((r: any) => r.status === "active" && r.execution_vm === "qledger-v1")
    .map((r: any) => ({ rollupId: r.rollup_id, challengeWindowSec: Number(r.challenge_window_sec ?? 3600) }));
}

/** Rollups where any of `submitters` holds a submitter bond. */
export async function ourSubmitterRollups(rollupIds: string[], submitters: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (const id of rollupIds) {
    for (const s of submitters) {
      const b = await getJson(`/qorechain/rdk/v1/submitter_bond/${encodeURIComponent(id)}/${encodeURIComponent(s)}`).catch(() => undefined);
      const amt = BigInt(b?.bond?.amount ?? b?.submitter_bond?.amount ?? b?.amount ?? 0);
      if (amt > 0n) { out.add(id); break; }
    }
  }
  return out;
}

/** The re-execution feed the team watchers write for `rollupId` (local first, then the public one). */
async function feedOf(rollupId: string): Promise<any | undefined> {
  const dir = process.env.WICKETGATE_FEED_DIR ?? join(STATE_DIR, "feed-w5");
  const p = join(dir, `${rollupId}.json`);
  if (existsSync(p)) return JSON.parse(readFileSync(p, "utf8"));
  const r = await politeFetch(`https://raw.githubusercontent.com/timix648/wicketgate-feed/main/${rollupId}.json`).catch(() => undefined);
  return r?.ok ? JSON.parse(await r.text()) : undefined;
}

export async function readiness(rollupId: string, challengeWindowSec: number, ours: boolean): Promise<Readiness> {
  const base = { rollupId, ours, challengeWindowSec };
  if (challengeWindowSec > MAX_WINDOW_S) return { ...base, ready: false, reason: `challenge window ${challengeWindowSec} s is longer than ${MAX_WINDOW_S} s` };
  if (ours) return { ...base, ready: true, reason: "we batch this rollup ourselves" };
  const feed = await feedOf(rollupId).catch(() => undefined);
  const batches: any[] = feed?.batches ?? [];
  if (!batches.length) return { ...base, ready: false, reason: "no batches seen yet" };
  const now = Date.now() / 1000;
  const last = Math.max(...batches.map((b) => Number(b.submittedTime ?? 0)));
  const day = batches.filter((b) => Number(b.submittedTime ?? 0) > now - 86_400).length;
  const r = { ...base, lastBatchAgoS: Math.round(now - last), batches24h: day };
  if (now - last > MAX_IDLE_S) return { ...r, ready: false, reason: `last batch ${Math.round((now - last) / 60)} min ago: not live enough to vouch for` };
  if (day < MIN_BATCHES_24H) return { ...r, ready: false, reason: `only ${day} batches in the last day` };
  return { ...r, ready: true, reason: "live: batching regularly" };
}
