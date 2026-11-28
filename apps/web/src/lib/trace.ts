// One instant exit, followed from the batch landing on QoreChain to the chain repaying the pool. Every
// step is a real transaction read from the pool and registry events (or, for the batch itself, from the
// watcher feed), so the page can link each one.
import type { Address, Hex } from "viem";
import { deriveExits, eventTime, type EventLog, type LiveExit } from "./events";
import type { Batch, RollupFeed } from "./feed";

export interface TraceSigner {
  watcher: Address;
  tx: Hex;
  block: bigint;
  time?: number;
  /** This signature completed the quorum: the pool may pay against the batch from here on. */
  confirms: boolean;
}

export interface ExitTrace {
  exit: LiveExit;
  rollupId: string;
  batch: Batch;
  /** When the batch landed (unix seconds); every offset is measured from here. */
  start: number;
  signers: TraceSigner[];
  /** Stake locked behind this payment, per watcher (same transaction as the payment). */
  locks: { watcher: Address; amountWei: bigint }[];
}

const num = (v: unknown) => Number(typeof v === "bigint" ? v : BigInt(String(v)));

/** Every exit that can be traced back to a batch in the feed, newest first. */
export function buildTraces(logs: (EventLog | undefined)[], rollups: RollupFeed[]): ExitTrace[] {
  const byKey = new Map<string, { rollup: RollupFeed; batch: Batch }>();
  for (const r of rollups) for (const b of r.batches) if (b.pool?.batchKey) byKey.set(b.pool.batchKey.toLowerCase(), { rollup: r, batch: b });
  const out: ExitTrace[] = [];
  for (const log of logs) {
    if (!log) continue;
    for (const exit of deriveExits(log)) {
      const hit = byKey.get(exit.batchKey.toLowerCase());
      if (!hit) continue;
      const { rollup, batch } = hit;
      const pool = exit.poolAddress.toLowerCase();
      const rk = rollup.rollupKey.toLowerCase();
      const mine = log.events
        .filter((e) => e.address.toLowerCase() === pool && String(e.args.rollupKey ?? "").toLowerCase() === rk && e.args.batchIndex !== undefined && num(e.args.batchIndex) === batch.index)
        .sort((a, b) => (a.block === b.block ? a.logIndex - b.logIndex : a.block < b.block ? -1 : 1));
      const confirmTx = mine.find((e) => e.name === "BatchConfirmed")?.tx;
      const signers: TraceSigner[] = [];
      for (const e of mine) {
        if (e.name !== "Attested" || signers.some((s) => s.watcher.toLowerCase() === String(e.args.watcher).toLowerCase())) continue;
        signers.push({ watcher: e.args.watcher, tx: e.tx, block: e.block, time: eventTime(log, e), confirms: e.tx === confirmTx });
      }
      const locks = log.events.filter((e) => e.name === "Locked" && e.tx === exit.tx).map((e) => ({ watcher: e.args.watcher as Address, amountWei: BigInt(e.args.amount) }));
      out.push({ exit, rollupId: rollup.rollupId, batch, start: batch.submittedTime, signers, locks });
    }
  }
  return out.sort((a, b) => (b.exit.time ?? 0) - (a.exit.time ?? 0));
}

/** Seconds from the batch landing to a step, as "+21 s", "+3 min", "+1 h 5 min". */
export function offset(start: number, t?: number): string {
  if (t === undefined) return "";
  const s = Math.max(0, Math.round(t - start));
  if (s < 120) return `+${s} s`;
  if (s < 3600) return `+${Math.round(s / 60)} min`;
  const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60);
  return m ? `+${h} h ${m} min` : `+${h} h`;
}

/** The exit worth showing first: the newest one whose whole story is on chain (two signatures, paid, repaid). */
export const featured = (traces: ExitTrace[]) =>
  traces.find((t) => t.signers.length >= 2 && t.exit.status === "settled" && t.exit.time) ?? traces[0];
