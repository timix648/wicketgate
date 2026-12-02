// Every ExitPool and WatcherRegistry event since the pool was deployed, read in 10,000-block
// chunks (the RPC's limit) and then topped up incrementally. Read-only.
import { parseEventLogs, type Abi, type Address, type Hex, type Log } from "viem";
import poolAbiJson from "@wicketgate/core/abi/ExitPool.json";
import registryAbiJson from "@wicketgate/core/abi/WatcherRegistry.json";
import preconfAbiJson from "@wicketgate/core/abi/PreconfPool.json";
import { client } from "./chain";
import { CONTRACTS, LOG_RANGE, MAIN_POOLS, NET, poolOf, type PoolDeployment } from "./config";

// logs are matched by topic, so same-named events of different contracts do not mix
const abi = [...(poolAbiJson as Abi), ...(registryAbiJson as Abi), ...(preconfAbiJson as Abi)] as Abi;

export interface ChainEvent {
  name: string;
  address: Address;
  args: Record<string, any>;
  block: bigint;
  logIndex: number;
  tx: Hex;
}

export interface EventLog {
  events: ChainEvent[];
  /** Last block included in the scan. */
  toBlock: bigint;
  /** Unix seconds of blocks we have looked up, for timestamps. */
  blockTimes: Record<string, number>;
}

/** One 10,000-block (or smaller) query per chunk, for every pool deployment whose range covers it. */
async function getLogsRange(from: bigint, to: bigint, pools: PoolDeployment[] = MAIN_POOLS): Promise<ChainEvent[]> {
  const chunks: [bigint, bigint, Address[]][] = [];
  for (const p of pools) {
    const start = p.fromBlock > from ? p.fromBlock : from;
    for (let f = start; f <= to; f += LOG_RANGE) chunks.push([f, f + LOG_RANGE - 1n < to ? f + LOG_RANGE - 1n : to, [...new Set([p.pool, p.registry])]]);
  }
  const out: ChainEvent[] = [];
  let next = 0;
  async function worker() {
    while (next < chunks.length) {
      const [f, t, address] = chunks[next++];
      const logs = (await client.request({
        method: "eth_getLogs",
        params: [{ address, fromBlock: `0x${f.toString(16)}`, toBlock: `0x${t.toString(16)}` }],
      })) as Log[];
      for (const l of parseEventLogs({ abi, logs, strict: false })) {
        out.push({
          name: l.eventName as string,
          address: l.address,
          args: (l.args ?? {}) as Record<string, any>,
          block: l.blockNumber!,
          logIndex: l.logIndex!,
          tx: l.transactionHash!,
        });
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(6, chunks.length) }, worker));
  return out;
}

/** Block timestamps via JSON-RPC batches of 50 (one request each), far faster than one call per block. */
async function blockTimes(blocks: bigint[], known: Record<string, number>) {
  const missing = [...new Set(blocks.map(String))].filter((b) => known[b] === undefined);
  const out = { ...known };
  const batches: string[][] = [];
  for (let i = 0; i < missing.length; i += 50) batches.push(missing.slice(i, i + 50));
  await Promise.all(
    batches.map(async (group) => {
      // a stalled connection must never hold the page (or the server's snapshot) forever: 20 s, then one retry
      const ask = () => fetch(NET.evmRpc, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(group.map((b, id) => ({ jsonrpc: "2.0", id, method: "eth_getBlockByNumber", params: [`0x${BigInt(b).toString(16)}`, false] }))),
        signal: AbortSignal.timeout(20_000),
      });
      const res = await ask().catch(ask);
      if (!res.ok) throw new Error(`block lookup failed: HTTP ${res.status}`);
      const replies = (await res.json()) as { id: number; result?: { timestamp: string } }[];
      for (const r of replies) if (r.result) out[group[r.id]] = Number(BigInt(r.result.timestamp));
    }),
  );
  return out;
}

/** Full scan the first time, then only the blocks after `prev.toBlock`. */
export async function fetchEvents(prev?: EventLog, pools: PoolDeployment[] = MAIN_POOLS): Promise<EventLog> {
  const head = await client.getBlockNumber();
  const from = prev ? prev.toBlock + 1n : pools.reduce((m, p) => (p.fromBlock < m ? p.fromBlock : m), pools[0].fromBlock);
  if (prev && from > head) return prev;
  const fresh = await getLogsRange(from, head, pools);
  const events = [...(prev?.events ?? []), ...fresh].sort((a, b) => (a.block === b.block ? a.logIndex - b.logIndex : a.block < b.block ? -1 : 1));
  const times = await blockTimes(fresh.map((e) => e.block), prev?.blockTimes ?? {});
  return { events, toBlock: head, blockTimes: times };
}

export const eventTime = (log: EventLog, e: ChainEvent) => log.blockTimes[String(e.block)];

// ---------- the server's snapshot (GET /api/events) ----------
// The full scan since deployment is dozens of 10,000-block eth_getLogs calls plus timestamp lookups:
// done once on the server and kept current there, so a first visit loads one snapshot and the browser
// only reads the blocks after it. If the route fails, the browser scans by itself as before.

/** JSON with bigints kept (event args carry uint256 values). */
export const eventsToJson = (log: EventLog) =>
  JSON.stringify(log, (_k, v) => (typeof v === "bigint" ? { $b: v.toString() } : v));
export const eventsFromJson = (text: string): EventLog =>
  JSON.parse(text, (_k, v) => (v && typeof v === "object" && typeof v.$b === "string" && Object.keys(v).length === 1 ? BigInt(v.$b) : v));

export type EventSet = "main" | "lanes" | "preconf";

/** Events for the page: the server's snapshot first (then only new blocks), or a full scan if it is unavailable. */
export async function fetchEventsFast(prev: EventLog | undefined, set: EventSet, pools: PoolDeployment[]): Promise<EventLog> {
  if (!prev) {
    try {
      // the snapshot normally answers in well under a second; if it does not, scan from the browser instead.
      // Shown at once, even if a little behind: the next refetch reads only the blocks after it.
      const r = await fetch(`/api/events?set=${set}`, { signal: AbortSignal.timeout(45_000) });
      if (r.ok) return eventsFromJson(await r.text());
    } catch {}
  }
  return fetchEvents(prev, pools);
}

// ---------- derived views ----------

export type ExitStatus = "open" | "settled" | "recovered" | "defaulted";

export interface LiveExit {
  id: Hex;
  batchKey: Hex;
  beneficiary: Address;
  exitAddr: Address;
  amountWei: bigint;
  feeWei: bigint;
  dueBy: bigint;
  tx: Hex;
  block: bigint;
  time?: number;
  /** The pool deployment that paid it, e.g. "3.1", and its contract. */
  pool: string;
  poolAddress: Address;
  status: ExitStatus;
  closedTx?: Hex;
  closedBlock?: bigint;
  closedTime?: number;
  receivedWei?: bigint;
}

export function deriveExits(log: EventLog): LiveExit[] {
  const exits = new Map<string, LiveExit>();
  for (const e of log.events) {
    // Advance ids are only unique within one pool, so key by pool too.
    const key = `${e.address.toLowerCase()}:${e.args.id}`;
    if (e.name === "InstantExit") {
      exits.set(key, {
        id: e.args.id,
        batchKey: e.args.batchKey,
        beneficiary: e.args.beneficiary,
        exitAddr: e.args.exitAddr,
        amountWei: e.args.amountWei,
        feeWei: e.args.feeWei,
        dueBy: BigInt(e.args.dueBy),
        tx: e.tx,
        block: e.block,
        time: eventTime(log, e),
        pool: poolOf(e.address)?.version ?? "?",
        poolAddress: e.address,
        status: "open",
      });
    } else if (e.name === "Settled" || e.name === "Recovered" || e.name === "Defaulted") {
      const x = exits.get(key);
      if (!x) continue;
      x.status = e.name === "Settled" ? "settled" : e.name === "Recovered" ? "recovered" : "defaulted";
      x.closedTx = e.tx;
      x.closedBlock = e.block;
      x.closedTime = eventTime(log, e);
      x.receivedWei = e.args.receivedWei ?? e.args.slashedWei;
    }
  }
  return [...exits.values()].reverse();
}

export interface Lane {
  rollupKey: Hex;
  windowSecs: number;
  graceSecs: number;
  feeBps: number;
  quorum: number;
  lockPerWatcher: bigint;
  enabled: boolean;
}

/** The live pool's lanes as its LaneSet events left them, keyed by lower-case rollupKey. */
export function deriveLanes(log: EventLog): Map<string, Lane> {
  const lanes = new Map<string, Lane>();
  for (const e of log.events) {
    if (e.name !== "LaneSet" || e.address.toLowerCase() !== CONTRACTS.pool.toLowerCase()) continue;
    const l = e.args.lane ?? {};
    lanes.set(String(e.args.rollupKey).toLowerCase(), {
      rollupKey: e.args.rollupKey,
      windowSecs: Number(l.windowSecs),
      graceSecs: Number(l.graceSecs),
      feeBps: Number(l.feeBps),
      quorum: Number(l.quorum),
      lockPerWatcher: BigInt(l.lockPerWatcher ?? 0),
      enabled: Boolean(l.enabled),
    });
  }
  return lanes;
}

/** Every address that ever joined the registry. */
export function deriveWatcherAddresses(log: EventLog): string[] {
  return [...new Set(log.events.filter((e) => e.name === "Joined").map((e) => (e.args.watcher as string).toLowerCase()))];
}
