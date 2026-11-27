"use client";

import { More } from "../components/ui";
import { useState } from "react";
import { REPO_URL } from "../lib/config";

export function Alerts() {
  const [rollupId, setRollupId] = useState("");
  const [url, setUrl] = useState("");
  const [out, setOut] = useState<{ ok: boolean; text: string }>();
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    setOut(undefined);
    try {
      const r = await fetch("/api/alerts", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ rollupId: rollupId.trim(), url: url.trim() }) });
      const b = await r.json();
      setOut(r.ok ? { ok: true, text: `Subscribed. Keep this to unsubscribe: id ${b.id}, secret ${b.secret}` } : { ok: false, text: b.error ?? `HTTP ${r.status}` });
    } catch (e) {
      setOut({ ok: false, text: String(e) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div className="page-head">
        <div className="eyebrow">Network</div>
        <h1>Rollup alerts</h1>
        <p>Get a signed alert the moment a batch on your rollup does not check out.</p>
        <More>
          <p>Wicketgate&apos;s watchers re-execute every batch of every qledger-v1 rollup on QoreChain, whether or not it uses our exits. Subscribe a
          webhook and you are told the moment they find a batch on your rollup whose roots do not match its re-execution, or a submission the chain
          rejected as fraud. Each alert is <strong>signed with the watcher&apos;s ML-DSA-87 key</strong>; you verify it against the key the chain itself holds
          for that watcher, so you never have to trust our servers.</p>
        </More>
      </div>
      <div className="card">
        <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
          <input className="input" placeholder="rollup id, e.g. my-rollup-1" value={rollupId} onChange={(e) => setRollupId(e.target.value)} aria-label="Rollup id" style={{ flex: "1 1 200px" }} />
          <input className="input" placeholder="https://your-service.example/wicketgate" value={url} onChange={(e) => setUrl(e.target.value)} aria-label="Webhook URL" style={{ flex: "2 1 260px" }} />
          <button className="btn" disabled={busy || !rollupId || !url} onClick={go}>{busy ? "Subscribing…" : "Subscribe"}</button>
        </div>
        {out && <div className={`banner ${out.ok ? "ok" : "warn"}`} style={{ marginTop: 10 }}><div className="small mono">{out.text}</div></div>}
        <More label="Alert format and how to verify">
          <p>Alerts arrive as <code>POST</code> with JSON <code>{"{ alert, signature }"}</code> and header <code>x-wicketgate-alert</code>. Verify one with{" "}
          <code>npx tsx packages/scripts/src/verify-alert.ts alert.json</code>, or in code with <code>verifyAlert</code> from{" "}
          <a href={`${REPO_URL}/blob/main/packages/core/src/alerts.ts`} target="_blank" rel="noreferrer">packages/core/src/alerts.ts</a>. Unsubscribe with{" "}
          <code>DELETE /api/alerts {"{ id, secret }"}</code>.</p>
        </More>
      </div>
    </>
  );
}
