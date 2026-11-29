// Pre-confirmed exits: PreconfPool pays a withdrawal before any batch contains it, once two bonded
// pre-confirmers have signed for it. They are a different thing from ExitPool's exits (no batch yet,
// no watcher quorum, bonds instead of locked stake), so they are read and shown on their own.
import type { Address, Hex } from "viem";
import current from "../../../../deployments/preconf.json";
import first from "../../../../deployments/preconf-v0.json";
import { eventTime, type EventLog } from "./events";
import type { PoolDeployment } from "./config";

/** The live PreconfPool and the one it replaced, so its exits stay visible. */
export const PRECONF_POOLS: PoolDeployment[] = [current, first].map((d, i) => ({
  version: `preconf:${i === 0 ? "live" : "v0"}`,
  pool: d.pool as Address,
  registry: d.pool as Address, // it has no registry: the pool holds the signers' bonds itself
  fromBlock: BigInt(d.block),
  live: i === 0,
  kind: "preconf" as const,
}));

export interface PreconfExit {
  id: Hex;
  pool: Address;
  rollupKey: Hex;
  inboxIndex: number;
  beneficiary: Address;
  exitAddr: Address;
  amountWei: bigint;
  paidWei: bigint;
  signers: [Address, Address];
  deadline: number;
  tx: Hex;
  block: bigint;
  time?: number;
  status: "open" | "settled" | "defaulted";
  closedTx?: Hex;
  closedTime?: number;
}

/** Newest first. */
export function derivePreconfs(log: EventLog): PreconfExit[] {
  const exits = new Map<string, PreconfExit>();
  for (const e of log.events) {
    const key = `${e.address.toLowerCase()}:${e.args.id}`;
    if (e.name === "Preconfirmed") {
      exits.set(key, {
        id: e.args.id,
        pool: e.address,
        rollupKey: e.args.rollupKey,
        inboxIndex: Number(e.args.inboxIndex),
        beneficiary: e.args.beneficiary,
        exitAddr: e.args.exitAddr,
        amountWei: e.args.amountWei,
        paidWei: e.args.paidWei,
        signers: [e.args.signerA, e.args.signerB],
        deadline: Number(e.args.deadline),
        tx: e.tx,
        block: e.block,
        time: eventTime(log, e),
        status: "open",
      });
    } else if (e.name === "Settled" || e.name === "Defaulted") {
      const x = exits.get(key);
      if (!x) continue;
      x.status = e.name === "Settled" ? "settled" : "defaulted";
      x.closedTx = e.tx;
      x.closedTime = eventTime(log, e);
    }
  }
  return [...exits.values()].reverse();
}
