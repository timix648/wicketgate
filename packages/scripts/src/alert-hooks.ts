// Rollup alerts service. Reads the W1 watcher's feed; for every batch whose roots do not match its
// re-execution, and every submission the chain rejected (a proven fraud), it POSTs an alert signed
// with W1's ML-DSA-87 key to each webhook subscribed to that rollup (POST /api/alerts on the app).
// History present at the first run is marked as seen, so subscribers are not flooded with old cases.
// Usage: npx tsx src/alert-hooks.ts [--as W1] [--interval 60]
//        npx tsx src/alert-hooks.ts --replay <rollup>:<batch> --to <url> [--seal-to <qor1…>]   (send one past case, for testing)
import { existsSync, readdirSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { account, NET, STATE_DIR } from "@wicketgate/core/env";
import { sealAlert, signAlert, type RollupAlert } from "@wicketgate/core/alerts";

const args = process.argv.slice(2);
const arg = (k: string, d?: string) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
const AS = arg("as", "W1")!;
const FEED = join(STATE_DIR, "feed-w1");
const STATE = join(STATE_DIR, "alerts");
const SENT = join(STATE, "sent.json");
const RELAY = process.env.WICKETGATE_RELAY_URL, TOKEN = process.env.WICKETGATE_RELAY_TOKEN;
const log = (m: string) => console.log(`${new Date().toISOString()} [alerts] ${m}`);

function cases(watcher: string): { key: string; alert: RollupAlert }[] {
  const out: { key: string; alert: RollupAlert }[] = [];
  for (const f of readdirSync(FEED).filter((x) => x.endsWith(".json") && !/^(index|alerts-sent|demo)\.json$/.test(x))) {
    const d = JSON.parse(readFileSync(join(FEED, f), "utf8"));
    for (const b of d.batches ?? []) {
      const base = { version: 1 as const, chainId: NET.chainId, rollupId: d.rollupId, batchIndex: b.index, watcher };
      if (b.verdict === "mismatch" || b.verdict === "rejected-on-chain") {
        out.push({ key: `${d.rollupId}:${b.index}:${b.verdict}:${b.submission?.tx ?? ""}`, alert: { ...base, verdict: b.verdict, detail: b.reason ?? b.verdict, claimed: { stateRoot: b.stateRoot ?? "", withdrawalsRoot: b.withdrawalsRoot ?? "" }, submitter: b.submission?.signer, challengeTx: b.challengeTx ?? undefined, detectedAt: new Date((d.updatedAt ? Date.parse(d.updatedAt) : Date.now())).toISOString() } });
      }
      for (const r of b.replacedSubmissions ?? []) {
        out.push({ key: `${d.rollupId}:${b.index}:rejected:${r.tx}`, alert: { ...base, verdict: "rejected-on-chain", detail: `a submission of batch ${b.index} was rejected on chain and rolled back (fraud proven); the current batch at this index is a later submission`, claimed: { stateRoot: r.stateRoot ?? "", withdrawalsRoot: r.withdrawalsRoot ?? "" }, submitter: r.signer, challengeTx: r.challengeTx ?? undefined, detectedAt: new Date(r.time ? r.time * 1000 : Date.now()).toISOString() } });
      }
    }
  }
  return out;
}

async function post(url: string, alert: RollupAlert, signature: string, sealTo?: string) {
  // sealed: only the subscriber's ML-KEM key opens it; the verdict header is left out so nothing leaks
  const body = sealTo ? JSON.stringify({ sealed: await sealAlert(alert, signature, sealTo, NET.rest), watcher: alert.watcher }) : JSON.stringify({ alert, signature });
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json", ...(sealTo ? { "x-wicketgate-alert": "sealed" } : { "x-wicketgate-alert": alert.verdict }) }, body });
      if (r.ok) return true;
    } catch {}
    await new Promise((res) => setTimeout(res, 2000 * (i + 1)));
  }
  return false;
}

async function main() {
  const me = await account(AS);
  mkdirSync(STATE, { recursive: true });
  const replay = arg("replay"), to = arg("to");
  if (replay && to) {
    const [rollup, idx] = replay.split(":");
    const c = cases(me.cosmos).find((x) => x.alert.rollupId === rollup && x.alert.batchIndex === Number(idx));
    if (!c) throw new Error(`no alert case for ${replay} in the feed`);
    const sig = signAlert(c.alert, me.pqc.secretKey);
    log(`replay ${c.key} -> ${to}${arg("seal-to") ? ` (sealed to ${arg("seal-to")})` : ""}: ${(await post(to, c.alert, sig, arg("seal-to"))) ? "delivered" : "FAILED"}`);
    return;
  }
  if (!RELAY || !TOKEN) throw new Error("WICKETGATE_RELAY_URL and WICKETGATE_RELAY_TOKEN are required (the app's operator API)");
  const sent: Record<string, string[]> = existsSync(SENT) ? JSON.parse(readFileSync(SENT, "utf8")) : {};
  if (!existsSync(SENT)) { for (const c of cases(me.cosmos)) sent[c.key] = ["(history)"]; writeFileSync(SENT, JSON.stringify(sent, null, 2)); log(`first run: ${Object.keys(sent).length} past cases marked as seen`); }
  for (;;) {
    try {
      for (const c of cases(me.cosmos)) {
        const subs = (await (await fetch(`${RELAY}/alerts?rollupId=${encodeURIComponent(c.alert.rollupId)}`, { headers: { authorization: `Bearer ${TOKEN}` } })).json()) as { id: string; url: string; sealTo?: string }[];
        const done = new Set(sent[c.key] ?? []);
        if (done.has("(history)")) continue;
        const todo = subs.filter((s) => !done.has(s.id));
        if (!todo.length) continue;
        const sig = signAlert(c.alert, me.pqc.secretKey);
        for (const s of todo) {
          const ok = await post(s.url, c.alert, sig, s.sealTo);
          log(`${c.key} -> ${s.url}: ${ok ? "delivered" : "failed, will retry"}`);
          if (ok) sent[c.key] = [...(sent[c.key] ?? []), s.id];
        }
        writeFileSync(SENT, JSON.stringify(sent, null, 2));
      }
    } catch (e: any) {
      log(`round failed: ${e?.message ?? e}`);
    }
    await new Promise((r) => setTimeout(r, Number(arg("interval", "60")) * 1000));
  }
}
main().catch((e) => { console.error(e?.message ?? e); process.exitCode = 1; });
