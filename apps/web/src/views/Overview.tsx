"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { batchState, type Batch, type RollupFeed } from "../lib/feed";
import { deriveExits, type LiveExit } from "../lib/events";
import { useAllRollups, useBatchKeyMap, useEvents, useLaneEvents, useMetrics, usePool } from "../lib/queries";
import { CONTRACTS, METRICS_SOURCE, repoFile } from "../lib/config";
import { ago, dateTime, num, qorFromUqor, qorFromWei } from "../lib/format";
import { BatchPill, ErrorBox, Hash, Loading, Pill, Stat } from "../components/ui";
import { StripLegend } from "../components/BatchStrip";
import { RollupTable } from "../components/RollupTable";
import { Activity } from "../components/Activity";

type Metrics = ReturnType<typeof useMetrics>["data"];

const median = (xs: number[]) => {
  if (!xs.length) return undefined;
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

/** Every instant exit the pools and lanes paid, newest first, with its rollup and seconds from batch to money. */
function useLiveExits() {
  const events = useEvents();
  const lanes = useLaneEvents();
  const keys = useBatchKeyMap();
  const exits: LiveExit[] = events.data
    ? [...deriveExits(events.data), ...(lanes.data ? deriveExits(lanes.data) : [])].sort((a, b) => (b.time ?? 0) - (a.time ?? 0))
    : [];
  const rows = exits.map((x) => {
    const b = keys.get(x.batchKey.toLowerCase());
    return { x, rollupId: b?.rollupId, secs: b && x.time ? x.time - b.submittedTime : undefined };
  });
  return { rows, loading: !events.data, error: events.error, attested: events.data?.events.filter((e) => e.name === "Attested").length };
}

export function Overview() {
  const metrics = useMetrics();
  const { rollups, isLoading, error } = useAllRollups();
  const live = useLiveExits();
  const m = metrics.data;
  const batches = rollups.flatMap((r) => r.batches);
  const matching = batches.filter((b) => b.verdict === "match").length;
  const repaid = live.rows.filter(({ x }) => x.status === "settled" || x.status === "recovered").length;

  return (
    <>
      <section className="cr-hero">
        <Waves />
        <div>
          <span className="live-tag"><span className="live-dot" /> Live on QoreChain testnet</span>
          <h1>
            Leave a rollup in <em>seconds</em>,<br />
            <span className="dim">not seven days.</span>
          </h1>
          <p className="lede">
            Independent watchers re-execute every rollup batch and sign what they found with ML-DSA-87 post-quantum keys, stake behind it. A pool pays
            your withdrawal from a confirmed batch at once; the chain repays the pool when the batch is final.
          </p>
          <div className="hero-actions">
            <Link href="/wallet" className="btn">Withdraw instantly →</Link>
            <Link href="/demo" className="btn-ghost">Watch one happen</Link>
            <Link href="/proof" className="btn-ghost">See the proof</Link>
          </div>
        </div>
        <PaidCard rows={live.rows} loading={live.loading} error={live.error} m={m} />
      </section>

      <ExitTicker rows={live.rows} />

      <section className="cr-section">
        <Fig n="01" label="Control room" meta="real time · every rollup · one chain" />
        <LiveStrip rollups={rollups} />
      </section>

      <section className="cr-section">
        <Fig n="02" label="The way out" meta="batch on chain → money in hand, median" />
        <h2 className="fig-title">The same withdrawal, three ways.</h2>
        <p className="fig-sub">Bars are on a log scale; at a linear one the instant exit would not show up at all.</p>
        <Ways m={m} error={metrics.error} live={live.rows} />
      </section>

      <section className="cr-section">
        <Fig n="03" label="The machine" meta="what happens between the batch and the payout" />
        <h2 className="fig-title">Nobody is trusted. Everything is re-checked.</h2>
        <p className="fig-sub">Five steps, every one on chain and every one counted live below.</p>
        <Machine
          steps={[
            { title: "Batch posted", body: "A rollup posts a qledger-v1 batch to QoreChain. Its challenge window opens.", live: batches.length ? <>{batches.length}<small>batches, {rollups.length} rollups</small></> : undefined },
            { title: "Re-executed", body: "Every watcher replays the batch from the chain's inbox and compares the state root.", live: batches.length ? <>{matching}<small>/ {batches.length} match</small></> : undefined },
            { title: "Signed, post-quantum", body: "Two staked watchers sign it with ML-DSA-87; the contract checks each signature.", live: live.attested !== undefined ? <>{live.attested}<small>attestations</small></> : undefined },
            { title: "Pool pays", body: "The pool advances the withdrawal at once, against the watchers' stake.", live: !live.loading ? <>{live.rows.length}<small>instant exits</small></> : undefined },
            { title: "Chain repays", body: "When the batch is final the chain pays the exit address; the pool sweeps it back.", live: !live.loading ? <>{repaid}<small>/ {live.rows.length} repaid</small></> : undefined },
          ]}
        />
      </section>

      <section className="cr-section">
        <Fig n="04" label="Caught live" meta="27 Nov 2026 · QoreChain Workshop 4" />
        <LeadFinding />
      </section>

      <section className="cr-section">
        <Fig n="05" label="By the numbers" meta={m ? `every pool version since 16 Nov · recomputed ${ago(m.generatedAt)}` : "every pool version since 16 Nov"} />
        {metrics.error ? (
          <ErrorBox error={metrics.error} />
        ) : !m ? (
          <Loading lines={2} />
        ) : (
          <div className="grid stats">
            <Stat
              label="Paid out instantly, all pools"
              value={num(m.money.qorPaidInstantly, 0)}
              unit="QOR"
              sub={<>{m.speed.instantExits} exits; {m.money.advancesRepaid} of {m.money.advancesDue} repaid by the chain, {m.money.defaults} defaults</>}
              source={METRICS_SOURCE}
            />
            <Stat
              label="Batches re-executed"
              value={<>{m.verification.matches}<small>/ {m.verification.batchesReExecuted} match</small></>}
              sub={<>across {m.verification.rollupsWatched} rollups, {m.verification.rollupsWeDoNotRun} created by other accounts</>}
              source={METRICS_SOURCE}
            />
            <Stat
              label="Post-quantum attestations"
              value={m.postQuantum.attestationsVerifiedOnChain}
              sub={<>ML-DSA-87, checked inside the contract; {m.postQuantum.classicalSignatureChecksInContracts} classical signature checks</>}
              source={METRICS_SOURCE}
            />
            <Stat
              label="Lost by liquidity providers"
              value={num(m.money.providerLossesQor, 0)}
              unit="QOR"
              sub={<>{num(m.money.feesQor, 3)} QOR earned in fees</>}
              source={METRICS_SOURCE}
            />
          </div>
        )}
      </section>

      <section className="cr-section">
        <Fig n="06" label="Rollups being watched" meta={<StripLegend />} />
        {error ? <ErrorBox error={error} /> : isLoading && rollups.length === 0 ? <Loading /> : <RollupTable rollups={rollups} />}
      </section>

      <section className="cr-section grid two" style={{ alignItems: "start", gap: 16 }}>
        <div>
          <Fig n="07" label="Pool activity" meta={<Link href="/exits">every exit →</Link>} />
          <Activity limit={8} />
        </div>
        <div>
          <Fig n="08" label="Latest batches" meta={<Link href="/r">all rollups →</Link>} />
          {rollups.length > 0 ? <RecentBatches rollups={rollups} /> : <Loading lines={4} />}
        </div>
      </section>
    </>
  );
}

// ------------------------------------------------------------- pieces

/** "FIG. 01 — CONTROL ROOM · …": the label over every home section. */
function Fig({ n, label, meta }: { n: string; label: string; meta?: ReactNode }) {
  return (
    <div className="fig">
      <span><b>Fig. {n}</b> — {label}</span>
      <span className="rule" />
      {meta && <span>{meta}</span>}
    </div>
  );
}

/** Slow green lines behind the hero; each path repeats every half of its width, so the drift loops without a seam. */
function Waves() {
  const W = 2400;
  const wave = (amp: number, period: number, phase: number, y: number) => {
    let d = `M0,${y + amp * Math.sin(phase)}`;
    for (let x = 20; x <= W; x += 20) d += `L${x},${(y + amp * Math.sin((x / period) * 2 * Math.PI + phase)).toFixed(1)}`;
    return d;
  };
  const lines = [
    { amp: 46, period: 600, phase: 0, y: 150, w: 1.6, o: 0.55, s: 38 },
    { amp: 34, period: 400, phase: 1.2, y: 165, w: 1, o: 0.32, s: 30 },
    { amp: 60, period: 1200, phase: 2.1, y: 140, w: 1, o: 0.22, s: 55 },
    { amp: 22, period: 300, phase: 0.6, y: 175, w: 0.8, o: 0.18, s: 24 },
    { amp: 52, period: 800 * 1.5, phase: 4, y: 158, w: 0.8, o: 0.14, s: 70 },
  ];
  return (
    <div className="cr-waves" aria-hidden="true">
      <svg viewBox={`0 0 ${W} 300`} preserveAspectRatio="none">
        {lines.map((l, i) => (
          <path key={i} d={wave(l.amp, l.period, l.phase, l.y)} strokeWidth={l.w} opacity={l.o} vectorEffect="non-scaling-stroke" style={{ animationDuration: `${l.s}s` }} />
        ))}
      </svg>
    </div>
  );
}

type ExitRow = ReturnType<typeof useLiveExits>["rows"][number];

/** The glass card: QOR paid out instantly, read live from pool and lane events, and how it grew. */
function PaidCard({ rows, loading, error, m }: { rows: ExitRow[]; loading: boolean; error: unknown; m: Metrics }) {
  const timed = rows.filter((r) => r.x.time).sort((a, b) => a.x.time! - b.x.time!);
  let total = 0n;
  const pts = timed.map((r) => ((total += r.x.amountWei), { t: r.x.time!, v: Number(total) / 1e18 }));
  const secs = median(rows.map((r) => r.secs).filter((s): s is number => s !== undefined));
  const repaid = rows.filter(({ x }) => x.status === "settled" || x.status === "recovered").length;
  const fmt = (t: number) => new Date(t * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short" });

  return (
    <div className="paid-card" aria-label="QOR paid out instantly">
      <div className="cap">
        <span className="live-dot" /> QOR paid out instantly · pools live now <span className="spacer" />
        <Link href="/exits">all exits →</Link>
      </div>
      {error ? (
        <div style={{ marginTop: 12 }}><ErrorBox error={error} /></div>
      ) : loading ? (
        <div style={{ marginTop: 14 }}><Loading lines={3} /></div>
      ) : (
        <>
          <div className="big">{num(Number(total) / 1e18, 2)}<small>QOR</small></div>
          <Sparkline pts={pts} />
          {pts.length > 1 && (
            <div className="spark-axis">
              <span>{fmt(pts[0].t)}</span>
              <span>{fmt((pts[0].t + pts[pts.length - 1].t) / 2)}</span>
              <span>Now</span>
            </div>
          )}
          <div className="paid-mini">
            <div>
              <div className="k">Batch → paid</div>
              <div className="v hot">{secs !== undefined ? num(secs, 0) : m ? num(m.speed.medianSecondsFromBatchPostedToPaid, 0) : "…"}<small>s median</small></div>
            </div>
            <div>
              <div className="k">Exits</div>
              <div className="v">{rows.length}</div>
            </div>
            <div>
              <div className="k">Repaid by chain</div>
              <div className="v">{repaid}<small>/ {rows.length}</small></div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

/** Cumulative QOR over time: a glowing line over a fading fill. */
function Sparkline({ pts }: { pts: { t: number; v: number }[] }) {
  if (pts.length < 2) return <div className="spark" />;
  const W = 300, H = 100;
  const t0 = pts[0].t, t1 = pts[pts.length - 1].t, v1 = pts[pts.length - 1].v || 1;
  const sx = (t: number) => ((t - t0) / (t1 - t0 || 1)) * W;
  const sy = (v: number) => H - 6 - (v / v1) * (H - 12);
  // a step line: the total only moves when an exit is paid
  let d = `M0,${sy(pts[0].v).toFixed(1)}`;
  for (let i = 1; i < pts.length; i++) d += `H${sx(pts[i].t).toFixed(1)}V${sy(pts[i].v).toFixed(1)}`;
  return (
    <svg className="spark" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={`Cumulative QOR paid out, ${pts.length} exits`}>
      <defs>
        <linearGradient id="spark-fill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="var(--accent)" stopOpacity="0.28" />
          <stop offset="1" stopColor="var(--accent)" stopOpacity="0" />
        </linearGradient>
      </defs>
      {[0.25, 0.5, 0.75].map((f) => <line key={f} x1={0} x2={W} y1={H * f} y2={H * f} stroke="var(--border)" strokeDasharray="2 4" vectorEffect="non-scaling-stroke" />)}
      <path d={`${d}V${H}H0Z`} fill="url(#spark-fill)" />
      <path d={d} fill="none" stroke="var(--accent)" strokeWidth={2} vectorEffect="non-scaling-stroke" style={{ filter: "drop-shadow(0 0 6px var(--glow))" }} />
    </svg>
  );
}

/** A strip of the latest exits rolling past: amount, rollup, seconds from batch to money. */
function ExitTicker({ rows }: { rows: ExitRow[] }) {
  const latest = rows.slice(0, 16);
  if (!latest.length) return null;
  const items = (hidden: boolean) =>
    latest.map(({ x, rollupId, secs }) => (
      <Link key={`${hidden ? "b" : "a"}-${x.tx}-${x.id}`} href={`/track/${x.beneficiary}`} className="tick" tabIndex={hidden ? -1 : undefined}>
        <span className="amt">{qorFromWei(x.amountWei, 2)} QOR</span>
        <span className="arrow">→</span>
        <span>{rollupId ?? "rollup"}</span>
        {secs !== undefined && <span className="secs">{num(secs, 0)} s</span>}
        <span className="st">{x.status === "open" ? "awaiting repay" : x.status}</span>
      </Link>
    ));
  return (
    <div className="ticker" aria-label="Latest instant exits">
      <div className="ticker-track">
        <div style={{ display: "flex" }}>{items(false)}</div>
        <div style={{ display: "flex" }} aria-hidden="true">{items(true)}</div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------- the way out

function Ways({ m, error, live }: { m: Metrics; error: unknown; live: ExitRow[] }) {
  if (error) return <ErrorBox error={error} />;
  if (!m) return <Loading lines={3} />;
  // the instant row reads the pool's own events when they are loaded, so it agrees with the card above
  const liveMed = median(live.map((r) => r.secs).filter((s): s is number => s !== undefined));
  const fast = liveMed ?? m.speed.medianSecondsFromBatchPostedToPaid;
  const MAX = Math.log10(7 * 86_400);
  const width = (secs: number) => `${Math.max(3, (Math.log10(Math.max(secs, 1)) / MAX) * 100)}%`;
  const rows = [
    { cls: "fast", what: "Wicketgate instant exit", how: "paid by the pool once two watchers confirm", secs: fast, time: <>{num(fast, 0)}<small>s</small></> },
    { cls: "slow", what: "Normal withdrawal, testnet", how: "waits out the 1-hour challenge window", secs: m.speed.medianNormalPathSeconds, time: <>{num(m.speed.medianNormalPathSeconds / 60, 0)}<small>min</small></> },
    { cls: "slow", what: "Normal withdrawal, chain default", how: "the 7-day window most rollups keep", secs: 7 * 86_400, time: <>7<small>days</small></> },
  ];
  return (
    <div className="ways">
      {rows.map((r) => (
        <div key={r.what} className={`way ${r.cls}`}>
          <div><div className="what">{r.what}</div><div className="how">{r.how}</div></div>
          <div className="track"><div className="fill" style={{ width: width(r.secs) }} /></div>
          <div className="time">{r.time}</div>
        </div>
      ))}
      <div className="ways-foot">
        {liveMed !== undefined ? <>{live.length} exits, read live from pool events</> : <>{m.speed.instantExits} exits</>} · about {num((7 * 86_400) / fast, 0)}× faster than the default · normal path from{" "}
        <a href={METRICS_SOURCE.href} target="_blank" rel="noreferrer">{METRICS_SOURCE.label} ↗</a>
      </div>
    </div>
  );
}

// ------------------------------------------------------------- the machine

function Machine({ steps }: { steps: { title: string; body: string; live?: ReactNode }[] }) {
  return (
    <div className="machine">
      <span className="pulse" aria-hidden="true" />
      {steps.map((s, i) => (
        <div key={s.title} className="mstep">
          <div className="n">0{i + 1}</div>
          <h3>{s.title}</h3>
          <p>{s.body}</p>
          <div className="live">{s.live ?? <span className="faint">…</span>}</div>
        </div>
      ))}
    </div>
  );
}

// ------------------------------------------------------------- live status strip

function LiveStrip({ rollups }: { rollups: RollupFeed[] }) {
  const pool = usePool();
  const events = useEvents();
  const latest = rollups.map((r) => r.updatedAt).sort().at(-1);
  const stale = latest ? Date.now() - new Date(latest).getTime() > 20 * 60_000 : false;
  const batches = rollups.flatMap((r) => r.batches);
  const matching = batches.filter((b) => b.verdict === "match").length;
  // watchers that attested on the live pool in the last 24 hours
  const dayAgo = Date.now() / 1000 - 86_400;
  const signing = events.data
    ? new Set(
        events.data.events
          .filter((e) => e.name === "Attested" && e.address.toLowerCase() === CONTRACTS.pool.toLowerCase() && (events.data!.blockTimes[String(e.block)] ?? 0) > dayAgo)
          .map((e) => String(e.args.watcher).toLowerCase()),
      ).size
    : undefined;

  return (
    <div className="strip-live" role="status" aria-label="Live status">
      <div>
        <div className="eyebrow">QoreChain testnet</div>
        <div className="v">{pool.data ? <>#{pool.data.block.toLocaleString()}</> : "…"}<small>block</small></div>
      </div>
      <div>
        <div className="eyebrow">Watcher feed</div>
        <div className={`v ${latest ? (stale ? "warn" : "ok") : ""}`}>{latest ? ago(latest) : "…"}</div>
      </div>
      <div>
        <div className="eyebrow">Watchers signing</div>
        <div className="v">{signing ?? "…"}<small>in the last 24 h</small></div>
      </div>
      <div>
        <div className="eyebrow">Batches verified</div>
        <div className="v">{batches.length ? <>{matching}<small>/ {batches.length} match</small></> : "…"}</div>
      </div>
      <div>
        <div className="eyebrow">Ready to pay out</div>
        <div className="v">{pool.data ? <>{qorFromWei(pool.data.idleLiquidity, 0)}<small>QOR idle</small></> : "…"}</div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------- lead finding

/**
 * QoreChain's own Workshop 4 (27 Nov 2026): the organiser staged three forged batches on its rollup
 * qday-w4-zvtdw, and Wicketgate's watchers rejected each one in the block after it landed.
 */
const WORKSHOP4 = [
  { forged: "9B3745AD2FA3E7168FD171FD1024FB0467265C30F54728B4153BEBF40CCE6137", rejected: "E5CA77A792210EA7D5D8F75457D122A3C01572035ADC32B1E63631AA133A8FA9", by: "DAB0S" },
  { forged: "896F0BAA461B4DF9B325B9B2A736FC130CB55A1C2EDB5A06657E16BD1FC657A3", rejected: "E97838D81F46081159131836169B57D683248911A352CE7969A95504B183D277", by: "DAB0S" },
  { forged: "42C9220E9A649D5254E286A0FFD9F015DF352C86BE2A82554920424ADB1DBD7C", rejected: "4598867D19BCA3407176832FE32A263AE52FE44507C473E4AFDB152E65A81B40", by: "W2" },
];

function LeadFinding() {
  return (
    <div className="caught">
      <Pill tone="ok">Caught live</Pill>
      <h2>The organiser staged three forged batches. Each was rejected <em>one block</em> after it landed.</h2>
      <p>
        During its Workshop 4, QoreChain posted three forged batches to its own rollup <span className="mono">qday-w4-zvtdw</span>. Wicketgate&apos;s
        watchers, which re-execute every rollup on the chain without being asked, sent a fraud proof against each one in the very next block: twice
        DAB0S, once W2.
      </p>
      <div className="forgeries">
        {WORKSHOP4.map((f, i) => (
          <div key={f.forged} className="forgery">
            <span className="k">Forgery {i + 1}</span>
            <span className="muted">forged <Hash value={f.forged} tx /></span>
            <span className="muted">rejected by <strong className="hot">{f.by}</strong> <Hash value={f.rejected} tx /></span>
            <span className="blk">+1 block</span>
          </div>
        ))}
      </div>
      <p className="tally">
        On other teams&apos; rollups, <strong>13 of the 17</strong> fraud proofs QoreChain has ever upheld were sent by our watchers: 9 rollups,
        6,500 QOR in challenger rewards.
      </p>
      <div className="facts">
        <Link href="/fraud">Every fraud caught →</Link>
        <a href={repoFile("PROOF.md")} target="_blank" rel="noreferrer">PROOF.md ↗</a>
      </div>
    </div>
  );
}

function RecentBatches({ rollups }: { rollups: RollupFeed[] }) {
  const router = useRouter();
  const rows: { rollupId: string; b: Batch }[] = rollups
    .flatMap((r) => r.batches.map((b) => ({ rollupId: r.rollupId, b })))
    .sort((x, y) => y.b.submittedTime - x.b.submittedTime)
    .slice(0, 8);
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Batch</th>
            <th>When</th>
            <th className="num">Out</th>
            <th>Verdict</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ rollupId, b }) => {
            const total = (b.withdrawals ?? []).reduce((s, w) => s + Number(w.amountUqor), 0);
            const to = `/r/${rollupId}/${b.index}`;
            return (
              <tr key={`${rollupId}-${b.index}`} className="link" onClick={() => router.push(to)}>
                <td><Link href={to} onClick={(e) => e.stopPropagation()} className="mono">{rollupId}</Link> <span className="muted">#{b.index}</span></td>
                <td className="muted" title={dateTime(b.submittedTime * 1000)}>{ago(b.submittedTime * 1000)}</td>
                <td className="num">{b.withdrawals?.length ? `${qorFromUqor(total)} QOR` : <span className="faint">–</span>}</td>
                <td><BatchPill state={batchState(b)} /></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
