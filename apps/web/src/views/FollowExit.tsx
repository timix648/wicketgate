"use client";
// Follow an exit: one real withdrawal, step by step, from the batch landing to the chain repaying the pool.
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useAllRollups, useEvents, useLaneEvents } from "../lib/queries";
import { buildTraces, featured, offset } from "../lib/trace";
import { dateTime, qorFromWei, short } from "../lib/format";
import { ErrorBox, Hash, Loading } from "../components/ui";
import { ExitTimeline } from "../components/ExitTimeline";

export function useTraces() {
  const events = useEvents();
  const lanes = useLaneEvents();
  const { rollups, error } = useAllRollups();
  const traces = events.data && rollups.length ? buildTraces([events.data, lanes.data], rollups) : [];
  return { traces, loading: !events.data || !rollups.length, error: events.error ?? error };
}

export function FollowExit() {
  const { tx } = useParams<{ tx?: string }>() ?? {};
  const router = useRouter();
  const { traces, loading, error } = useTraces();
  const t = tx ? traces.find((x) => x.exit.tx.toLowerCase() === tx.toLowerCase()) : featured(traces);

  return (
    <>
      <div className="page-head">
        <h1>Follow an exit</h1>
        <p>One real withdrawal, from the batch landing on QoreChain to money in the user&apos;s wallet. Each step is a transaction.</p>
      </div>
      {error ? (
        <ErrorBox error={error} />
      ) : loading ? (
        <Loading lines={5} />
      ) : !t ? (
        <p className="muted">{tx ? <>No instant exit with transaction <code>{short(tx, 10, 6)}</code> was found. <Link href="/follow">Show the latest one →</Link></> : "No instant exits yet."}</p>
      ) : (
        <div className="follow">
          <div>
            <h2 className="follow-title">
              {qorFromWei(t.exit.amountWei, 3)} QOR out of {t.rollupId}, paid {offset(t.start, t.exit.time).slice(1)} after its batch landed.
            </h2>
            <p className="muted small">{dateTime(t.start * 1000)} (times below in UTC, then counted from the batch)</p>
            <ExitTimeline trace={t} />
          </div>
          <aside className="follow-side">
            <dl className="kv">
              <dt>Rollup, batch</dt><dd><Link href={`/r/${t.rollupId}/${t.batch.index}`}>{t.rollupId} #{t.batch.index}</Link></dd>
              <dt>Paid to</dt><dd><Link href={`/track/${t.exit.beneficiary}`} className="hash">{short(t.exit.beneficiary, 6, 4)}</Link></dd>
              <dt>Fee</dt><dd>{qorFromWei(t.exit.feeWei, 4)} QOR</dd>
              <dt>Paid by</dt><dd>{t.exit.pool.startsWith("lane:") ? `the ${t.exit.pool.slice(5)} lane` : `main pool v${t.exit.pool}`}</dd>
              <dt>Payment</dt><dd><Hash value={t.exit.tx} /></dd>
            </dl>
            <label className="small muted" htmlFor="pick">Another exit</label>
            <select id="pick" className="input" value={t.exit.tx} onChange={(e) => router.push(`/follow/${e.target.value}`)}>
              {traces.slice(0, 80).map((x) => (
                <option key={`${x.exit.poolAddress}-${x.exit.id}`} value={x.exit.tx}>
                  {qorFromWei(x.exit.amountWei, 2)} QOR, {x.rollupId} #{x.batch.index}, {x.exit.time ? dateTime(x.exit.time * 1000) : ""}
                </option>
              ))}
            </select>
            <p className="small muted">Every exit: <Link href="/exits">the full list →</Link></p>
          </aside>
        </div>
      )}
    </>
  );
}
