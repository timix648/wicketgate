// Lane scout: finds rollups on QoreChain that deserve an instant-exit lane and opens one through the
// LaneHub, with no one asking. A rollup qualifies when it is qledger-v1 (our watchers re-execute it),
// has at least MIN_BATCHES batches that all match re-execution, has had no fraud upheld against it in
// the last 24 hours, and has no lane yet. Each new lane starts with LIQUIDITY_QOR from the lane
// provider and W1 and W2 staked in its registry; the liquidity agent then decides how much more it gets.
// Usage: npx tsx src/lane-scout.ts [--dry-run] [--max 3]
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { keccak256, toHex } from "viem";
import { NET, STATE_DIR } from "@wicketgate/core/env";
import { politeFetch } from "@wicketgate/core/polite";
import { artifact, publicClient } from "@wicketgate/core/evm";

const ROOT = new URL("../../../", import.meta.url).pathname;
const DRY = process.argv.includes("--dry-run");
const MAX = Number(process.argv[process.argv.indexOf("--max") + 1] || 3);
const MIN_BATCHES = 3, LIQUIDITY_QOR = "5";
const HUB = JSON.parse(readFileSync(join(ROOT, "deployments/lanehub.json"), "utf8")).hub;
const log = (m: string) => console.log(`${new Date().toISOString()} [scout] ${m}`);

async function recentFraud(rollupId: string): Promise<boolean> {
  const r: any = await (await politeFetch(`${NET.rest}/cosmos/tx/v1beta1/txs?query=${encodeURIComponent(`rdk_fraud_upheld.rollup_id='${rollupId}'`)}&limit=20`)).json();
  return (r.tx_responses ?? []).some((t: any) => Date.now() - Date.parse(t.timestamp) < 24 * 3600_000);
}

async function main() {
  const feedDir = join(STATE_DIR, "feed-w1");
  const opened: string[] = [];
  for (const f of readdirSync(feedDir).filter((x) => x.endsWith(".json") && !/^(index|alerts-sent|demo)\.json$/.test(x))) {
    const d = JSON.parse(readFileSync(join(feedDir, f), "utf8"));
    const id = d.rollupId as string;
    const batches = (d.batches ?? []) as any[];
    const lanes = (await publicClient.readContract({ address: HUB, abi: artifact("LaneHub").abi, functionName: "lanesOf", args: [keccak256(toHex(id))] })) as any[];
    const reasons: string[] = [];
    if (lanes.length) reasons.push(`already has ${lanes.length} lane(s)`);
    if (batches.length < MIN_BATCHES) reasons.push(`only ${batches.length} batches`);
    if (batches.some((b) => b.verdict !== "match")) reasons.push("a batch does not match re-execution");
    if (!reasons.length && (await recentFraud(id))) reasons.push("fraud upheld in the last 24 h");
    if (reasons.length) { log(`${id}: skip (${reasons.join("; ")})`); continue; }
    if (opened.length >= MAX) { log(`${id}: qualifies, but ${MAX} lanes already opened this run`); continue; }
    log(`${id}: qualifies (${batches.length} batches, all match, no recent fraud, no lane)${DRY ? " [dry run]" : ": opening a lane"}`);
    if (DRY) { opened.push(id); continue; }
    execFileSync("npx", ["tsx", "src/lane-open.ts", id, LIQUIDITY_QOR], { stdio: "inherit" });
    const dep = join(ROOT, "deployments/lanes", `${id}.json`);
    for (const w of ["W1", "W2"]) execFileSync("npx", ["tsx", "src/onboard-watcher.ts", w, "5"], { stdio: "inherit", env: { ...process.env, WICKETGATE_DEPLOYMENTS: dep } });
    opened.push(id);
  }
  log(`${DRY ? "would open" : "opened"} ${opened.length} lane(s): ${opened.join(", ") || "none"}`);
  if (opened.length && !DRY) log("restart the lane watchers (wicketgate-lane-w1/-w2) so they attest to the new lanes");
}
main().catch((e) => { console.error(e?.message ?? e); process.exitCode = 1; });
