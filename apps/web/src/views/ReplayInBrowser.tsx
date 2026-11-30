"use client";

import { Paged } from "../components/Paged";
import { More } from "../components/ui";
import { useState } from "react";
import { QledgerLedger, executeQledger } from "@qorechain/rdk";

type Row = { index: number; status: string; entries: number; stateOk?: boolean; wdOk?: boolean; ms?: number };
const toBytes = (h: string) => Uint8Array.from((h.match(/../g) ?? []).map((x) => parseInt(x, 16)));
const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const root32 = (h: string) => (/^0*$/.test(h) ? "" : h.toLowerCase());

/**
 * Re-execute a rollup from its first batch through this one, in the browser, with QoreChain's own
 * executeQledger: exactly what a Wicketgate watcher does. "Flip one byte" changes one byte of one
 * entry in this batch first, to show the check failing.
 */
export function ReplayInBrowser({ rollupId, index }: { rollupId: string; index: number }) {
  const [rows, setRows] = useState<Row[]>();
  const [busy, setBusy] = useState(false);
  const [flip, setFlip] = useState(false);
  const [err, setErr] = useState<string>();
  const run = async () => {
    setBusy(true); setErr(undefined); setRows(undefined);
    try {
      const r = await fetch(`/api/replay?rollupId=${encodeURIComponent(rollupId)}&upto=${index}`);
      const d = await r.json();
      if (!r.ok) throw new Error(d.error ?? `HTTP ${r.status}`);
      const ledger = new QledgerLedger();
      const out: Row[] = [];
      for (const b of d.batches) {
        if (b.status === "rejected") { out.push({ index: b.index, status: "rejected on chain (skipped, as the chain did)", entries: 0 }); continue; }
        const entries = b.entries.map((e: any) => ({ height: e.height, poster: e.poster, payload: toBytes(e.payload) }));
        if (flip && b.index === index) {
          const target = entries.find((e: any) => e.payload.length > 40) ?? entries[0];
          if (target) target.payload[Math.floor(target.payload.length / 2)] ^= 0x01;
        }
        const t0 = performance.now();
        const res = executeQledger({ chainId: d.chainId, rollupId }, ledger, entries);
        out.push({
          index: b.index, status: b.status, entries: entries.length, ms: Math.round(performance.now() - t0),
          stateOk: toHex(res.stateRoot) === b.claimedStateRoot.toLowerCase(),
          wdOk: root32(toHex(res.withdrawalsRoot)) === root32(b.claimedWithdrawalsRoot),
        });
      }
      setRows(out);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const last = rows?.find((x) => x.index === index);
  return (
    <div className="card section">
      <div className="row" style={{ gap: 10, flexWrap: "wrap" }}>
        <h2 className="h3-size" style={{ margin: 0 }}>Re-execute it in your browser</h2>
        <span className="spacer" />
        <label className="small"><input type="checkbox" checked={flip} onChange={(e) => setFlip(e.target.checked)} /> flip one byte in this batch first</label>
        <button className="btn" disabled={busy} onClick={run}>{busy ? "Re-executing…" : `Replay batches 0 to ${index}`}</button>
      </div>
      <p className="small muted" style={{ margin: "8px 0 0" }}>Your browser re-runs the rollup itself and compares every root with the chain.</p>
      <More>
        <p>Your browser rebuilds the rollup from its first batch with QoreChain&apos;s own <code>executeQledger</code>, exactly as our watchers do, and compares
        every state and withdrawals root with what the submitter claimed on chain. The entries come through this site because QoreChain&apos;s REST does not
        allow browsers; they are checked against the chain&apos;s inbox accumulator before they reach you. To check without this site:{" "}
        <code>npx tsx packages/watcher/src/cli.ts --mode observe --rollup {rollupId} --once</code>.</p>
      </More>
      {err && <div className="banner warn" style={{ marginTop: 10 }}><div className="small">{err}</div></div>}
      {last && (
        <div className={`banner ${last.stateOk && last.wdOk ? "ok" : "bad"}`} style={{ marginTop: 10 }}>
          <div className="small">
            {last.stateOk && last.wdOk
              ? <>Batch {index} re-executed in your browser: <strong>both roots match</strong> what was submitted on chain.</>
              : <>Batch {index} <strong>does not match</strong> its re-execution ({!last.stateOk && !last.wdOk ? "the state and withdrawals roots differ" : !last.stateOk ? "the state root differs" : "the withdrawals root differs"}){flip ? ": you flipped one byte, and the check caught it." : ": this is what a watcher challenges."}</>}
          </div>
        </div>
      )}
      {rows && (
        <Paged items={rows} label="batches" initial={20}>{(page) => (
          <div className="table-wrap" style={{ marginTop: 10, maxHeight: 260, overflow: "auto" }}>
          <table>
            <thead><tr><th>Batch</th><th>Entries</th><th>State root</th><th>Withdrawals root</th><th>Time</th></tr></thead>
            <tbody>
              {page.map((x) => (
                <tr key={x.index}>
                  <td>{x.index}</td><td>{x.entries}</td>
                  <td>{x.stateOk === undefined ? x.status : x.stateOk ? "match" : <strong>differs</strong>}</td>
                  <td>{x.wdOk === undefined ? "" : x.wdOk ? "match" : <strong>differs</strong>}</td>
                  <td>{x.ms !== undefined ? `${x.ms} ms` : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        )}</Paged>
      )}
    </div>
  );
}
