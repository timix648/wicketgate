"use client";

import { Paged } from "../components/Paged";
import Link from "next/link";
import { useAllRollups, useBatchKeyMap, useEvents, useLaneEvents, useMetrics, usePreconfs } from "../lib/queries";
import { deriveExits, type LiveExit } from "../lib/events";
import { POOLS, MAIN_POOLS } from "../lib/config";

const EVENTS_SOURCE = { label: "InstantExit and Settled events: every exit below", href: "#every-exit" };
import { ago, dateTime, duration, num, qorFromWei } from "../lib/format";
import { ErrorBox, Hash, Loading, Pill, Stat, More } from "../components/ui";
import { PreconfTable } from "../components/Preconf";

const median = (xs: number[]) => {
  if (!xs.length) return undefined;
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

export function ExitStatusPill({ x }: { x: LiveExit }) {
  if (x.status === "settled") return <Pill tone="ok" title={x.closedTime && x.time ? `${duration(x.closedTime - x.time)} after the advance` : undefined}>repaid</Pill>;
  if (x.status === "recovered") return <Pill tone="ok">recovered late</Pill>;
  if (x.status === "defaulted") return <Pill tone="bad">defaulted, watchers slashed</Pill>;
  const overdue = Date.now() / 1000 > Number(x.dueBy);
  return overdue ? <Pill tone="bad">overdue</Pill> : <Pill tone="warn" title={`Due by ${dateTime(Number(x.dueBy) * 1000)}`}>awaiting repayment</Pill>;
}

export function Exits() {
  const events = useEvents();
  const metrics = useMetrics();
  const keys = useBatchKeyMap();

  const laneEvents = useLaneEvents();
  const preconf = usePreconfs();
  const { rollups } = useAllRollups();
  const rollupOf = (key: string) => rollups.find((r) => r.rollupKey.toLowerCase() === key.toLowerCase())?.rollupId;
  const exits = events.data ? [...deriveExits(events.data), ...(laneEvents.data ? deriveExits(laneEvents.data) : [])].sort((a, b) => (b.time ?? 0) - (a.time ?? 0)) : [];
  const toMoney = (x: LiveExit) => {
    const b = keys.get(x.batchKey.toLowerCase());
    return b && x.time ? x.time - b.submittedTime : undefined;
  };
  const speeds = exits.map(toMoney).filter((s): s is number => s !== undefined);
  const paid = exits.reduce((s, x) => s + x.amountWei, 0n);
  const fees = exits.reduce((s, x) => s + x.feeWei, 0n);
  const repaid = exits.filter((x) => x.status === "settled" || x.status === "recovered").length;
  const open = exits.filter((x) => x.status === "open").length;
  const defaulted = exits.filter((x) => x.status === "defaulted").length;
  const med = median(speeds);
  const window = 3600;
  const scanned = new Set(POOLS.map((p) => p.version));
  const laneExits = exits.filter((x) => x.pool.startsWith("lane:"));
  const paidBy = (x: LiveExit) => (x.pool.startsWith("lane:") ? `${x.pool.slice(5)} lane` : `main pool v${x.pool}`);
  const earlier = (metrics.data?.exits ?? []).filter((e) => !scanned.has(e.pool));

  return (
    <>
      <div className="page-head">
        <h1>Instant exits</h1>
        <p>Every exit the pools paid early, and whether the chain has paid them back yet.</p>
        <More>
          <p>Each exit was paid before its batch finalised, by Wicketgate&apos;s pool or a permissionless LaneHub lane (the wallet routes each one to the cheapest that can pay), against a batch staked watchers had re-executed and attested with ML-DSA-87. When the batch
          finalises, the chain pays the withdrawal to the exit address and the pool sweeps it back. Read live from ExitPool events.</p>
        </More>
      </div>

      {events.error ? (
        <ErrorBox error={events.error} />
      ) : !events.data ? (
        <Loading lines={4} />
      ) : (
        <>
          <div className="grid stats">
            <Stat label="Instant exits"  value={exits.length} sub={`${qorFromWei(paid, 2)} QOR advanced: ${exits.length - laneExits.length} by Wicketgate's pools (${MAIN_POOLS.map((p) => `v${p.version}`).join(", ")}), ${laneExits.length} by LaneHub lanes`} source={EVENTS_SOURCE} />
            <Stat label="Median, batch to money" value={med !== undefined ? num(med, 0) : "–"} unit="s" sub={`against a ${duration(window)} challenge window`} source={{ label: "exit block time minus the feed's batch time", href: "#every-exit" }} />
            <Stat label="Repaid by the chain" value={`${repaid}/${exits.length}`} sub={`${open} awaiting repayment, ${defaulted} defaulted`} source={EVENTS_SOURCE} />
            <Stat label="Fees earned" value={qorFromWei(fees, 3)} unit="QOR" sub="60% liquidity providers, 30% watchers, 10% keepers (pool v3 and lanes)" source={EVENTS_SOURCE} />
          </div>

          {preconf.exits.length > 0 && (
            <div className="section">
              <div className="section-head">
                <h2 id="pre-confirmed">Paid before the batch</h2>
                <p>{preconf.exits.length} pre-confirmed by two bonded signers, not counted in the figures above</p>
              </div>
              <PreconfTable exits={preconf.exits.slice(0, 10)} rollupOf={rollupOf} />
            </div>
          )}

          <div className="section">
            <div className="section-head">
              <h2 id="every-exit">Every exit</h2>
              <p>Scanned to block {events.data.toBlock.toLocaleString()}</p>
            </div>
            {exits.length === 0 ? (
              <div className="card empty">No instant exits from this pool yet.</div>
            ) : (
              <Paged items={exits} label="exits" initial={20}>{(page) => (
                <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Paid</th>
                      <th>Rollup / batch</th>
                      <th>Beneficiary</th>
                      <th className="num">Amount</th>
                      <th>Batch to money</th>
                      <th>Repayment</th>
                      <th>Exit transaction</th>
                      <th>Paid by</th>
                      <th className="num">Fee</th>
                    </tr>
                  </thead>
                  <tbody>
                    {page.map((x) => {
                      const b = keys.get(x.batchKey.toLowerCase());
                      const s = toMoney(x);
                      return (
                        <tr key={`${x.pool}-${x.id}`}>
                          <td title={x.time ? dateTime(x.time * 1000) : undefined}>{x.time ? ago(x.time * 1000) : "–"}</td>
                          <td>
                            {b ? (
                              <>
                                <Link href={`/r/${b.rollupId}/${b.index}`} className="mono">{b.rollupId}</Link>
                                <span className="muted"> #{b.index}</span>
                              </>
                            ) : (
                              <Hash value={x.batchKey} />
                            )}
                          </td>
                          <td><Link href={`/track/${x.beneficiary}`} className="hash">{x.beneficiary.slice(0, 8)}…{x.beneficiary.slice(-4)}</Link></td>
                          <td className="num" title={`${qorFromWei(x.amountWei - x.feeWei, 4)} QOR paid after the ${qorFromWei(x.feeWei, 4)} QOR fee`}>{qorFromWei(x.amountWei, 3)} QOR</td>
                          <td>
                            {s !== undefined ? (
                              <div className="row" style={{ gap: 8, flexWrap: "nowrap" }}>
                                <div className="bar" style={{ minWidth: 64 }}><span style={{ width: `${Math.max(1, Math.min(100, (s / window) * 100))}%` }} /></div>
                                <span className="small" style={{ minWidth: 48 }}>{duration(s)}</span>
                              </div>
                            ) : <span className="faint">–</span>}
                          </td>
                          <td><ExitStatusPill x={x} /></td>
                          <td><Hash value={x.tx} /></td>
                          <td>{x.pool.startsWith("lane:") ? <Link href="/lanes">{paidBy(x)}</Link> : <span className="muted">{paidBy(x)}</span>}</td>
                          <td className="num">{qorFromWei(x.feeWei, 4)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              )}</Paged>
            )}
            <More label="About these figures">
              <p>Amount is the withdrawal; the beneficiary received it minus the fee (hover for the exact payout). Pool v3.1 adds a fixed 0.08 QOR execution fee per exit for the keeper who settles it; lanes set their own. EVM transaction hashes cannot be looked up on
              explore.qore.network; read them with <code>eth_getTransactionReceipt</code> on the testnet EVM RPC.</p>
            </More>
          </div>
        </>
      )}

      {earlier.length > 0 && (
        <details className="section card">
          <summary><strong>{earlier.length} exits from earlier pool versions</strong> <span className="muted small">(from docs/metrics.json)</span></summary>
          <Paged items={earlier} label="earlier exits" initial={20}>{(page) => (
            <div className="table-wrap" style={{ marginTop: 12 }}>
            <table>
              <thead>
                <tr><th>Pool</th><th>Rollup / batch</th><th className="num">Amount</th><th className="num">Batch to money</th><th>Repaid</th><th>Exit transaction</th></tr>
              </thead>
              <tbody>
                {page.map((e) => (
                  <tr key={e.exitTx}>
                    <td>v{e.pool}</td>
                    <td><span className="mono">{e.rollupId}</span><span className="muted"> #{e.batchIndex}</span></td>
                    <td className="num">{num(e.amountQor, 3)} QOR</td>
                    <td className="num">{e.secondsAfterBatchPosted !== undefined ? duration(e.secondsAfterBatchPosted) : "–"}</td>
                    <td>{e.repaid ? <Pill tone="ok">repaid</Pill> : <Pill tone="warn">open</Pill>}</td>
                    <td><Hash value={e.exitTx} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          )}</Paged>
        </details>
      )}
    </>
  );
}
