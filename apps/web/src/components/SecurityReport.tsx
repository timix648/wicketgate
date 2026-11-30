"use client";

// Report a vulnerability without anyone but the team being able to read it: the report is sealed in
// this browser with ML-KEM-1024 to the team's security key, and the page shows only the sealed text,
// to paste into a public GitHub issue. Nothing is sent from here.
import { useState } from "react";
import { REPO_URL } from "../lib/config";
import { sealSecurityReport } from "../lib/wallet/actions";

export function SecurityReport() {
  const [text, setText] = useState("");
  const [sealed, setSealed] = useState<string>();
  const [err, setErr] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const run = async () => {
    setBusy(true); setErr(undefined); setSealed(undefined); setCopied(false);
    try { setSealed(await sealSecurityReport(text)); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };
  const issue = sealed ? `${REPO_URL}/issues/new?title=${encodeURIComponent("Sealed security report")}&body=${encodeURIComponent(sealed)}` : undefined;
  return (
    <section className="section" id="report">
      <div className="section-head"><h2>Report a vulnerability</h2><p>Sealed in your browser, readable only by the team</p></div>
      <div className="card grid" style={{ gap: 12 }}>
        <p style={{ margin: 0 }}>
          Write what you found. This page seals it with ML-KEM-1024 to the team&apos;s security key, checked against QoreChain&apos;s key registry,
          and gives you the sealed text to paste into a public GitHub issue. Nothing leaves this page until you post it, and nobody but the team can open it.
        </p>
        <textarea className="input" rows={6} value={text} onChange={(e) => setText(e.target.value)} placeholder="What you found, how to reproduce it, and what it lets an attacker do" aria-label="Your report" style={{ height: "auto", padding: 10, fontFamily: "var(--sans)" }} />
        <div className="row">
          <button className="btn" disabled={busy || !text.trim()} onClick={run}>{busy ? "Sealing…" : "Seal the report"}</button>
          {err && <span className="small" style={{ color: "var(--bad)" }}>{err}</span>}
        </div>
        {sealed && (
          <div className="grid" style={{ gap: 8 }}>
            <pre className="mono small" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: 160, overflowY: "auto", margin: 0 }}>{sealed}</pre>
            <div className="row">
              <button className="btn btn-ghost" onClick={() => { navigator.clipboard.writeText(sealed).then(() => setCopied(true)); }}>{copied ? "Copied" : "Copy the sealed text"}</button>
              <a className="btn" href={issue} target="_blank" rel="noreferrer">Open a GitHub issue with it</a>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
