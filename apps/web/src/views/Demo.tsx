"use client";

import { More } from "../components/ui";
import { useEffect, useState } from "react";
import { NET } from "../lib/config";

type Steps = Record<string, any>;
const short = (h: string) => `${h.slice(0, 10)}…${h.slice(-6)}`;
const txLink = (h: string) => (h.startsWith("0x") ? undefined : `${NET.explorer}/tx/${h}`);

export function Demo() {
  const [id, setId] = useState<string>();
  const [data, setData] = useState<{ status: string; steps: Steps; error?: string | null; createdAt?: number }>();
  const [err, setErr] = useState<string>();
  const [tick, setTick] = useState(0);
  const [stalled, setStalled] = useState(false);
  useEffect(() => {
    if (!id) return;
    // poll every 1.5 s; if the site's security check or the network refuses the status reads,
    // slow down and say so after ~15 s, instead of showing "Running…" with no end
    let misses = 0, stop = false, timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      setTick((x) => x + 1);
      const r = await fetch(`/api/demo/${id}`, { cache: "no-store" }).catch(() => undefined);
      if (r?.ok) {
        misses = 0;
        setStalled(false);
        const j = await r.json();
        setData(j);
        if (j.status === "paid" || j.status === "failed") return;
      } else if (++misses >= 10) setStalled(true);
      if (!stop) timer = setTimeout(poll, misses >= 10 ? 5000 : 1500);
    };
    timer = setTimeout(poll, 1500);
    return () => { stop = true; clearTimeout(timer); };
  }, [id]);
  const start = async () => {
    setErr(undefined); setData(undefined);
    const r = await fetch("/api/demo", { method: "POST" }).catch(() => undefined);
    const b = r ? await r.json().catch(() => undefined) : undefined;
    if (!r || !b) return setErr("The demo could not start: the site did not answer. Reload the page and press Start again.");
    if (!r.ok) return setErr(b.error ?? `HTTP ${r.status}`);
    setId(b.id);
  };
  const s = data?.steps ?? {};
  const t0 = s.posted?.at;
  const pre = !!s.preconfirmed || s.routed?.label === "Pre-confirmation pool";
  const since = (at?: number) => (t0 && at ? `${Math.max(0, at - t0)} s` : "");
  const running = id && data?.status !== "paid" && data?.status !== "failed";
  const elapsed = t0 ? Math.max(0, Math.floor(Date.now() / 1000) - t0) : 0;
  void tick;
  // the first step not yet done is the one in progress
  let current = false;
  const step = (done: boolean, title: string, detail?: React.ReactNode, at?: number) => {
    const state = done ? "done" : running && !current ? ((current = true), "now") : "wait";
    return (
      <li className={`step ${state}`}>
        <span className="dot" aria-hidden="true" />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="row" style={{ gap: 8 }}>
            <span className="step-title">{title}</span>
            <span className="spacer" />
            <span className="small mono muted">{done ? since(at) : ""}</span>
          </div>
          {detail && <div className="small muted">{detail}</div>}
        </div>
      </li>
    );
  };
  return (
    <>
      <div className="page-head">
        <h1>Try a live instant exit</h1>
        <p>One click, no wallet: watch a real 0.5 QOR withdrawal get paid in seconds instead of an hour.</p>
        <More>
          <p>One click, no wallet. A demo account makes a real 0.5 QOR withdrawal from the <code>wicketgate-pay</code> rollup on QoreChain testnet. You watch
          it routed to the cheapest pool that can pay. Usually that is the pre-confirmation pool: two bonded pre-confirmers each replay the rollup&apos;s
          inbox, see the withdrawal is real, and sign for it with ML-DSA-87; the pool pays before any batch exists, and their bonds cover it if they are
          wrong. Otherwise it is batched, re-executed and confirmed by staked watchers, and paid before the batch can finalise. The normal way waits out the rollup&apos;s <strong>3,600 s</strong> challenge window (7 days on a default rollup).</p>
        </More>
      </div>
      <div className="card">
        <div className="demo-head">
          <button className="btn" onClick={start} disabled={!!running}>{running ? "Running…" : id ? "Run another" : "Start a live instant exit"}</button>
          {t0 && (
            <div className="demo-clock" aria-live="polite">
              <div className={`time${data?.status === "paid" ? " paid" : ""}`}>{data?.status === "paid" ? s.paid?.secondsFromPosted ?? elapsed : elapsed}<small>s</small></div>
              <div className="small muted">{data?.status === "paid" ? "from posting to paid" : "since posting"} · the normal way: 3,600 s</div>
            </div>
          )}
        </div>
        {err && <div className="banner warn" style={{ marginTop: 10 }}><div className="small">{err}</div></div>}
        {stalled && running && <div className="banner warn" style={{ marginTop: 10 }}><div className="small">This page cannot reach the site for updates right now (often the host&apos;s security check). The exit carries on by itself: reload the page in a moment, or find it on <a className="text-link" href="/exits">/exits</a>.</div></div>}
        {id && (
          <ol className="timeline" style={{ marginTop: 16 }}>
            {step(!!s.routed, "Routed to the fastest pool that can pay", s.routed && <>{s.routed.label}, fee {s.routed.feeQor} QOR</>)}
            {step(!!s.posted, "Withdrawal signed and posted to the rollup inbox", s.posted && <>0.5 QOR to an exit address of that pool · <a href={txLink(s.posted.tx)} target="_blank" rel="noreferrer" className="mono">{short(s.posted.tx)}</a></>, s.posted?.at)}
            {pre ? (
              <>
                {step(!!s.preconfirmed, "Vouched for by two bonded pre-confirmers, before any batch", s.preconfirmed && <>each replayed the inbox itself and signed entry {s.preconfirmed.inboxIndex} with ML-DSA-87: {s.preconfirmed.signers?.map((w: string) => short(w)).join(", ")}</>, s.preconfirmed?.at)}
                {step(!!s.paid, s.paid?.beforeBatch === false ? "Paid by the pre-confirmation pool" : "Paid, and no batch exists yet", s.paid && <>their bonds back it: a false signature costs them, never you or the pool · <span className="mono">{short(s.paid.tx)}</span> (EVM)</>, s.paid?.at)}
                {s.batchedAfter && step(true, `The batch came ${Math.max(0, s.batchedAfter.at - (s.paid?.at ?? s.batchedAfter.at))} s after you were paid`, <>batch {s.batchedAfter.index} · re-executed by our watchers: {s.batchedAfter.verdict}</>, s.batchedAfter.at)}
              </>
            ) : (
              <>
                {step(!!s.batched, "Batched by the rollup's operator", s.batched && <>batch {s.batched.index} · re-executed by our watchers: {s.batched.verdict}</>, s.batched?.at)}
                {step(!!s.attested, "Confirmed by staked watchers (ML-DSA-87, verified on chain)", s.attested && <>{s.attested.watchers?.length} watchers: {s.attested.watchers?.map((w: string) => short(w)).join(", ")}</>, s.attested?.at)}
                {step(!!s.paid, "Paid, before the batch can finalise", s.paid && <>from the {s.paid.label} · <span className="mono">{short(s.paid.tx)}</span> (EVM)</>, s.paid?.at)}
              </>
            )}
          </ol>
        )}
        {s.paid?.tx && <p className="small" style={{ marginBottom: 0 }}><a href={`/follow/${s.paid.tx}`}>Follow this exit, step by step →</a></p>}
        {data?.status === "failed" && <div className="banner bad"><div className="small">Not paid instantly: {data.error}. The withdrawal is still collected after the window; nothing is lost.</div></div>}
        <p className="small muted" style={{ marginBottom: 0 }}>Limited to one run per visitor every 10 minutes. Every past exit is on <a href="/exits">/exits</a>.</p>
      </div>
    </>
  );
}
