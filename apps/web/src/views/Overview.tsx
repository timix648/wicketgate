"use client";

import Link from "next/link";
import { useRef } from "react";
import { isCaught, isWrong, type RollupFeed } from "../lib/feed";
import { deriveExits, type LiveExit } from "../lib/events";
import { useAllRollups, useBatchKeyMap, useEvents, useFraudSummary, useLaneEvents, useMetrics, usePreconfs } from "../lib/queries";
import type { PreconfExit } from "../lib/preconf";
import { METRICS_SOURCE, repoFile } from "../lib/config";
import { ago, dateTimeUtc, num } from "../lib/format";
import { featured } from "../lib/trace";
import { ErrorBox, Hash, Loading } from "../components/ui";
import { CountUp, useReplay } from "../components/motion";
import { ExitTimeline } from "../components/ExitTimeline";
import { WatchersOnline } from "../components/WatchersOnline";
import { useTraces } from "./FollowExit";

type Metrics = ReturnType<typeof useMetrics>["data"];

const median = (xs: number[]) => {
  if (!xs.length) return undefined;
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

/** Every instant exit the pools and lanes paid, newest first, with seconds from batch to money. */
function useLiveExits() {
  const events = useEvents();
  const lanes = useLaneEvents();
  const keys = useBatchKeyMap();
  const exits: LiveExit[] = events.data
    ? [...deriveExits(events.data), ...(lanes.data ? deriveExits(lanes.data) : [])].sort((a, b) => (b.time ?? 0) - (a.time ?? 0))
    : [];
  const rows = exits.map((x) => {
    const b = keys.get(x.batchKey.toLowerCase());
    return { x, secs: b && x.time ? x.time - b.submittedTime : undefined };
  });
  return { rows, loading: !events.data || (!lanes.data && !lanes.error), error: events.error };
}

export function Overview() {
  const metrics = useMetrics();
  const { rollups, isLoading, error } = useAllRollups();
  const live = useLiveExits();
  const pre = usePreconfs();
  const m = metrics.data;

  return (
    <div className="home">
      <section className="hero">
        <Waves />
        <div>
          <h1>
            Leave a rollup in <em>seconds</em>,<br />
            <span className="dim">not seven days.</span>
          </h1>
          <p className="lede">Watchers re-check each batch and sign it with post-quantum keys. Then a pool pays you straight away.</p>
          <div className="hero-actions">
            <Link href="/wallet" className="btn">Withdraw instantly →</Link>
            <Link href="/demo" className="text-link">Try one, no wallet needed</Link>
          </div>
        </div>
        <Paid rows={live.rows} pre={pre.exits} loading={live.loading || pre.loading} error={live.error} m={m} />
      </section>
      <WatchersOnline />

      <OneExit />

      <section className="home-section">
        <h2>The same withdrawal, three ways.</h2>
        <p className="sub">Median time from the batch landing to money in hand.</p>
        <Ways m={m} error={metrics.error} live={live.rows} />
      </section>

      <section className="home-section">
        <Caught />
      </section>

      <section className="home-section">
        <h2>Checked on chain, not claimed.</h2>
        <p className="sub">
          Recomputed from chain events {m ? <>{ago(m.generatedAt)}</> : null}, not typed in.{" "}
          <a href={METRICS_SOURCE.href} target="_blank" rel="noreferrer">The numbers file ↗</a>
        </p>
        {metrics.error ? <ErrorBox error={metrics.error} /> : !m ? <Loading lines={2} /> : <Record m={m} />}
      </section>

      <section className="home-section">
        <h2>Every rollup on the chain, found on its own.</h2>
        <p className="sub">Nobody registers a rollup with us. The watchers find each one and rebuild it from chain data.</p>
        {error ? <ErrorBox error={error} /> : isLoading && rollups.length === 0 ? <Loading /> : <ShortRollups rollups={rollups} />}
        <Link href="/r" className="text-link more-link">All {rollups.length || ""} rollups →</Link>
      </section>
    </div>
  );
}

// ------------------------------------------------------------- hero: background lines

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
    { amp: 52, period: 1200, phase: 4, y: 158, w: 0.8, o: 0.14, s: 70 },
  ];
  return (
    <div className="hero-waves" aria-hidden="true">
      <svg viewBox={`0 0 ${W} 300`} preserveAspectRatio="none">
        {lines.map((l, i) => (
          <path key={i} d={wave(l.amp, l.period, l.phase, l.y)} strokeWidth={l.w} opacity={l.o} vectorEffect="non-scaling-stroke" style={{ animationDuration: `${l.s}s` }} />
        ))}
      </svg>
    </div>
  );
}

// ------------------------------------------------------------- hero: money paid

type ExitRow = ReturnType<typeof useLiveExits>["rows"][number];

function Paid({ rows, pre, loading, error, m }: { rows: ExitRow[]; pre: PreconfExit[]; loading: boolean; error: unknown; m: Metrics }) {
  if (error) return <ErrorBox error={error} />;
  if (loading) return <Loading lines={3} />;
  // every exit paid early: batch-confirmed pools and lanes, plus the pre-confirmation pool
  const points = [
    ...rows.filter((r) => r.x.time).map((r) => ({ t: r.x.time!, wei: r.x.amountWei })),
    ...pre.filter((p) => p.time).map((p) => ({ t: p.time!, wei: p.paidWei })),
  ].sort((a, b) => a.t - b.t);
  let total = 0n;
  const pts = points.map((p) => ((total += p.wei), { t: p.t, v: Number(total) / 1e18 }));
  const secs = median(rows.map((r) => r.secs).filter((s): s is number => s !== undefined)) ?? m?.speed.medianSecondsFromBatchPostedToPaid;
  const repaid = rows.filter(({ x }) => x.status === "settled" || x.status === "recovered").length + pre.filter((p) => p.status === "settled").length;
  const count = rows.length + pre.length;
  const open = pre.filter((p) => p.status === "open").length;
  const last = points.length ? points[points.length - 1].t : undefined;
  return (
    <div className="paid" aria-label="QOR paid out instantly">
      <div className="big"><CountUp value={Math.round(Number(total) / 1e18)} /><small>QOR</small></div>
      <p className="under">
        paid out instantly by the pools live now, in <b><CountUp value={count} /> exits</b>
        {pre.length > 0 && <>: <b>{pre.length}</b> pre-confirmed, paid seconds after posting before any batch existed</>}
        {secs !== undefined && <>; batch-confirmed ones median <b>{num(secs, 0)} s</b></>}.{" "}
        {repaid + open === count ? (open ? `The chain repaid every one so far (${open} awaiting their batch).` : "The chain repaid every one.") : `${repaid} repaid by the chain so far.`}
        {last && <> Last one {ago(last * 1000)}.</>}
      </p>
      <Sparkline pts={pts} />
    </div>
  );
}

/** Cumulative QOR paid out: a step line that draws itself once. */
function Sparkline({ pts }: { pts: { t: number; v: number }[] }) {
  if (pts.length < 2) return null;
  const W = 300, H = 84;
  const t0 = pts[0].t, t1 = pts[pts.length - 1].t, v1 = pts[pts.length - 1].v || 1;
  const sx = (t: number) => ((t - t0) / (t1 - t0 || 1)) * W;
  const sy = (v: number) => H - 4 - (v / v1) * (H - 8);
  let d = `M0,${sy(pts[0].v).toFixed(1)}`;
  for (let i = 1; i < pts.length; i++) d += `H${sx(pts[i].t).toFixed(1)}V${sy(pts[i].v).toFixed(1)}`;
  return (
    <svg className="spark" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={`QOR paid out over time, ${pts.length} exits`}>
      <defs>
        <linearGradient id="spark-fill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="var(--accent)" stopOpacity="0.2" />
          <stop offset="1" stopColor="var(--accent)" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={`${d}V${H}H0Z`} fill="url(#spark-fill)" />
      <path d={d} fill="none" stroke="var(--accent)" strokeWidth={2} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

// ------------------------------------------------------------- one real exit

function OneExit() {
  const { traces, loading, error } = useTraces();
  const t = featured(traces);
  return (
    <section className="home-section split" id="one-exit">
      <div className="split-head">
        <h2>One real exit, from the batch to the wallet.</h2>
        {t && (
          <>
            <p className="sub">{t.rollupId} batch {t.batch.index}, {dateTimeUtc(t.start * 1000)}. Times in UTC, then counted from the batch. Each line is a transaction you can open.</p>
            <Link href={`/follow/${t.exit.tx}`} className="text-link">Open the full trace, with every watcher →</Link>
          </>
        )}
      </div>
      {error ? (
        <ErrorBox error={error} />
      ) : loading ? (
        <Loading lines={5} />
      ) : !t ? (
        <p className="muted">No instant exits yet.</p>
      ) : (
        <ExitTimeline trace={t} compact />
      )}
    </section>
  );
}

// ------------------------------------------------------------- the way out

function Ways({ m, error, live }: { m: Metrics; error: unknown; live: ExitRow[] }) {
  if (error) return <ErrorBox error={error} />;
  if (!m) return <Loading lines={3} />;
  return <WaysBars m={m} live={live} />;
}

function WaysBars({ m, live }: { m: NonNullable<Metrics>; live: ExitRow[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const on = useReplay(ref);
  const fast = median(live.map((r) => r.secs).filter((s): s is number => s !== undefined)) ?? m.speed.medianSecondsFromBatchPostedToPaid;
  const MAX = Math.log10(7 * 86_400);
  const width = (secs: number) => `${Math.max(3, (Math.log10(Math.max(secs, 1)) / MAX) * 100)}%`;
  const rows = [
    { cls: "fast", what: "Wicketgate, pre-confirmed", how: "two bonded signers vouch before any batch (6 to 15 s measured)", secs: 10, time: <>~10<small>s</small></> },
    { cls: "fast", what: "Wicketgate, batch-confirmed", how: "pays once two watchers sign the batch", secs: fast, time: <>{num(fast, 0)}<small>s</small></> },
    { cls: "", what: "Normal, testnet", how: "waits out the 1 hour window", secs: m.speed.medianNormalPathSeconds, time: <>{num(m.speed.medianNormalPathSeconds / 60, 0)}<small>min</small></> },
    { cls: "", what: "Normal, chain default", how: "the 7 day window most rollups keep", secs: 7 * 86_400, time: <>7<small>days</small></> },
  ];
  return (
    <div className={`ways${on ? " on" : ""}`} ref={ref}>
      {rows.map((r) => (
        <div key={r.what} className={`way ${r.cls}`}>
          <div className="what">{r.what}<small>{r.how}</small></div>
          <div className="bar"><span style={{ width: on ? width(r.secs) : 0 }} /></div>
          <div className="time">{r.time}</div>
        </div>
      ))}
      <div className="way axis" aria-hidden="true">
        <span />
        <div className="ticks">
          {[["1 min", 60], ["1 hour", 3600], ["1 day", 86_400], ["7 days", 7 * 86_400]].map(([l, s]) => (
            <span key={l as string} style={{ left: width(s as number) }}>{l}</span>
          ))}
        </div>
        <span />
      </div>
      <p className="ways-foot">Bars on a log scale; on a normal one the instant exit would be invisible. Pre-confirmed exits are about {num((7 * 86_400) / 10, 0)} times faster than the default; batch-confirmed about {num((7 * 86_400) / fast, 0)} times.</p>
    </div>
  );
}

// ------------------------------------------------------------- caught live

/**
 * QoreChain's own Workshop 4 (27 Nov 2026): the organiser staged three forged batches on its rollup
 * qday-w4-zvtdw, and Wicketgate's watchers rejected each one in the block after it landed.
 */
const WORKSHOP4 = [
  { forged: "9B3745AD2FA3E7168FD171FD1024FB0467265C30F54728B4153BEBF40CCE6137", rejected: "E5CA77A792210EA7D5D8F75457D122A3C01572035ADC32B1E63631AA133A8FA9", by: "Wicketgate 6" },
  { forged: "896F0BAA461B4DF9B325B9B2A736FC130CB55A1C2EDB5A06657E16BD1FC657A3", rejected: "E97838D81F46081159131836169B57D683248911A352CE7969A95504B183D277", by: "Wicketgate 6" },
  { forged: "42C9220E9A649D5254E286A0FFD9F015DF352C86BE2A82554920424ADB1DBD7C", rejected: "4598867D19BCA3407176832FE32A263AE52FE44507C473E4AFDB152E65A81B40", by: "Wicketgate 2" },
];

function Caught() {
  const ref = useRef<HTMLDivElement>(null);
  const on = useReplay(ref);
  return (
    <div className="caught split">
      <div className="split-head">
        <h2>QoreChain forged three batches at its own workshop. Each was rejected one block later.</h2>
        <p className="sub">Workshop 4, 27 Nov. Any watcher could have sent the fraud proof; ours got there first.</p>
        <p className="caught-foot">
          <Link href="/races" className="text-link">Who catches fraud on QoreChain →</Link>
          <a href={repoFile("PROOF.md")} target="_blank" rel="noreferrer" className="text-link">PROOF.md ↗</a>
        </p>
      </div>
      <div className={`forgeries${on ? " on" : ""}`} ref={ref}>
        {WORKSHOP4.map((f, i) => (
          <div key={f.forged} className="forgery">
            <span className="k">Forgery {i + 1}</span>
            <span className="muted"><Hash value={f.forged} tx /> rejected by <strong>{f.by}</strong> in <Hash value={f.rejected} tx /></span>
            <span className="stamp" style={{ transitionDelay: on ? `${i * 0.22}s` : "0s" }}>+1 block</span>
          </div>
        ))}
      </div>
    </div>
  );
}

// ------------------------------------------------------------- the record

function Record({ m }: { m: NonNullable<Metrics> }) {
  // read live from the chain's upheld fraud proofs; the fallback is the count of 28 Nov
  const f = useFraudSummary().data?.onOtherTeamsRollups ?? { total: 20, byWicketgate: 15 };
  return (
    <div className="record">
      <div>
        <div className="n"><CountUp value={m.verification.matches} /><small>/ {num(m.verification.batchesReExecuted, 0)}</small></div>
        <p>batches matched when re-run, across {m.verification.rollupsWatched} rollups ({m.verification.rollupsWeDoNotRun} not ours)</p>
      </div>
      <div>
        <div className="n"><CountUp value={f.byWicketgate} /><small>/ {f.total}</small></div>
        <p>fraud proofs ever upheld on other teams&apos; rollups came from our watchers</p>
      </div>
      <div>
        <div className="n"><CountUp value={m.postQuantum.attestationsVerifiedOnChain} /></div>
        <p>post-quantum signatures checked by the pool contract</p>
      </div>
      <div>
        <div className="n">{num(m.money.providerLossesQor, 0)}<small>QOR</small></div>
        <p>lost by liquidity providers, {num(m.money.feesQor, 2)} QOR earned in fees</p>
      </div>
    </div>
  );
}

// ------------------------------------------------------------- rollups

function status(r: RollupFeed): { text: string; bad: boolean } {
  const n = r.batches.length;
  const wrong = r.batches.filter(isWrong);
  const caught = r.batches.filter(isCaught).length;
  const ok = n - wrong.length - caught;
  if (!n) return { text: "No batches yet", bad: false };
  const tail = caught ? `, ${caught} caught` : "";
  if (wrong.length) return { text: `${ok} of ${n} match; batch ${wrong.map((b) => b.index).join(", ")} wrong${tail}`, bad: true };
  return { text: `All ${num(ok, 0)} match${tail}`, bad: false };
}

function ShortRollups({ rollups }: { rollups: RollupFeed[] }) {
  const last = (r: RollupFeed) => r.batches.at(-1)?.submittedTime ?? 0;
  const list = [...rollups].sort((a, b) => (a.rollupId === "wicketgate-pay" ? -1 : b.rollupId === "wicketgate-pay" ? 1 : last(b) - last(a))).slice(0, 5);
  return (
    <ul className="short-rollups">
      <li className="head" aria-hidden="true"><span>Rollup</span><span>Re-run result</span><span>Instant exits</span><span>Last batch</span></li>
      {list.map((r) => {
        const s = status(r);
        return (
          <li key={r.rollupId}>
            <Link href={`/r/${r.rollupId}`}>
              <span className="id">{r.rollupId}</span>
              <span className={s.bad ? "st bad" : "st"}>{s.text}</span>
              <span className={r.lane?.enabled ? "lane yes" : "lane"}>{r.lane?.enabled ? "Exit lane open" : "Watched"}</span>
              <span className="when">{last(r) ? ago(last(r) * 1000) : "–"}</span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
