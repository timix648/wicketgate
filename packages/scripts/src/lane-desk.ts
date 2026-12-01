// Lane desk: opens the instant-exit lanes visitors ask for on the site (/api/lane-request). For each
// request it checks the rollup qualifies, as the lane scout does (an active qledger-v1 rollup with at
// least MIN_BATCHES batches, every one matching our watchers' re-execution, no fraud upheld in the last
// 24 hours, and no lane yet), then opens the lane through the LaneHub with LIQUIDITY_QOR of starting
// liquidity from the lane provider, stakes Wicketgate 1 and 2 in its registry, and reports each step.
// The lane watchers pick the new lane up from deployments/lanes within five minutes.
// Usage: npx tsx src/lane-desk.ts   (needs WICKETGATE_RELAY_URL / WICKETGATE_RELAY_TOKEN)
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { keccak256, toHex, type Address, type Hex } from "viem";
import { account, NET, STATE_DIR } from "@wicketgate/core/env";
import { artifact, pqSign, publicClient } from "@wicketgate/core/evm";
import { planLane, toSignedPlan, type SignedPlan } from "@wicketgate/core/lane-plan";
import { politeFetch } from "@wicketgate/core/polite";
import { discoverRollups } from "@wicketgate/core/preconf-policy";

const run = promisify(execFile);
const ROOT = new URL("../../../", import.meta.url).pathname;
const MIN_BATCHES = 3, LIQUIDITY_QOR = "5";
const HUB = JSON.parse(readFileSync(join(ROOT, "deployments/lanehub.json"), "utf8")).hub as Address;
// LaneHub v2: lanes a visitor opens in their own name from QoreX (the team's lane service co-admins them)
const HUB2_FILE = join(ROOT, "deployments/lanehub-v2.json");
const HUB2 = existsSync(HUB2_FILE) ? (JSON.parse(readFileSync(HUB2_FILE, "utf8")).hub as Address) : undefined;
const LANES_DIR = process.env.WICKETGATE_LANES_DIR ?? join(ROOT, "deployments/lanes");
const CO_ADMIN = "LANE_B";
const rawCode = (name: string) => JSON.parse(readFileSync(join(ROOT, `contracts/out/${name}.sol/${name}.json`), "utf8")).bytecode.object as Hex;
const RELAY = process.env.WICKETGATE_RELAY_URL!, TOKEN = process.env.WICKETGATE_RELAY_TOKEN!;
const H = { "content-type": "application/json", authorization: `Bearer ${TOKEN}` };
const log = (m: string) => console.log(`${new Date().toISOString()} [lane-desk] ${m}`);
const report = (id: string, body: Record<string, unknown>) => fetch(`${RELAY}/lane-request/done`, { method: "POST", headers: H, body: JSON.stringify({ id, ...body }) })
  .then((r) => { if (!r.ok) log(`report for ${id} refused: HTTP ${r.status}`); return r.ok; }, (e) => { log(`report for ${id} failed: ${e?.message ?? e}`); return false; });
// an own-lane plan that could not be handed back is not re-made every round
const planned = new Map<string, number>();

async function recentFraud(rollupId: string): Promise<boolean> {
  const r: any = await (await politeFetch(`${NET.rest}/cosmos/tx/v1beta1/txs?query=${encodeURIComponent(`rdk_fraud_upheld.rollup_id='${rollupId}'`)}&limit=20`)).json();
  return (r.tx_responses ?? []).some((t: any) => Date.now() - Date.parse(t.timestamp) < 24 * 3600_000);
}

/** Why `rollupId` cannot have a lane now, or undefined when it qualifies. */
async function whyNot(rollupId: string, own = false, ownOpener = ""): Promise<string | undefined> {
  if (!(await discoverRollups()).some((r) => r.rollupId === rollupId)) return "it is not an active qledger-v1 rollup";
  const lanes = (await publicClient.readContract({ address: HUB, abi: artifact("LaneHub").abi, functionName: "lanesOf", args: [keccak256(toHex(rollupId))] })) as any[];
  // a lane opened in someone's own name may compete with existing lanes: the lane watchers attest to
  // every lane of a rollup, and exits go to the cheapest that can pay. A visitor's own second lane on
  // the same rollup is still refused (one per opener per rollup keeps the lane list honest)
  if (own && HUB2) {
    const mine = ((await publicClient.readContract({ address: HUB2, abi: artifact("LaneHub").abi, functionName: "lanesOf", args: [keccak256(toHex(rollupId))] })) as any[])
      .filter((l) => String(l.opener).toLowerCase() === ownOpener.toLowerCase());
    if (mine.length) return "you already have a lane for it: add liquidity to that one from the wallet";
  }
  if (lanes.length && !own) return `it already has ${lanes.length} lane${lanes.length === 1 ? "" : "s"}: add liquidity to it from the wallet`;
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

interface OwnJob { id: string; rollupId: string; own: { opener: Address; openerQor: string; feeBps: number }; phase: "plan" | "opened"; openTx?: string; plan?: SignedPlan }

/**
 * A visitor opening a lane in their own name from QoreX. Phase "plan": check the rollup qualifies,
 * plan the lane on LaneHub v2 with the visitor as admin A and our lane service as admin B, sign our
 * half of the three setup actions, and hand the plan back; the visitor's wallet signs its half and
 * sends one transaction. Phase "opened": confirm on chain that exactly the planned lane exists with
 * the visitor as its opener, then write its lane file (the lane watchers pick it up) and stake two watchers.
 */
async function handleOwn(j: OwnJob) {
  if (!HUB2) throw new Error("LaneHub v2 is not deployed here");
  const rollupKey = keccak256(toHex(j.rollupId));
  if (j.phase === "plan") {
    if ((planned.get(j.id) ?? 0) > Date.now()) return;
    log(`request ${j.id}: ${j.own.opener} opens their own lane for ${j.rollupId}`);
    const no = await whyNot(j.rollupId, true, j.own.opener);
    if (no) { await report(j.id, { status: "failed", error: `no lane for ${j.rollupId}: ${no}` }); log(`${j.rollupId}: refused (${no})`); return; }
    const co: any = await account(CO_ADMIN);
    const existing = ((await publicClient.readContract({ address: HUB2, abi: artifact("LaneHub").abi, functionName: "lanesOf", args: [rollupKey] })) as any[]).length;
    const input = { evmChainId: NET.evmChainId, hub: HUB2, rollupId: j.rollupId, opener: j.own.opener, coAdmin: co.evm as Address, existingLanes: existing,
      registryCode: rawCode("WatcherRegistry"), poolCode: rawCode("ExitPool"), feeBps: j.own.feeBps, deadline: BigInt(Math.floor(Date.now() / 1000) + 1800) };
    const p = planLane(input);
    const plan = toSignedPlan(p, input, p.actions.map((a) => pqSign(co, a.message)));
    if (!(await report(j.id, { status: "sign", plan, step: "ready: approve three signatures and one transaction in QoreX" }))) {
      planned.set(j.id, Date.now() + 5 * 60_000);
      log(`${j.rollupId}: the signed plan could not be handed back; trying again in five minutes`);
      return;
    }
    log(`${j.rollupId}: planned lane ${existing + 1} (pool ${p.pool}) for ${j.own.opener}; co-signed`);
    return;
  }
  // phase "opened": the visitor's transaction should have opened exactly the planned lane
  const plan = j.plan!;
  const deadline = Date.now() + 5 * 60_000;
  let lane: any;
  while (!lane && Date.now() < deadline) {
    const lanes = (await publicClient.readContract({ address: HUB2, abi: artifact("LaneHub").abi, functionName: "lanesOf", args: [rollupKey] })) as any[];
    lane = lanes.find((l) => String(l.pool).toLowerCase() === plan.pool.toLowerCase());
    if (!lane) await new Promise((r) => setTimeout(r, 10_000));
  }
  if (!lane) { await report(j.id, { status: "failed", error: "the planned lane did not appear on chain within five minutes; nothing was opened" }); return; }
  if (String(lane.opener).toLowerCase() !== j.own.opener.toLowerCase() || String(lane.adminA).toLowerCase() !== j.own.opener.toLowerCase()) {
    await report(j.id, { status: "failed", error: "the lane on chain was not opened by this wallet" }); return;
  }
  const boundPool = (await publicClient.readContract({ address: plan.registry, abi: artifact("WatcherRegistry").abi, functionName: "pool", args: [] })) as Address;
  if (boundPool.toLowerCase() !== plan.pool.toLowerCase()) { await report(j.id, { status: "failed", error: "the lane was opened but not set up; open it again" }); return; }
  const block = Number((await publicClient.getBlockNumber()));
  const name = `${j.rollupId}--${plan.pool.slice(2, 10).toLowerCase()}`;
  const dep = join(LANES_DIR, `${name}.json`);
  mkdirSync(LANES_DIR, { recursive: true });
  const t = planLane({ ...{ evmChainId: NET.evmChainId, hub: HUB2, rollupId: j.rollupId, opener: plan.opener, coAdmin: plan.coAdmin, existingLanes: plan.existingLanes, registryCode: "0x", poolCode: "0x", feeBps: plan.feeBps, deadline: BigInt(plan.deadline) } }).terms;
  writeFileSync(dep, JSON.stringify({
    network: NET.chainId, evmChainId: NET.evmChainId, version: "3.1-lane-qorex", openedAt: new Date().toISOString(), deployBlock: block - 50,
    hub: HUB2, openTx: j.openTx, provider: { adminA: plan.opener, adminB: plan.coAdmin, openedFromQorex: true }, registry: plan.registry, pool: plan.pool,
    lanes: { [j.rollupId]: { windowSecs: Number(t.lane.windowSecs), graceSecs: Number(t.lane.graceSecs), feeBps: t.lane.feeBps, quorum: t.lane.quorum, lockPerWatcher: t.lane.lockPerWatcher.toString(), enabled: true,
      risk: { ...t.risk, maxExitWei: t.risk.maxExitWei.toString(), maxOutstandingWei: t.risk.maxOutstandingWei.toString(), keeperTipWei: t.risk.keeperTipWei.toString() } } },
  }, null, 2) + "\n");
  const idxFile = join(LANES_DIR, "index.json");
  const idx = existsSync(idxFile) ? JSON.parse(readFileSync(idxFile, "utf8")) : { lanes: [] };
  if (!idx.lanes.some((l: any) => String(l.pool).toLowerCase() === plan.pool.toLowerCase())) idx.lanes.push({ rollupId: j.rollupId, pool: plan.pool, registry: plan.registry, deployBlock: block - 50, hub: HUB2, opener: plan.opener });
  writeFileSync(idxFile, JSON.stringify(idx, null, 2) + "\n");
  // the lane is open and the opener's: tell them now, and stake our two watchers in it alongside
  // (each from its own account, so both at once); its exits wait for those watchers, not the opener
  await report(j.id, { status: "done", pool: plan.pool, step: "your lane is open; two Wicketgate watchers are joining it now (a few minutes). Add liquidity to start earning its fees" });
  log(`${j.rollupId}: own lane ${plan.pool} open for ${j.own.opener}; staking watchers`);
  const cwd = join(ROOT, "packages/scripts");
  const results = await Promise.allSettled(["W1", "W2"].map((w) =>
    run("npx", ["tsx", "src/onboard-watcher.ts", w, "5"], { cwd, timeout: 10 * 60_000, env: { ...process.env, WICKETGATE_DEPLOYMENTS: dep } })));
  results.forEach((r, k) => log(`${j.rollupId}: Wicketgate ${k + 1} ${r.status === "fulfilled" ? "staked in" : `could not stake in (${String((r as any).reason?.message ?? r).slice(0, 120)})`} ${plan.pool}`));
}

for (;;) {
  try {
    const all = (await (await fetch(`${RELAY}/lane-request/pending`, { headers: H })).json()) as any[];
    for (const j of all.filter((x) => x.own)) await handleOwn(j as OwnJob).catch(async (e) => { log(`${j.rollupId}: own lane failed: ${e?.message ?? e}`); await report(j.id, { status: "failed", error: String(e?.shortMessage ?? e?.message ?? e).slice(0, 250) }); });
    const jobs = all.filter((x) => !x.own) as { id: string; rollupId: string }[];
    for (const j of jobs) await handle(j.id, j.rollupId).catch(async (e) => { log(`${j.rollupId}: failed: ${e?.message ?? e}`); await report(j.id, { status: "failed", error: String(e?.shortMessage ?? e?.message ?? e).slice(0, 250) }); });
  } catch (e: any) {
    log(`poll failed: ${e?.message ?? e}`);
  }
  // a visitor opening their own lane waits on each step: answer within seconds
  await new Promise((r) => setTimeout(r, 10_000));
}
