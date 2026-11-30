"use client";

import { Paged } from "../components/Paged";
import { useQuery } from "@tanstack/react-query";
import { repoFile } from "../lib/config";
import { Hash, Loading, Pill, Stat, More } from "../components/ui";

/** The staged forgery on our own rollup (PROOF.md, 26 Nov 2026): rejected 2 blocks, 3 s after it landed. */
/** The organiser's first staged forgery at Workshop 4 (PROOF.md, 27 Nov), rejected by Wicketgate 6 in the next block. */
const FASTEST = {
  wrongBatch: "9B3745AD2FA3E7168FD171FD1024FB0467265C30F54728B4153BEBF40CCE6137",
  upheld: "E5CA77A792210EA7D5D8F75457D122A3C01572035ADC32B1E63631AA133A8FA9",
  heights: [10_864_875, 10_864_876] as const,
};

interface FraudRow {
  time: string;
  rollupId: string;
  batch: number;
  challenger: string;
  ours: string | null;
  slashedUqor: string;
  rewardUqor: string;
  tx: string;
  /** When the API carries them: the bad batch's own time and height, and the height the fraud proof was upheld at. */
  badBatchTime?: string;
  badBatchHeight?: number;
  height?: number;
  secondsToReject?: number;
}

/** Seconds and blocks from the bad batch to its rejection, when the row carries both ends. */
function rejectedAfter(x: FraudRow): { secs?: number; blocks?: number } {
  const secs = x.secondsToReject ?? (x.badBatchTime ? Math.round((Date.parse(x.time) - Date.parse(x.badBatchTime)) / 1000) : undefined);
  const blocks = x.height && x.badBatchHeight ? x.height - x.badBatchHeight : undefined;
  return { secs, blocks };
}

const qor = (uqor: string | bigint) => (Number(uqor) / 1e6).toLocaleString();

/** Every fraud QoreChain has upheld, on every rollup, and who caught it: read live from the chain's rdk_fraud_upheld events. */
export function FraudLedger() {
  const q = useQuery({
    queryKey: ["frauds"],
    queryFn: async () => {
      const r = await fetch("/api/frauds");
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    },
    staleTime: 5 * 60_000,
  });
  const d = q.data;
  const rows: FraudRow[] = d?.rows ?? [];
  const timed = rows.some((x) => rejectedAfter(x).secs !== undefined);
  const src = { label: "rdk_fraud_upheld events, every rollup", href: "#every-fraud" };

  return (
    <>
      <div className="section card lead">
        <div className="row" style={{ gap: 8, marginBottom: 6 }}>
          <Pill tone="ok">Fastest catch</Pill>
          <span className="small muted">27 Nov 2026 · the organiser&apos;s rollup <span className="mono">qday-w4-zvtdw</span>, batch 1</span>
        </div>
        <h2 style={{ marginBottom: 6 }}>Rejected one block after it landed: the organiser&apos;s own staged forgery</h2>
        <p className="small" style={{ margin: 0, maxWidth: 900 }}>QoreChain posted three forged batches at its Workshop 4; our watchers caught every one in the next block.</p>
        <More label="What happened">
          <p>During Workshop 4, QoreChain submitted three batches with wrong state roots to its own rollup. Wicketgate 6, the team watcher that runs
          on a second server, sent the fraud proof against the first two, and Wicketgate 2 against the third; the chain rejected each in the block after it landed and
          slashed the bonds. On our own rollup, a staged forgery (wicketgate-pay batch 39, 26 Nov) was rejected 2 blocks after it landed.</p>
        </More>
        <div className="row small" style={{ gap: 14, marginTop: 10 }}>
          <span>wrong batch <Hash value={FASTEST.wrongBatch} tx /> at {FASTEST.heights[0].toLocaleString()}</span>
          <span>fraud upheld <Hash value={FASTEST.upheld} tx /> at {FASTEST.heights[1].toLocaleString()}</span>
          <a href={repoFile("PROOF.md")} target="_blank" rel="noreferrer">PROOF.md, 27 Nov ↗</a>
        </div>
      </div>

      <div className="section">
        <div className="section-head">
          <h2 id="every-fraud">Every fraud on QoreChain testnet, and who caught it</h2>
          <p>The chain&apos;s own <code>rdk_fraud_upheld</code> events, on every rollup, read live</p>
        </div>
        {q.isLoading && <Loading lines={3} />}
        {q.error && <div className="card error-box">Could not read the chain: {String(q.error)}</div>}
        {d && (
          <>
            <div className="grid stats">
              <Stat label="Fraud proofs the chain upheld" value={d.total} sub={`on ${d.rollupsScanned} rollups`} source={src} />
              <Stat label="Sent by Wicketgate's watchers" value={<>{d.byWicketgate}<small>/ {d.total}</small></>} source={src} />
              <Stat
                label="On other teams' rollups"
                value={<>{d.onOtherTeamsRollups.byWicketgate}<small>/ {d.onOtherTeamsRollups.total}</small></>}
                sub={`caught by us, on ${d.onOtherTeamsRollups.rollups.length} rollups`}
                source={src}
              />
              <Stat label="Paid to our watchers by the chain" value={qor(d.onOtherTeamsRollups.rewardsToWicketgateUqor ?? d.rewardsToWicketgateUqor)} unit="QOR" sub="half of each slashed bond, on other teams' rollups" source={src} />
            </div>
            <Paged items={rows} label="fraud proofs" initial={20}>{(page) => (
              <div className="table-wrap" style={{ marginTop: 10 }}>
              <table>
                <thead>
                  <tr>
                    <th>When (UTC)</th>
                    <th>Rollup / batch</th>
                    <th>Caught by</th>
                    <th className="num" title="From the bad batch landing to the chain upholding the fraud proof">Rejected after</th>
                    <th className="num">Liar slashed</th>
                    <th>Fraud upheld</th>
                  </tr>
                </thead>
                <tbody>
                  {page.map((x) => {
                    const r = rejectedAfter(x);
                    return (
                      <tr key={x.tx}>
                        <td className="muted">{x.time.replace("T", " ").slice(0, 16)}</td>
                        <td><span className="mono">{x.rollupId}</span> <span className="muted">#{x.batch}</span></td>
                        <td>{x.ours ? <Pill tone="ok">{x.ours}</Pill> : <Hash value={x.challenger} />}</td>
                        <td className="num">
                          {r.secs !== undefined ? (
                            <>{r.secs.toLocaleString()} s{r.blocks !== undefined && <span className="muted"> · {r.blocks} {r.blocks === 1 ? "block" : "blocks"}</span>}</>
                          ) : (
                            <span className="faint" title="The API does not carry the bad batch's time for this row yet">–</span>
                          )}
                        </td>
                        <td className="num">{qor(x.slashedUqor)} QOR</td>
                        <td><Hash value={x.tx} tx /></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            )}</Paged>
            <p className="small muted">
              Checked {String(d.checkedAt).replace("T", " ").slice(0, 16)} UTC across every rollup on the chain. Wicketgate&apos;s watchers find every
              qledger-v1 rollup by themselves; nobody asks them to watch.
              {!timed && " Time to rejection appears per row once the feed carries each bad batch's own time."}
            </p>
          </>
        )}
      </div>
    </>
  );
}
