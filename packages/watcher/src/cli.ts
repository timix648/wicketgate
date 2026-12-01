// wicketgate-watcher [--lanes deployments/lanes] [--rollup id[,id]|all] [--mode observe|attest|challenge] [--as W1] [--feed dir] [--interval s] [--reader rdk|independent] [--once]
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import type { Address } from "viem";
import { account, DEPLOYMENTS_FILE, type Role } from "@wicketgate/core/env";
import { Watcher, warmUpFraudPath, type Mode } from "./watcher.js";
import { NET } from "@wicketgate/core/env";
import { keepSequenceFresh, warmSigning, warmTransport } from "@wicketgate/core/chain";
import { submittedBatchesFromTx, type SubmittedBatch } from "@wicketgate/core/batch-msg";
import { inboxEntriesFromWs, type WsInboxEntry } from "@wicketgate/core/ws-entries";

/** Subscribe to the chain's batch_submitted events over its RPC websocket, reconnecting with backoff. */
function subscribeBatches(onBatch: (rollupId: string, index: number, sub?: SubmittedBatch) => void, onPosted: (rollupId: string, seq: number) => void, onEntries: (items: WsInboxEntry[]) => void) {
  const url = (process.env.QORE_RPC_WS ?? `${NET.rpc.replace(/^http/, "ws")}/websocket`);
  let backoff = 2000;
  const connect = () => {
    const ws = new WebSocket(url);
    ws.onopen = () => {
      backoff = 2000;
      ws.send(JSON.stringify({ jsonrpc: "2.0", method: "subscribe", id: 1, params: { query: "tm.event='Tx' AND batch_submitted.rollup_id EXISTS" } }));
      ws.send(JSON.stringify({ jsonrpc: "2.0", method: "subscribe", id: 2, params: { query: "tm.event='Tx' AND rdk_data_posted.rollup_id EXISTS" } }));
      ws.send(JSON.stringify({ jsonrpc: "2.0", method: "subscribe", id: 3, params: { query: "tm.event='Tx' AND rdk_rollup_deposit.rollup_id EXISTS" } }));
      console.log(`${new Date().toISOString()} fast path: subscribed to batch_submitted on ${url}`);
    };
    ws.onmessage = (m) => {
      try {
        const result = JSON.parse(String(m.data)).result;
        onEntries(inboxEntriesFromWs(result)); // before the batch: a post and its batch can share a transaction
        const ev = result?.events ?? {};
        // the submitting transaction itself rides along: decode its batches so the watcher need not fetch them
        const txr = result?.data?.value?.TxResult;
        const subs = txr && Number(txr.result?.code ?? 0) === 0 && typeof txr.tx === "string" ? submittedBatchesFromTx(txr.tx) : [];
        const ids: string[] = ev["batch_submitted.rollup_id"] ?? [];
        const idx: string[] = ev["batch_submitted.batch_index"] ?? [];
        ids.forEach((id, k) => {
          const n = Number(idx[k] ?? NaN);
          onBatch(id, n, subs.find((x) => x.rollupId === id && x.batchIndex === n));
        });
        const posted: string[] = ev["rdk_data_posted.rollup_id"] ?? [];
        const seqs: string[] = ev["rdk_data_posted.sequence"] ?? [];
        posted.forEach((id, k) => { const n = Number(seqs[k]); if (Number.isInteger(n)) onPosted(id, n); });
        const dep: string[] = ev["rdk_rollup_deposit.rollup_id"] ?? [];
        const dseq: string[] = ev["rdk_rollup_deposit.sequence"] ?? [];
        dep.forEach((id, k) => { const n = Number(dseq[k]); if (Number.isInteger(n)) onPosted(id, n); });
      } catch {}
    };
    // reconnect exactly once per socket, however it ends. (Calling close() from onerror while the
    // socket is still connecting fires onerror again and recursed until the stack overflowed.)
    let done = false;
    const retry = () => {
      if (done) return;
      done = true;
      ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null;
      try { ws.close(); } catch {}
      setTimeout(connect, backoff);
      backoff = Math.min(backoff * 2, 60_000);
    };
    ws.onclose = retry;
    ws.onerror = retry;
  };
  connect();
}

function arg(name: string, fallback?: string) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
}

async function main() {
  const mode = (arg("mode", "observe") as Mode);
  // --lanes <dir>: attest each rollup to its own LaneHub lane (deployments/lanes/<rollup>.json)
  const lanesDir = arg("lanes");
  // every lane for a rollup (several may compete: v1 hub lanes, lanes opened from QoreX on the v2 hub)
  const pools: Record<string, Address[]> = {};
  const addLane = (id: string, pool: Address) => {
    const list = (pools[id] ??= []);
    if (list.some((p) => p.toLowerCase() === pool.toLowerCase())) return false;
    list.push(pool);
    return true;
  };
  if (lanesDir) for (const f of readdirSync(lanesDir).filter((x) => x.endsWith(".json") && x !== "index.json").sort()) {
    const d = JSON.parse(readFileSync(resolve(lanesDir, f), "utf8"));
    for (const id of Object.keys(d.lanes ?? {})) addLane(id, d.pool);
  }
  const rollups = (arg("rollup", lanesDir ? Object.keys(pools).join(",") : "rdk-v328-e2e-mwd5v89d") as string).split(",").map((s) => s.trim()).filter(Boolean);
  const feedDir = resolve(arg("feed", "./feed") as string);
  const interval = Number(arg("interval", "20")) * 1000;
  let me;
  let pool: Address | undefined = arg("pool") as Address | undefined;
  try {
    pool ??= JSON.parse(readFileSync(DEPLOYMENTS_FILE, "utf8")).pool;
  } catch {}
  if (mode !== "observe") me = await account(arg("as", "W1") as string);
  // a challenge race is decided in seconds: have the RPC connection open before any batch lands
  if (mode === "challenge") {
    await warmTransport().catch(() => undefined);
    await warmSigning(me!).then(() => console.log(`${new Date().toISOString()} signing warmed: account number, sequence and sign-bytes version cached`)).catch((e) => console.log(`signing warm-up skipped: ${e?.message ?? e}`));
    keepSequenceFresh(me!);
    try { console.log(`${new Date().toISOString()} fraud path warmed up in ${warmUpFraudPath()} ms`); } catch (e: any) { console.log(`fraud path warm-up skipped: ${e?.message ?? e}`); }
  }
  const reader = (arg("reader", "rdk") as "rdk" | "independent");
  if (reader !== "rdk" && reader !== "independent") throw new Error("--reader must be rdk or independent");
  const w = new Watcher({ rollups, mode, me, pool: lanesDir ? undefined : pool, ...(lanesDir ? { pools } : {}), feedDir, reader });
  // lanes opened later (a visitor's request, the lane scout) are picked up without a restart: the
  // watcher reads its rollup list and pool map live, so new entries are added to both in place
  if (lanesDir && !arg("rollup")) setInterval(() => {
    try {
      for (const f of readdirSync(lanesDir).filter((x) => x.endsWith(".json") && x !== "index.json")) {
        const d = JSON.parse(readFileSync(resolve(lanesDir, f), "utf8"));
        for (const id of Object.keys(d.lanes ?? {})) {
          const known = !!pools[id];
          if (!addLane(id, d.pool)) continue;
          if (!known) rollups.push(id);
          console.log(`${new Date().toISOString()} new lane for ${id} (${d.pool}${pools[id].length > 1 ? `, lane ${pools[id].length} for this rollup` : ""}): attesting to it from now on`);
        }
      }
    } catch (e: any) {
      console.log(`lane rescan failed: ${e?.message ?? e}`);
    }
  }, 5 * 60_000);
  console.log(`wicketgate watcher: mode=${mode} reader=${reader} rollups=${rollups.join(",")} feed=${feedDir}${me ? ` as ${me.evm}` : ""}`);
  // fast path: the chain's websocket announces each submitted batch, so it is checked in seconds
  // instead of at its turn in the round; polling stays as the fallback if the socket drops
  if (!process.argv.includes("--once") && !process.argv.includes("--no-fast-path")) {
    const watch = new Set(rollups);
    subscribeBatches((rollupId, index, sub) => {
      if (!(watch.has("all") || watch.has(rollupId))) return;
      if (Number.isInteger(index)) void w.hotCheck(rollupId, index, sub); // re-executes just this batch, beside any round
      else w.nudge(rollupId);
    }, (rollupId, seq) => {
      if (watch.has("all") || watch.has(rollupId)) w.prefetch(rollupId, seq); // read the inbox ahead of the batch
    }, (items) => w.ingest(items.filter((x) => watch.has("all") || watch.has(x.rollupId))));
  }
  for (;;) {
    // a watcher must outlive any network error: log it and try again next round
    await w.round().catch((e) => console.error(`${new Date().toISOString()} round failed: ${e?.shortMessage ?? e?.message ?? e}`));
    if (process.argv.includes("--once")) break;
    const until = Date.now() + interval;
    while (Date.now() < until) {
      await w.sleep(until - Date.now());
      await w.fastRound().catch(() => undefined);
    }
  }
}
main().catch((e) => {
  console.error(e?.message ?? e);
  process.exitCode = 1;
});
