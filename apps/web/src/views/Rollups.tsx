"use client";
import type { ReactNode } from "react";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { batchState, isCaught, isWrong } from "../lib/feed";
import { useAllRollups, useRollup } from "../lib/queries";
import { feedFile } from "../lib/config";
import { ago, dateTime, duration, qorFromUqor } from "../lib/format";
import { BatchPill, ErrorBox, Hash, Loading, Pill, Stat, More } from "../components/ui";
import { BatchStrip, StripLegend } from "../components/BatchStrip";
import { RollupTable } from "../components/RollupTable";

/** What happened, for a wrong batch the chain let through (README: "The one batch that got through"). */
const KNOWN_INCIDENTS: Record<string, ReactNode> = {
  "wicketgate-pay:12": (
    <>
      Batch 12 (19 Nov): its posts were wrapped in authz <code>MsgExec</code>, which QoreChain&apos;s reader could not see, so no watcher on any
      team could challenge it in time. QoreChain fixed the reader the same day (RDK 0.9.1); our two readers handle every wrapper since, and the
      same attack on this rollup was rejected 2 blocks after it landed on 26 Nov.{" "}
      <a href="https://github.com/timix648/wicketgate#the-one-batch-that-got-through" target="_blank" rel="noreferrer">The full story ↗</a>
    </>
  ),
};

export function RollupList() {
  const { rollups, isLoading, error } = useAllRollups();
  return (
    <>
      <div className="page-head">
        <div className="eyebrow">Network</div>
        <h1>Rollups</h1>
        <p>Every rollup on QoreChain, rebuilt and re-checked by our watchers.</p>
        <More>
          <p>Every <code>qledger-v1</code> rollup on the chain, found by the watcher without being told about it and rebuilt from main-chain data
          alone. A rollup with an exit lane can be left through the pool in seconds.</p>
        </More>
      </div>
      <div className="section-head"><span /><StripLegend /></div>
      {error ? (
        <ErrorBox error={error} />
      ) : isLoading && !rollups.length ? (
        <Loading />
      ) : (
        <RollupTable rollups={rollups} />
      )}
    </>
  );
}

export function RollupDetail() {
  const { rollupId } = useParams<{ rollupId: string }>();
  const router = useRouter();
  const { data: r, error, isLoading } = useRollup(rollupId);

  if (error) return <><Crumbs id={rollupId} /><ErrorBox error={error} /></>;
  if (isLoading || !r) return <><Crumbs id={rollupId} /><Loading lines={5} /></>;

  const withdrawals = r.batches.flatMap((b) => b.withdrawals ?? []);
  const totalOut = withdrawals.reduce((s, w) => s + Number(w.amountUqor), 0);
  const confirmed = r.batches.filter((b) => b.pool?.confirmed).length;
  const bad = r.batches.filter(isWrong);
  const caught = r.batches.filter(isCaught);
  const pending = r.inbox.head - r.inbox.consumed;
  const feedSource = { label: `watcher feed: ${r.rollupId}.json`, href: feedFile(`${r.rollupId}.json`) };

  return (
    <>
      <Crumbs id={rollupId} />
      <div className="page-head under-crumbs">
        <div className="row">
          <h1 className="mono" style={{ fontSize: 24 }}>{r.rollupId}</h1>
          {r.lane?.enabled ? <Pill tone="info">Exit lane open</Pill> : <Pill tone="muted">Watched only</Pill>}
        </div>
        <p>
          Rollup key <Hash value={r.rollupKey} /> · feed updated {ago(r.updatedAt)} by a watcher in <code>{r.mode}</code> mode
        </p>
      </div>

      {bad.length > 0 && (
        <div className="banner bad" style={{ marginBottom: 16 }}>
          <div>
            <strong>{bad.length === 1 ? "One batch does not match its re-execution" : `${bad.length} batches do not match their re-execution`}</strong>
            <span className="small">
              {bad.map((b, i) => (
                <span key={b.index}>
                  {i > 0 && ", "}
                  <Link href={`/r/${r.rollupId}/${b.index}`}>batch {b.index}</Link>
                  {b.reason && <> ({b.reason})</>}
                </span>
              ))}
              . The pool never advances against a batch the watchers did not confirm.
            </span>
            {bad.some((b) => KNOWN_INCIDENTS[`${r.rollupId}:${b.index}`]) && (
              <span className="small" style={{ display: "block", marginTop: 6 }}>
                {bad.map((b) => KNOWN_INCIDENTS[`${r.rollupId}:${b.index}`]).filter(Boolean).map((n, i) => <span key={i}>{n}</span>)}
              </span>
            )}
          </div>
        </div>
      )}

      {caught.length > 0 && (
        <div className="banner ok" style={{ marginBottom: 16 }}>
          <div>
            <strong>
              Caught: {caught.length === 1 ? "batch " : "batches "}
              {caught.map((b, i) => (
                <span key={b.index}>
                  {i > 0 && (i === caught.length - 1 ? " and " : ", ")}
                  <Link href={`/r/${r.rollupId}/${b.index}`}>{b.index}</Link>
                </span>
              ))}{" "}
              {caught.length === 1 ? "was rejected by a fraud proof" : "were rejected by fraud proofs"}
            </strong>
            <span className="small">
              A wrong batch was posted and thrown out by the chain, as it should be. <Link href="/fraud">Who sent the proof, and how fast →</Link>
            </span>
          </div>
        </div>
      )}

      <div className="grid stats">
        <Stat
          label="Batches"
          value={r.batches.length}
          sub={<>{r.batches.length - bad.length - caught.length} match their re-execution{caught.length > 0 && <>, {caught.length} caught</>}</>}
          source={feedSource}
        />
        <Stat label="Confirmed for the pool" value={confirmed} sub={r.lane?.enabled ? `quorum of ${r.lane.quorum} watchers` : "no exit lane"} source={feedSource} />
        <Stat label="Withdrawals" value={withdrawals.length} sub={`${qorFromUqor(totalOut)} QOR in total`} source={feedSource} />
        <Stat label="Inbox" value={r.inbox.consumed} unit={`/ ${r.inbox.head}`} sub={pending ? `${pending} post${pending === 1 ? "" : "s"} waiting to be batched` : "nothing waiting"} source={feedSource} />
      </div>

      {!r.lane?.enabled && (
        <p className="small muted" style={{ marginTop: 16 }}>
          No exit lane for this rollup yet. Anyone can open one, without asking us: <Link href="/lanes">how lanes work →</Link>
        </p>
      )}

      {r.lane?.enabled && (
        <div className="section card">
          <h2 className="h3-size">Exit lane terms</h2>
          <dl className="kv">
            <dt>Challenge window</dt><dd>{duration(r.lane.windowSecs)} plus {duration(r.lane.graceSecs)} grace</dd>
            <dt>Fee</dt><dd>{r.lane.feeBps / 100}% of each exit (70% to liquidity providers, 30% to the confirming watchers)</dd>
            <dt>Watchers to confirm</dt><dd>{r.lane.quorum}; one dissenting watcher freezes payouts on that batch</dd>
            <dt>Stake locked per watcher</dt><dd>up to {r.lane.lockPerWatcherQor} QOR per batch, which caps what the pool will advance</dd>
          </dl>
        </div>
      )}

      <div className="section">
        <div className="section-head">
          <h2>Batches</h2>
          <StripLegend />
        </div>
        <div className="card" style={{ marginBottom: 12 }}>
          <BatchStrip rollup={r} max={240} />
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th className="num">#</th>
                <th>Submitted</th>
                <th>Inbox</th>
                <th className="num">Withdrawals</th>
                <th>Verdict</th>
                <th>Signature</th>
                <th>Pool</th>
              </tr>
            </thead>
            <tbody>
              {[...r.batches].reverse().map((b) => {
                const to = `/r/${r.rollupId}/${b.index}`;
                const total = (b.withdrawals ?? []).reduce((s, w) => s + Number(w.amountUqor), 0);
                return (
                  <tr key={b.index} className="link" onClick={() => router.push(to)}>
                    <td className="num"><Link href={to} onClick={(e) => e.stopPropagation()}>{b.index}</Link></td>
                    <td title={ago(b.submittedTime * 1000)}>{dateTime(b.submittedTime * 1000)}</td>
                    <td className="muted">{b.inboxStart}–{b.inboxEnd}</td>
                    <td className="num">{b.withdrawals?.length ? `${b.withdrawals.length} · ${qorFromUqor(total)} QOR` : <span className="faint">0</span>}</td>
                    <td><BatchPill state={batchState(b)} /></td>
                    <td>{b.submission?.pqVerified ? <Pill tone="ok">ML-DSA-87</Pill> : <Pill tone="muted">{b.submission?.tier ?? "unknown"}</Pill>}</td>
                    <td>
                      {b.pool?.contested ? <Pill tone="bad">contested</Pill> : b.pool?.confirmed ? `${b.pool.watchers.length} watchers · ${b.pool.coverQor} QOR cover` : <span className="faint">–</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}

function Crumbs({ id }: { id?: string }) {
  return (
    <div className="crumbs">
      <Link href="/r">Rollups</Link> / <span className="mono">{id}</span>
    </div>
  );
}
