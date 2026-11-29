"use client";

// Ask for an instant-exit lane on a rollup that has none: the team's lane desk checks it qualifies,
// opens it through the LaneHub with starting liquidity and stakes two watchers in it. Anyone can then
// add liquidity from the wallet (Earn fees).
import Link from "next/link";
import { useEffect, useState } from "react";
import { useAllRollups } from "../lib/queries";

export function RequestLane({ served }: { served: Set<string> }) {
  const all = useAllRollups();
  const candidates: string[] = all.rollups.map((r) => r.rollupId).filter((id: string) => !served.has(id)).sort();
  const [pick, setPick] = useState("");
  const [state, setState] = useState<{ id?: string; status?: string; step?: string | null; error?: string | null; pool?: string | null }>({});

  useEffect(() => {
    if (!state.id || state.status === "done" || state.status === "failed") return;
    const t = setInterval(async () => {
      const r = await fetch(`/api/lane-request/${state.id}`);
      if (r.ok) { const j = await r.json(); setState((s) => ({ ...s, ...j })); }
    }, 5000);
    return () => clearInterval(t);
  }, [state.id, state.status]);

  const ask = async () => {
    setState({ status: "asking" });
    const r = await fetch("/api/lane-request", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ rollupId: pick }) });
    const j = await r.json().catch(() => ({}));
    setState(r.ok ? { id: j.id, status: "queued" } : { status: "failed", error: j.error ?? `HTTP ${r.status}` });
  };

  return (
    <div className="card">
      <h2 className="h3-size">Open a lane for a rollup</h2>
      <p className="small muted" style={{ marginTop: 0 }}>
        Pick a rollup with no lane. If it qualifies (every batch matching our re-execution, no fraud in the last day), a lane opens in a few minutes with
        starting liquidity and two staked watchers; then anyone can back it from the <Link href="/wallet" className="text-link">wallet</Link>.
      </p>
      <div className="row">
        <select className="input" aria-label="Rollup" value={pick} onChange={(e) => setPick(e.target.value)} style={{ flex: "1 1 240px" }}>
          <option value="">{candidates.length ? "Choose a rollup" : "Every rollup we watch already has a lane"}</option>
          {candidates.map((id) => <option key={id} value={id}>{id}</option>)}
        </select>
        <button className="btn" disabled={!pick || state.status === "asking" || state.status === "queued" || state.status === "working"} onClick={ask}>Request a lane</button>
      </div>
      {state.status && state.status !== "asking" && (
        <p className="small" style={{ marginBottom: 0, color: state.status === "failed" ? "var(--bad)" : undefined }}>
          {state.status === "queued" && "Queued: the lane desk checks the rollup within a minute."}
          {state.status === "working" && <>Working: {state.step}</>}
          {state.status === "done" && <>Lane open{state.pool ? <> at <span className="mono">{state.pool.slice(0, 10)}…</span></> : null}. {state.step}</>}
          {state.status === "failed" && state.error}
        </p>
      )}
    </div>
  );
}
