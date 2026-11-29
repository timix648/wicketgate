// Lane desk: opens the instant-exit lanes visitors ask for on the site (/api/lane-request). For each
// request it checks the rollup qualifies, as the lane scout does (an active qledger-v1 rollup with at
// least MIN_BATCHES batches, every one matching our watchers' re-execution, no fraud upheld in the last
// 24 hours, and no lane yet), then opens the lane through the LaneHub with LIQUIDITY_QOR of starting
// liquidity from the lane provider, stakes Wicketgate 1 and 2 in its registry, and reports each step.
// The lane watchers pick the new lane up from deployments/lanes within five minutes.
// Usage: npx tsx src/lane-desk.ts   (needs WICKETGATE_RELAY_URL / WICKETGATE_RELAY_TOKEN)
import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { keccak256, toHex, type Address } from "viem";
import { NET, STATE_DIR } from "@wicketgate/core/env";
import { artifact, publicClient } from "@wicketgate/core/evm";
import { politeFetch } from "@wicketgate/core/polite";
import { discoverRollups } from "@wicketgate/core/preconf-policy";

const run = promisify(execFile);
const ROOT = new URL("../../../", import.meta.url).pathname;
const MIN_BATCHES = 3, LIQUIDITY_QOR = "5";
const HUB = JSON.parse(readFileSync(join(ROOT, "deployments/lanehub.json"), "utf8")).hub as Address;
const RELAY = process.env.WICKETGATE_RELAY_URL!, TOKEN = process.env.WICKETGATE_RELAY_TOKEN!;
const H = { "content-type": "application/json", authorization: `Bearer ${TOKEN}` };
const log = (m: string) => console.log(`${new Date().toISOString()} [lane-desk] ${m}`);
const report = (id: string, body: Record<string, unknown>) => fetch(`${RELAY}/lane-request/done`, { method: "POST", headers: H, body: JSON.stringify({ id, ...body }) }).catch(() => undefined);

async function recentFraud(rollupId: string): Promise<boolean> {
  const r: any = await (await politeFetch(`${NET.rest}/cosmos/tx/v1beta1/txs?query=${encodeURIComponent(`rdk_fraud_upheld.rollup_id='${rollupId}'`)}&limit=20`)).json();
  return (r.tx_responses ?? []).some((t: any) => Date.now() - Date.parse(t.timestamp) < 24 * 3600_000);
}

/** Why `rollupId` cannot have a lane now, or undefined when it qualifies. */
async function whyNot(rollupId: string): Promise<string | undefined> {
  if (!(await discoverRollups()).some((r) => r.rollupId === rollupId)) return "it is not an active qledger-v1 rollup";
  const lanes = (await publicClient.readContract({ address: HUB, abi: artifact("LaneHub").abi, functionName: "lanesOf", args: [keccak256(toHex(rollupId))] })) as any[];
  if (lanes.length) return `it already has ${lanes.length} lane${lanes.length === 1 ? "" : "s"}: add liquidity to it from the wallet`;
  const f = join(STATE_DIR, "feed-w1", `${rollupId}.json`);
  const batches: any[] = existsSync(f) ? JSON.parse(readFileSync(f, "utf8")).batches ?? [] : [];
  if (batches.length < MIN_BATCHES) return `our watchers have seen only ${batches.length} of its batches (${MIN_BATCHES} needed)`;
  if (batches.some((b) => b.verdict !== "match")) return "one of its batches did not match re-execution";
  if (await recentFraud(rollupId)) return "a fraud proof was upheld on it in the last 24 hours";
  return undefined;
}

async function handle(id: string, rollupId: string) {
  log(`request ${id}: a lane for ${rollupId}`);
  const no = await whyNot(rollupId);
  if (no) { await report(id, { status: "failed", error: `no lane for ${rollupId}: ${no}` }); log(`${rollupId}: refused (${no})`); return; }
  await report(id, { status: "working", step: "opening the lane through the LaneHub (registry, pool, settings signed with ML-DSA-87, starting liquidity)" });
  const cwd = join(ROOT, "packages/scripts");
  await run("npx", ["tsx", "src/lane-open.ts", rollupId, LIQUIDITY_QOR], { cwd, timeout: 15 * 60_000 });
  const dep = join(ROOT, "deployments/lanes", `${rollupId}.json`);
  const pool = JSON.parse(readFileSync(dep, "utf8")).pool as string;
  for (const w of ["W1", "W2"]) {
    await report(id, { status: "working", pool, step: `staking Wicketgate ${w.slice(1)} in the lane's watcher registry` });
    await run("npx", ["tsx", "src/onboard-watcher.ts", w, "5"], { cwd, timeout: 10 * 60_000, env: { ...process.env, WICKETGATE_DEPLOYMENTS: dep } });
  }
  await report(id, { status: "done", pool, step: "open, with 5 QOR and two staked watchers; the lane watchers start confirming its batches within five minutes" });
  log(`${rollupId}: lane ${pool} open`);
}

for (;;) {
  try {
    const jobs = (await (await fetch(`${RELAY}/lane-request/pending`, { headers: H })).json()) as { id: string; rollupId: string }[];
    for (const j of jobs) await handle(j.id, j.rollupId).catch(async (e) => { log(`${j.rollupId}: failed: ${e?.message ?? e}`); await report(j.id, { status: "failed", error: String(e?.shortMessage ?? e?.message ?? e).slice(0, 250) }); });
  } catch (e: any) {
    log(`poll failed: ${e?.message ?? e}`);
  }
  await new Promise((r) => setTimeout(r, 60_000));
}
