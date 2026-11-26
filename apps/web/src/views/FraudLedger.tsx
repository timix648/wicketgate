"use client";

import { useQuery } from "@tanstack/react-query";
import { NET } from "../lib/config";

function Figure({ href, label, value, unit }: { href: string; label: string; value: string; unit?: string }) {
  return (
    <a className="card stat" href={href} style={{ color: "inherit" }}>
      <div className="label">{label}</div>
      <div className="value">{value}{unit && <small> {unit}</small>}</div>
    </a>
  );
}

/** Every fraud QoreChain has upheld, on every rollup, and who caught it: read live from the chain's rdk_fraud_upheld events. */
export function FraudLedger() {
  const q = useQuery({ queryKey: ["frauds"], queryFn: async () => { const r = await fetch("/api/frauds"); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); }, staleTime: 5 * 60_000 });
  const d = q.data;
  return (
    <div className="section">
      <div className="section-head">
        <h2 id="every-fraud">Every fraud on QoreChain testnet, and who caught it</h2>
        <p>The chain&apos;s own <code>rdk_fraud_upheld</code> events, on every rollup, read live</p>
      </div>
      {q.isLoading && <div className="card">Reading the chain…</div>}
      {q.error && <div className="card error-box">Could not read the chain: {String(q.error)}</div>}
      {d && (
        <>
          <div className="grid stats">
            <Figure href="#every-fraud" label="Fraud proofs QoreChain has upheld" value={String(d.total)} unit={`on ${d.rollupsScanned} rollups`} />
            <Figure href="#every-fraud" label="Sent by Wicketgate's watchers" value={String(d.byWicketgate)} unit={`of ${d.total}`} />
            <Figure href="#every-fraud" label="On other teams' rollups" value={String(d.onOtherTeamsRollups.byWicketgate)} unit={`of ${d.onOtherTeamsRollups.total}, on ${d.onOtherTeamsRollups.rollups.length} rollups`} />
            <Figure href="#every-fraud" label="Paid to our watchers by the chain" value={(Number(d.rewardsToWicketgateUqor) / 1e6).toLocaleString()} unit="QOR" />
          </div>
          <div className="table-wrap" style={{ marginTop: 12 }}>
            <table>
              <thead><tr><th>When (UTC)</th><th>Rollup / batch</th><th>Caught by</th><th>Liar slashed</th><th>Transaction</th></tr></thead>
              <tbody>
                {d.rows.map((x: any) => (
                  <tr key={x.tx}>
                    <td>{x.time.replace("T", " ").slice(0, 16)}</td>
                    <td><span className="mono">{x.rollupId}</span> <span className="muted">#{x.batch}</span></td>
                    <td>{x.ours ? <strong>Wicketgate {x.ours}</strong> : <span className="mono muted">{x.challenger.slice(0, 12)}…</span>}</td>
                    <td>{(Number(x.slashedUqor) / 1e6).toLocaleString()} QOR</td>
                    <td><a href={`${NET.explorer}/tx/${x.tx}`} target="_blank" rel="noreferrer" className="mono">{x.tx.slice(0, 10)}…</a></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="small muted">Checked {d.checkedAt.replace("T", " ").slice(0, 16)} UTC across every rollup on the chain. Wicketgate&apos;s watchers find every qledger-v1 rollup by themselves; nobody asks them to watch.</p>
        </>
      )}
    </div>
  );
}

