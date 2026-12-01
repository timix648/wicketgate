"use client";

import { Paged } from "../components/Paged";
import Link from "next/link";
import type { PreconfExit } from "../lib/preconf";
import { ago, dateTime, qorFromWei, short } from "../lib/format";
import { Hash, Pill } from "./ui";

export function PreconfPill({ x }: { x: PreconfExit }) {
  if (x.status === "settled") return <Pill tone="ok">repaid</Pill>;
  if (x.status === "defaulted")
    return <Pill tone="warn" title="The chain did not repay the pool before the deadline, so the two signers' bonds did. The user had already been paid; the pool lost nothing.">repaid from the signers&apos; bonds</Pill>;
  if (x.deadline * 1000 < Date.now())
    return <Pill tone="warn" title={`The deadline passed at ${dateTime(x.deadline * 1000)}; the pool can now take this exit from the signers' bonds. The user was paid either way.`}>past deadline, owed by the bonds</Pill>;
  return <Pill tone="warn" title={`The chain has until ${dateTime(x.deadline * 1000)}; after that the signers' bonds repay the pool`}>awaiting repayment</Pill>;
}

/** The pre-confirmed exits, on the exits page. */
export function PreconfTable({ exits, rollupOf }: { exits: PreconfExit[]; rollupOf: (key: string) => string | undefined }) {
  return (
    <Paged items={exits} label="pre-confirmed exits" initial={20}>{(page) => (
      <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Paid</th>
            <th>Rollup / inbox entry</th>
            <th>Beneficiary</th>
            <th className="num">Amount</th>
            <th>Repayment</th>
            <th>Exit transaction</th>
          </tr>
        </thead>
        <tbody>
          {page.map((x) => {
            const id = rollupOf(x.rollupKey);
            return (
              <tr key={`${x.pool}-${x.id}`}>
                <td title={x.time ? dateTime(x.time * 1000) : undefined}>{x.time ? ago(x.time * 1000) : "–"}</td>
                <td>{id ? <Link href={`/r/${id}`} className="mono">{id}</Link> : <Hash value={x.rollupKey} />} <span className="muted">entry {x.inboxIndex}</span></td>
                <td><Link href={`/track/${x.beneficiary}`} className="hash">{short(x.beneficiary, 8, 4)}</Link></td>
                <td className="num">{qorFromWei(x.amountWei, 3)} QOR</td>
                <td><PreconfPill x={x} /></td>
                <td><Link href={`/follow/${x.tx}`} className="hash">{short(x.tx, 8, 6)}</Link></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
    )}</Paged>
  );
}

/** One pre-confirmed exit step by step, on the follow and track pages. */
export function PreconfSteps({ x, rollupId }: { x: PreconfExit; rollupId?: string }) {
  const done = x.status === "settled";
  return (
    <ol className="timeline">
      <li className="step done">
        <span className="dot" aria-hidden="true" />
        <div>
          <div className="step-title">Withdrawal posted to the rollup inbox</div>
          <div className="small muted">{rollupId ?? "rollup"} inbox entry {x.inboxIndex}, to exit address <Hash value={x.exitAddr} /></div>
        </div>
      </li>
      <li className="step done">
        <span className="dot" aria-hidden="true" />
        <div>
          <div className="step-title">Two bonded pre-confirmers signed for it, before any batch</div>
          <div className="small muted">ML-DSA-87, verified by the pool contract: <Hash value={x.signers[0]} /> <Hash value={x.signers[1]} /></div>
        </div>
      </li>
      <li className="step done">
        <span className="dot" aria-hidden="true" />
        <div>
          <div className="step-title">{qorFromWei(x.paidWei, 4)} QOR paid to the user</div>
          <div className="small muted">
            {x.time ? `${dateTime(x.time * 1000)}, ` : ""}block {Number(x.block).toLocaleString("en-US")}, transaction <Hash value={x.tx} />
          </div>
        </div>
      </li>
      <li className={`step ${done ? "done" : x.status === "defaulted" ? "bad" : "wait"}`}>
        <span className="dot" aria-hidden="true" />
        <div>
          <div className="step-title">
            {done ? "The chain repaid the pool" : x.status === "defaulted" ? "Not repaid in time: the signers' bonds repaid the pool" : "Pool repayment"}
          </div>
          <div className="small muted">
            {x.closedTx ? <>Transaction <Hash value={x.closedTx} /></> : <>Due by {dateTime(x.deadline * 1000)}; if the chain has not paid by then, the signers&apos; bonds do.</>}
          </div>
        </div>
      </li>
    </ol>
  );
}
