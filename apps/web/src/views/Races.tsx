"use client";
// Who catches fraud on QoreChain: every fraud proof the chain has ever upheld (its own rdk_fraud_upheld
// events, via /api/frauds), drawn as a ring, the catchers, a river of catches over time, and a replay of
// the organiser's Workshop 4 race. Nothing here is typed in: it is all read from the chain.
import Link from "next/link";
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useQuery } from "@tanstack/react-query";
import { short } from "../lib/format";
import { ErrorBox, Hash, Loading } from "../components/ui";
import { CountUp, useReplay } from "../components/motion";

interface Row {
  time: string;
  height: number;
  rollupId: string;
  batch: number;
  challenger: string;
  ours: string | null;
  tx: string;
  badBatchHeight?: number;
  badBatchTime?: string;
  secondsToReject?: number;
  rewardUqor?: string;
}
interface Frauds { total: number; byWicketgate: number; rows: Row[]; onOtherTeamsRollups: { total: number; byWicketgate: number; rollups: string[] } }

const who = (r: Row) => r.ours ?? short(r.challenger, 9, 4);
const blocks = (r: Row) => (r.badBatchHeight ? r.height - r.badBatchHeight : undefined);

export function Races() {
  const q = useQuery({
    queryKey: ["frauds-full"],
    queryFn: async (): Promise<Frauds> => {
      const r = await fetch("/api/frauds");
      if (!r.ok) throw new Error(`HTTP ${r.status} reading /api/frauds`);
      return r.json();
    },
    staleTime: 5 * 60_000,
  });
  const rows = useMemo(() => [...(q.data?.rows ?? [])].sort((a, b) => a.time.localeCompare(b.time)), [q.data]);

  return (
    <div className="races">
      <div className="page-head">
        <h1>Who catches fraud on QoreChain</h1>
        <p>
          Every fraud proof the chain has ever upheld, read from its own <code>rdk_fraud_upheld</code> events. A forged batch is a race: the first
          watcher to prove it wrong takes half the forger&apos;s slashed bond.
        </p>
      </div>
      {q.error ? <ErrorBox error={q.error} /> : !q.data ? <Loading lines={4} /> : (
        <>
          <Lookup rows={rows} />
          <Ring rows={rows} d={q.data} />
          <Catchers rows={rows} />
          <River rows={rows} />
          <Replay rows={rows} />
          <p className="small muted races-foot">
            The full list, with every transaction: <Link href="/fraud">fraud caught →</Link>
          </p>
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- the lookup: "did Wicketgate catch my cheat?"

/** Type a rollup id (or open /races?rollup=<id>) and see every upheld fraud proof on it, and who sent it. */
function Lookup({ rows }: { rows: Row[] }) {
  const [q, setQ] = useState("");
  const [asked, setAsked] = useState<string>();
  useEffect(() => {
    const r = new URLSearchParams(window.location.search).get("rollup");
    if (r) { setQ(r); setAsked(r.trim().toLowerCase()); }
  }, []);
  const ask = (v: string) => {
    const id = v.trim().toLowerCase();
    setAsked(id || undefined);
    const url = new URL(window.location.href);
    if (id) url.searchParams.set("rollup", id); else url.searchParams.delete("rollup");
    window.history.replaceState(null, "", url.toString());
  };
  const hits = asked ? rows.filter((r) => r.rollupId.toLowerCase() === asked) : [];
  const ours = hits.filter((r) => r.ours);
  return (
    <section className="lookup-catch">
      <h2>Did Wicketgate catch your cheat?</h2>
      <p className="muted">Ran a staged forgery, at Workshop 4 or on your own? Enter your rollup&apos;s id.</p>
      <p className="small muted" style={{ marginTop: -4 }}>
        One thing to know first: on a rollup&apos;s own staged forgery, its team can send the proof before the chain even announces the batch,
        so on those a few races were never fair. On everyone else&apos;s rollups it is a real race.
      </p>
      <form onSubmit={(e) => { e.preventDefault(); ask(q); }} className="lookup-row">
        <input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="your-rollup-id" spellCheck={false} aria-label="Rollup id" />
        <button className="btn" type="submit">Check</button>
      </form>
      {asked && (
        <div className={`lookup-answer${ours.length ? " yes" : ""}`} aria-live="polite">
          {!hits.length ? (
            <p>No fraud proof has been upheld on <span className="mono">{asked}</span> yet. If you posted a forged batch, it is either still in its challenge window or was never challenged.</p>
          ) : (
            <>
              <p className="headline">
                {ours.length === hits.length
                  ? <>Yes. Wicketgate caught {ours.length === 1 ? "your forged batch" : `all ${ours.length} of your forged batches`}.</>
                  : ours.length
                    ? <>Wicketgate caught {ours.length} of the {hits.length} forged batches on your rollup.</>
                    : <>Another watcher caught the forged batch{hits.length === 1 ? "" : "es"} on your rollup this time.</>}
              </p>
              <ul>
                {hits.map((r) => (
                  <li key={r.tx}>
                    Batch {r.batch}, {new Date(r.time).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "UTC" })} UTC: proof by{" "}
                    <b className={r.ours ? "hot" : undefined}>{who(r)}</b>
                    {blocks(r) !== undefined && <>, {blocks(r)} block{blocks(r) === 1 ? "" : "s"} after it landed</>}. <Hash value={r.tx} tx />
                  </li>
                ))}
              </ul>
              {ours.length > 0 && <p className="small muted">Share it: {typeof window !== "undefined" ? `${window.location.origin}/races?rollup=${asked}` : ""}</p>}
            </>
          )}
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- the ring: one arc per proof

function Ring({ rows, d }: { rows: Row[]; d: Frauds }) {
  const ref = useRef<HTMLDivElement>(null);
  const on = useReplay(ref, 0.5);
  const n = rows.length || 1, R = 92, C = 2 * Math.PI * R, gap = n > 1 ? 3 : 0, seg = C / n - gap;
  const other = d.onOtherTeamsRollups;
  return (
    <section className="race-hero" ref={ref}>
      <div className="ring-wrap">
        <svg viewBox="0 0 220 220" className={`ring${on ? " on" : ""}`} role="img" aria-label={`${d.byWicketgate} of ${d.total} fraud proofs sent by Wicketgate's watchers`}>
          <circle cx="110" cy="110" r={R} className="ring-track" />
          {rows.map((r, i) => (
            <circle
              key={r.tx}
              cx="110" cy="110" r={R}
              className={r.ours ? "arc ours" : "arc"}
              strokeDasharray={`${seg} ${C - seg}`}
              strokeDashoffset={-(i * (C / n))}
              style={{ transitionDelay: on ? `${i * 45}ms` : "0ms" }}
            >
              <title>{`${r.rollupId} batch ${r.batch}: ${who(r)}`}</title>
            </circle>
          ))}
        </svg>
        <div className="ring-center">
          <div className="big"><CountUp value={d.byWicketgate} /><small>of {d.total}</small></div>
          <div className="lbl">fraud proofs ever upheld were sent by Wicketgate</div>
        </div>
      </div>
      <div className="race-facts">
        <p><b><CountUp value={other.byWicketgate} /> of {other.total}</b> on other teams&apos; rollups, across {other.rollups.length} rollups we were never told about.</p>
        {(() => {
          // the watchers' latest version went live on 27 Nov: count how its catches went
          const recent = rows.filter((r) => r.ours && r.time >= "2026-11-27T19:00" && blocks(r) !== undefined);
          const one = recent.filter((r) => blocks(r) === 1).length;
          return recent.length ? (
            <p>Since our latest watchers went live on 27 Nov, <b>{one} of {recent.length}</b> of our catches were rejected <b>one block</b> after the forged batch landed.</p>
          ) : null;
        })()}
        <p className="legend"><i className="ours" /> Wicketgate&apos;s watchers <i /> other watchers</p>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------- the catchers: a dot per catch

function Catchers({ rows }: { rows: Row[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const on = useReplay(ref, 0.4);
  const by = new Map<string, Row[]>();
  for (const r of rows) by.set(who(r), [...(by.get(who(r)) ?? []), r]);
  const list = [...by.entries()].sort((a, b) => b[1].length - a[1].length);
  return (
    <section className="catchers" ref={ref}>
      <h2>The catchers</h2>
      <div className="catcher-list">
        {list.map(([name, rs], i) => {
          const ours = !!rs[0].ours;
          const rollups = [...new Set(rs.map((r) => r.rollupId))];
          return (
            <div key={name} className={`catcher${ours ? " ours" : ""}`}>
              <div className="who">
                <span className="name">{ours ? name : <span className="mono">{name}</span>}</span>
                <span className="where">{rollups.length === 1 ? rollups[0] : `${rollups.length} rollups`}</span>
              </div>
              <div className="dots">
                {rs.map((r, j) => (
                  <span key={r.tx} className={on ? "dot in" : "dot"} style={{ transitionDelay: on ? `${i * 90 + j * 35}ms` : "0ms" }} title={`${r.rollupId} batch ${r.batch}${blocks(r) !== undefined ? `, ${blocks(r)} block after it landed` : ""}`} />
                ))}
              </div>
              <span className="count">{rs.length}</span>
            </div>
          );
        })}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------- the river: catches over time

function River({ rows }: { rows: Row[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const on = useReplay(ref, 0.4);
  const [pick, setPick] = useState<Row>();
  if (!rows.length) return null;
  const t0 = Date.parse(rows[0].time), t1 = Math.max(Date.parse(rows[rows.length - 1].time), t0 + 86_400_000);
  const days: number[] = [];
  for (let d = new Date(new Date(t0).toISOString().slice(0, 10)).getTime(); d <= t1; d += 86_400_000) days.push(d);
  // stack catches that fall on the same day so they never overlap
  const perDay = new Map<string, number>();
  const pts = rows.map((r) => {
    const day = r.time.slice(0, 10);
    const k = perDay.get(day) ?? 0;
    perDay.set(day, k + 1);
    return { r, x: ((Date.parse(r.time) - t0) / (t1 - t0)) * 100, k };
  });
  // the busiest day sets the plot's height, so a day with many catches never stacks off the top
  const tallest = Math.max(0, ...pts.map((p) => p.k));
  const plotH = Math.max(170, 28 + (tallest + 1) * 16 + 14);
  const shown = pick ?? [...rows].reverse().find((r) => r.ours) ?? rows[rows.length - 1];
  return (
    <section className="river" ref={ref}>
      <h2>Every catch, as it happened</h2>
      {/* on a phone the days need more room than the screen: the chart scrolls sideways instead */}
      <div className="river-scroll" tabIndex={0} aria-label="Catches by day; scroll sideways on a small screen">
      <div className="river-plot" style={{ ["--days" as string]: days.length, height: plotH } as CSSProperties}>
        <div className="river-line" />
        {days.map((d) => (
          <span key={d} className="river-day" style={{ left: `${((d - t0) / (t1 - t0)) * 100}%` }}>
            {new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })}
          </span>
        ))}
        {pts.map(({ r, x, k }, i) => (
          <button
            key={r.tx}
            className={`drop${r.ours ? " ours" : ""}${on ? " in" : ""}${shown.tx === r.tx ? " picked" : ""}`}
            style={{ left: `${x}%`, bottom: `${28 + k * 16}px`, transitionDelay: on ? `${i * 40}ms` : "0ms" }}
            onClick={() => setPick(r)}
            onMouseEnter={() => setPick(r)}
            onFocus={() => setPick(r)}
            aria-label={`${r.rollupId} batch ${r.batch}, caught by ${who(r)}`}
          />
        ))}
      </div>
      </div>
      <div className="river-card" aria-live="polite">
        <span className={shown.ours ? "tag ours" : "tag"}>{who(shown)}</span>
        <span>
          <span className="mono">{shown.rollupId}</span> batch {shown.batch}, {new Date(shown.time).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "UTC" })} UTC
          {blocks(shown) !== undefined && <>: rejected <b>{blocks(shown)} block{blocks(shown) === 1 ? "" : "s"}</b> after it landed</>}
        </span>
        <Hash value={shown.tx} tx />
      </div>
    </section>
  );
}

// ---------------------------------------------------------------- the replay: Workshop 4, block by block

function Replay({ rows }: { rows: Row[] }) {
  const races = rows.filter((r) => r.rollupId === "qday-w4-zvtdw" && r.badBatchHeight);
  const ref = useRef<HTMLDivElement>(null);
  const on = useReplay(ref, 0.5);
  const [run, setRun] = useState(0);
  if (!races.length) return null;
  return (
    <section className="replay" ref={ref}>
      <div className="replay-head">
        <h2>Replay: the organiser&apos;s own forgeries</h2>
        <button className="btn-ghost" onClick={() => setRun((n) => n + 1)}>Replay</button>
      </div>
      <p className="sub muted">QoreChain&apos;s Workshop 4, 27 Nov. It posted forged batches to its own rollup; this is each one, block by block.</p>
      <div className={`replay-rows${on ? " on" : ""}`} key={run}>
        {races.map((r, i) => (
          <div key={r.tx} className="replay-row" style={{ ["--i" as string]: i }}>
            <span className="label">Forgery {i + 1}</span>
            <div className="lane">
              <span className="blk b0">{r.badBatchHeight!.toLocaleString("en-US")}</span>
              <span className="blk b1">{r.height.toLocaleString("en-US")}</span>
              <span className="evt bad">forged batch lands</span>
              <span className="evt good">{who(r)}&apos;s proof lands: rejected</span>
              <span className="runner" />
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
