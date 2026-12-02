// GET /api/frauds: every fraud proof QoreChain has upheld, on every rollup (the chain's own
// rdk_fraud_upheld events), with the challenger named when it is one of Wicketgate's watchers.
// Read server-side (the chain's REST sends no CORS headers), politely, and cached for 10 minutes.
import { NET } from "../../../lib/config";
import { after, NextResponse } from "next/server";
import { guarded } from "../../../lib/server/http";

// Building the list from the chain takes about 16 s on a fresh server instance, so the edge keeps a
// copy for every visitor: fresh for 5 minutes, then served while it refreshes in the background.
const json = (body: unknown) =>
  NextResponse.json(body, { headers: { "cache-control": "public, s-maxage=300, stale-while-revalidate=86400" } });

export const dynamic = "force-dynamic";
export const maxDuration = 120; // one extra read per fraud row for the bad batch's own time

/** Wicketgate's watchers by their qor1 address. */
const OURS: Record<string, string> = {
  qor1ua2dl0nuf3qxr5yfhr3x9ah5cdh9vw7qczvdj5: "Wicketgate 1",
  qor1v5npuskzymj2xsjk7hc5ft3w5c7mtwhyzv8fwp: "Wicketgate 2",
  qor1axgklr83mx8y0aluc5vgqrpw7uktwq7cu5nnhp: "Wicketgate 5",
  qor1ratyegj6gxuvdaqjzh7f7x2ufs5f5rgmpu79vw: "Wicketgate 6", // the team watcher on a second server (run by da-b0s)
};
// Rollups the Wicketgate team runs: wicketgate-pay, and quill-ledger-1, a test rollup we created from
// fresh accounts to time a fraud race. Neither counts as "another team's rollup".
const OUR_ROLLUPS = new Set(["wicketgate-pay", "quill-ledger-1"]);
let cache: { at: number; body: unknown } | undefined;

async function get(url: string) {
  for (let i = 0; i < 4; i++) {
    const r = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(20_000) }).catch(() => undefined);
    if (r?.ok) return r.json();
    await new Promise((res) => setTimeout(res, 1500 * (i + 1)));
  }
  throw new Error(`the chain did not answer ${url}`);
}

let inflight: Promise<unknown> | undefined;

// Serve the last copy at once and refresh it after the response (only a fresh server's first request waits).
export async function GET() {
  return guarded(async () => {
    if (cache) {
      if (Date.now() - cache.at > 10 * 60_000) after(() => { inflight ??= build().catch(() => {}).finally(() => { inflight = undefined; }); return inflight; });
      return json(cache.body);
    }
    inflight ??= build().finally(() => { inflight = undefined; });
    await inflight;
    return json(cache!.body);
  });
}

async function build() {
  {
    const rollups = ((await get(`${NET.rest}/qorechain/rdk/v1/rollups`)) as any).rollups as any[];
    const rows: any[] = [];
    for (const ro of rollups) {
      const q = encodeURIComponent(`rdk_fraud_upheld.rollup_id='${ro.rollup_id}'`);
      const r: any = await get(`${NET.rest}/cosmos/tx/v1beta1/txs?query=${q}&limit=100`);
      for (const t of r.tx_responses ?? []) for (const e of t.events ?? []) {
        if (e.type !== "rdk_fraud_upheld") continue;
        const a = Object.fromEntries(e.attributes.map((x: any) => [x.key, x.value]));
        rows.push({ time: t.timestamp, height: Number(t.height), rollupId: a.rollup_id, batch: Number(a.batch_index), challenger: a.challenger, ours: OURS[a.challenger] ?? null, submitter: a.submitter, creator: ro.creator, slashedUqor: String(a.slashed ?? "").replace(/uqor$/, ""), rewardUqor: String(a.challenger_reward ?? "").replace(/uqor$/, ""), tx: t.txhash });
      }
      await new Promise((res) => setTimeout(res, 250));
    }
    // When each bad batch landed: the latest submission at that index before the rejection (the chain
    // reuses a rejected batch's index for the next submission), so the page can show time to rejection.
    for (const x of rows) {
      try {
        const q = encodeURIComponent(`batch_submitted.rollup_id='${x.rollupId}' AND batch_submitted.batch_index=${x.batch}`);
        const r: any = await get(`${NET.rest}/cosmos/tx/v1beta1/txs?query=${q}&pagination.limit=100`);
        const before = (r.tx_responses ?? []).filter((t: any) => Number(t.height) <= x.height).sort((p: any, q2: any) => Number(q2.height) - Number(p.height))[0];
        if (before) {
          x.badBatchHeight = Number(before.height);
          x.badBatchTime = before.timestamp;
          x.secondsToReject = Math.round((Date.parse(x.time) - Date.parse(before.timestamp)) / 1000);
        }
      } catch {}
      await new Promise((res) => setTimeout(res, 200));
    }
    rows.sort((x, y) => (x.time < y.time ? 1 : -1));
    const others = rows.filter((x) => !OUR_ROLLUPS.has(x.rollupId));
    const body = {
      checkedAt: new Date().toISOString(),
      rollupsScanned: rollups.length,
      total: rows.length,
      byWicketgate: rows.filter((x) => x.ours).length,
      onOtherTeamsRollups: {
        total: others.length, byWicketgate: others.filter((x) => x.ours).length, rollups: [...new Set(others.filter((x) => x.ours).map((x) => x.rollupId))],
        // what other teams' forgers paid our watchers; rewards on rollups we run are our own money coming back
        rewardsToWicketgateUqor: others.filter((x) => x.ours).reduce((s, x) => s + BigInt(x.rewardUqor || 0), 0n).toString(),
      },
      rewardsToWicketgateUqor: rows.filter((x) => x.ours).reduce((s, x) => s + BigInt(x.rewardUqor || 0), 0n).toString(),
      rows,
    };
    cache = { at: Date.now(), body };
  }
}
