"use client";
// Follow an exit: one real withdrawal, step by step, from the batch landing to the chain repaying the pool.
import { useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { parseAddress } from "../lib/address";
import { useAllRollups, useEvents, useLaneEvents, usePreconfs } from "../lib/queries";
import type { PreconfExit } from "../lib/preconf";
import { PreconfSteps } from "../components/Preconf";
import { buildTraces, featured, type ExitTrace } from "../lib/trace";
import { qorFromWei, short } from "../lib/format";
import { watcherName } from "../lib/config";
import { ErrorBox, Loading } from "../components/ui";
import { ExitTimeline } from "../components/ExitTimeline";

export function useTraces() {
  const events = useEvents();
  const lanes = useLaneEvents();
  const { rollups, isLoading, error } = useAllRollups();
  const traces = events.data && rollups.length ? buildTraces([events.data, lanes.data], rollups) : [];
  // An exit is only traced once its rollup's feed and its pool's events are in: until every feed and
  // both event sets have arrived, an empty list means "still loading", not "no exits".
  const settling = !events.data || isLoading || (!lanes.data && !lanes.error);
  return { traces, loading: settling && !traces.length, error: traces.length ? null : (events.error ?? error) };
}

/** "59 seconds", "3 minutes": how long from the batch landing to the money. */
function spoken(secs: number): string {
  if (secs < 120) return `${Math.round(secs)} seconds`;
  return `${Math.round(secs / 60)} minutes`;
}

const fullDate = (t: number) => new Date(t * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

export function FollowExit() {
  const { tx } = useParams<{ tx?: string }>() ?? {};
  const { traces, loading, error } = useTraces();
  const preconf = usePreconfs();
  const { rollups } = useAllRollups();
  const early = tx ? preconf.exits.find((x) => x.tx.toLowerCase() === tx.toLowerCase()) : undefined;
  const t = tx ? traces.find((x) => x.exit.tx.toLowerCase() === tx.toLowerCase()) : featured(traces);

  if (early) return <PreconfFollow x={early} rollupId={rollups.find((r) => r.rollupKey.toLowerCase() === early.rollupKey.toLowerCase())?.rollupId} />;
  if (error) return <><Head /><ErrorBox error={error} /></>;
  // a payment that is not an ExitPool exit may be a pre-confirmed one: wait before calling it unknown
  if (tx && !t && preconf.loading) return <><Head /><Loading lines={5} /></>;
  if (loading) return <><Head /><Loading lines={5} /></>;
  if (!t)
    return (
      <>
        <Head />
        <p className="muted">
          {tx ? <>No instant exit with transaction <code>{short(tx, 10, 6)}</code> was found. <Link href="/follow">Show the latest one →</Link></> : "No instant exits yet."}
        </p>
      </>
    );

  const secs = t.exit.time !== undefined ? t.exit.time - t.start : undefined;
  return (
    <>
      <div className="crumbs"><Link href="/">Overview</Link> / <span>Follow an exit</span></div>
      <div className="page-head under-crumbs follow-head">
        <h1>
          {qorFromWei(t.exit.amountWei, 3)} QOR, from the batch to the wallet{secs !== undefined ? <> in {spoken(secs)}</> : null}.
        </h1>
        <p>
          {t.rollupId} batch {t.batch.index}, {fullDate(t.start)}, times in UTC. Every step below happened on QoreChain testnet; open any of them.
        </p>
      </div>
      <div className="follow">
        <aside className="follow-side">
          <Summary t={t} secs={secs} />
          <Lookup traces={traces} />
        </aside>
        <ExitTimeline trace={t} />
      </div>
    </>
  );
}

/** A pre-confirmed exit: paid before any batch, so its story starts at the rollup inbox. */
function PreconfFollow({ x, rollupId }: { x: PreconfExit; rollupId?: string }) {
  return (
    <>
      <div className="crumbs"><Link href="/">Overview</Link> / <span>Follow an exit</span></div>
      <div className="page-head under-crumbs follow-head">
        <h1>{qorFromWei(x.amountWei, 3)} QOR, paid before its batch existed.</h1>
        <p>
          {rollupId ?? "A rollup"} inbox entry {x.inboxIndex}{x.time ? `, ${fullDate(x.time)}` : ""}. Two bonded pre-confirmers vouched for it, so the pool
          paid without waiting for a batch. Every step below happened on QoreChain testnet.
        </p>
      </div>
      <div className="card"><PreconfSteps x={x} rollupId={rollupId} /></div>
      <p className="small muted"><Link href={`/track/${x.beneficiary}`}>Everything paid to this address →</Link></p>
    </>
  );
}

function Head() {
  return (
    <div className="page-head">
      <h1>Follow an exit</h1>
      <p>One real withdrawal, from the batch landing on QoreChain to money in the user&apos;s wallet.</p>
    </div>
  );
}

function Summary({ t, secs }: { t: ExitTrace; secs?: number }) {
  const locked = t.locks.reduce((a, l) => a + l.amountWei, 0n);
  const repaid = t.exit.closedTime !== undefined ? t.exit.closedTime - t.start : undefined;
  const signers = t.signers.map((s) => watcherName(s.watcher) ?? short(s.watcher, 6, 4));
  const rows: [string, React.ReactNode][] = [
    ["Rollup", <Link key="r" href={`/r/${t.rollupId}`} className="mono">{t.rollupId}</Link>],
    ["Batch", <Link key="b" href={`/r/${t.rollupId}/${t.batch.index}`}>{t.batch.index}</Link>],
    ["Paid to the user", <>{qorFromWei(t.exit.amountWei, 3)} QOR</>],
    ["Batch to money", secs !== undefined ? <>{Math.round(secs)} s</> : "–"],
    ["Signed by", signers.join(", ") || "–"],
    ["Stake locked", locked > 0n ? <>{qorFromWei(locked, 2)} QOR</> : "–"],
    ["Paid by", t.exit.pool.startsWith("lane:") ? `the ${t.exit.pool.slice(5)} lane` : `main pool v${t.exit.pool}`],
    ["Repaid by the chain", repaid !== undefined ? <>+{Math.round(repaid / 60)} min</> : t.exit.status === "open" ? "not yet" : "–"],
    ["Paid to", <Link key="p" href={`/track/${t.exit.beneficiary}`} className="mono">{short(t.exit.beneficiary, 6, 4)}</Link>],
  ];
  return (
    <dl className="summary">
      {rows.map(([k, v]) => (
        <div key={k}><dt>{k}</dt><dd>{v}</dd></div>
      ))}
    </dl>
  );
}

/** Open another exit by its payment transaction, a batch ("wicketgate-pay 30" or just "30"), or an address. */
function Lookup({ traces }: { traces: ExitTrace[] }) {
  const router = useRouter();
  const [q, setQ] = useState("");
  const [msg, setMsg] = useState<string>();
  const go = () => {
    const v = q.trim();
    if (!v) return;
    const hit = traces.find((x) => x.exit.tx.toLowerCase() === v.toLowerCase());
    if (hit) return router.push(`/follow/${hit.exit.tx}`);
    // any other payment transaction, a pre-confirmed exit's included: its page resolves it
    if (/^0x[0-9a-f]{64}$/i.test(v)) return router.push(`/follow/${v.toLowerCase()}`);
    const m = v.match(/^(?:([a-z0-9-]+)\s*[#\s]\s*)?(\d+)$/i);
    if (m) {
      const id = m[1]?.toLowerCase();
      const b = traces.find((x) => x.batch.index === Number(m[2]) && (!id || x.rollupId === id));
      if (b) return router.push(`/follow/${b.exit.tx}`);
      return setMsg(`No instant exit was paid from batch ${m[2]}${id ? ` of ${id}` : ""}.`);
    }
    const a = parseAddress(v);
    if (a) return router.push(`/track/${a}`);
    setMsg("Enter a payment transaction (0x…), a batch number, or an address.");
  };
  return (
    <form className="lookup" onSubmit={(e) => { e.preventDefault(); go(); }}>
      <label htmlFor="lookup">Follow another exit</label>
      <div className="row">
        <input id="lookup" className="input" value={q} onChange={(e) => { setQ(e.target.value); setMsg(undefined); }} placeholder="Batch, transaction or address" spellCheck={false} />
        <button className="btn" type="submit">Open</button>
      </div>
      {msg && <p className="small" style={{ color: "var(--bad)", margin: 0 }}>{msg}</p>}
      <p className="small muted" style={{ margin: 0 }}>All {traces.length} exits, with their transactions, are on the <Link href="/exits">exits page</Link>.</p>
    </form>
  );
}
