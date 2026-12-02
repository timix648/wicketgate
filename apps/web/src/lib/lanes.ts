// LaneHub, read live: every permissionless instant-exit lane on QoreChain, whoever opened it.
// Nothing here is hard-coded but the hub's address; rollups and lanes come from the hub itself.
import { formatEther, keccak256, toHex, type Abi, type Address, type Hex } from "viem";
import hubAbiJson from "@wicketgate/core/abi/LaneHub.json";
import poolAbiJson from "@wicketgate/core/abi/ExitPool.json";
import hub from "../../../../deployments/lanehub.json";
import hub2 from "../../../../deployments/lanehub-v2.json";
import { client } from "./chain";
import { CONTRACTS, LOG_RANGE } from "./config";
import { fetchIndex } from "./feed";

const hubAbi = hubAbiJson as Abi;
const poolAbi = poolAbiJson as Abi;
export const LANE_HUB = { address: hub.hub as Address, deployTx: hub.deployTx as Hex, deployBlock: BigInt(hub.deployBlock), poolCodeHash: hub.poolCodeHash, registryCodeHash: hub.registryCodeHash };
/** LaneHub v2: the same hub, pinning lane contracts whose admins may also sign through QoreX, so anyone opens a lane from the wallet. */
export const LANE_HUB_V2 = { address: hub2.hub as Address, deployTx: hub2.deployTx as Hex, deployBlock: BigInt(hub2.deployBlock), poolCodeHash: hub2.poolCodeHash, registryCodeHash: hub2.registryCodeHash };
export const LANE_HUBS = [LANE_HUB, LANE_HUB_V2];

export interface LaneRow {
  rollupId: string;
  pool: Address;
  registry: Address;
  adminA: Address;
  adminB: Address;
  opener: Address;
  openedAt: number;
  openTx?: Hex;
  liquidityWei: bigint;
  feeBps: number;
  quorum: number;
  lockPerWatcherWei: bigint;
  windowSecs: number;
  enabled: boolean;
  /** Opened through LaneHub v2, the hub a QoreX user opens lanes from in their own name. */
  fromQorexHub: boolean;
  confirmations: number;
  exits: number;
  /** Exit fees charged by the lane, and the 60% that stays with its liquidity providers. */
  feesWei: bigint;
  lpFeesWei: bigint;
  /** Value of one share in QOR (starts at 1 and grows with fees). */
  sharePrice: number;
  /** LP fees over liquidity, annualised at the pace since the lane opened (tiny samples: indicative only). */
  aprPct: number;
  /** Days since the lane opened; yields are only shown from 3 days, earlier ones are noise. */
  ageDays: number;
  /** QOR advanced and not yet repaid by the chain: each one is backed 1:1 by locked watcher stake (ExitPool refuses any advance beyond the stake it can lock). */
  outstandingWei: bigint;
  isWicketgateAdmin: boolean;
}

/**
 * A contract's events since `fromBlock`, fetched in 10,000-block windows: the public RPC refuses a
 * wider eth_getLogs range, so one request from the hub's deploy block stops working within a day.
 */
// Events are append-only, so each scan is kept and only blocks after it are read next time: on the
// server (GET /api/lanes) a page load after the first reads a few new windows, not the whole history.
const scanned = new Map<string, { to: bigint; logs: any[] }>();
/** getLogs windows in flight per scan; the public RPC answers each in about 3 s whatever the load. */
const SCAN_PARALLEL = 10;

/**
 * Events of `eventNames` emitted by any of `addresses` since `fromBlock`, in one getLogs call per
 * 10,000-block window for all of them together (the public RPC refuses wider ranges).
 */
export async function eventsOf(addresses: Address[], abi: Abi, eventNames: string[], fromBlock: bigint): Promise<any[]> {
  const key = `${addresses.map((a) => a.toLowerCase()).sort().join(",")}|${eventNames.join(",")}`;
  const head = await client.getBlockNumber();
  const prev = scanned.get(key);
  const from = prev ? prev.to + 1n : fromBlock;
  const windows: [bigint, bigint][] = [];
  for (let f = from; f <= head; f += LOG_RANGE) windows.push([f, f + LOG_RANGE - 1n < head ? f + LOG_RANGE - 1n : head]);
  const events = abi.filter((x: any) => x.type === "event" && eventNames.includes(x.name)) as any[];
  const out: any[][] = new Array(windows.length);
  let next = 0;
  const worker = async () => {
    while (next < windows.length) {
      const i = next++;
      out[i] = (await client.getLogs({ address: addresses, events, fromBlock: windows[i][0], toBlock: windows[i][1] } as any)) as any[];
    }
  };
  await Promise.all(Array.from({ length: Math.min(SCAN_PARALLEL, windows.length) }, worker));
  const logs = [...(prev?.logs ?? []), ...out.flat()];
  scanned.set(key, { to: head, logs });
  return logs;
}

async function fetchLanesOf(H: typeof LANE_HUB, names: Map<string, string>): Promise<LaneRow[]> {
  const read = <T>(functionName: string, args: unknown[] = [], address: Address = H.address, abi: Abi = hubAbi) =>
    client.readContract({ address, abi, functionName, args }) as Promise<T>;
  // rollup ids are only in the LaneOpened events (the hub stores keys); that scan runs while the lanes
  // themselves are read, and the pools' own scan starts as soon as the pools are known
  const openedP = eventsOf([H.address], hubAbi, ["LaneOpened"], H.deployBlock);
  const lanesP = (async () => {
    const n = Number(await read<bigint>("rollupCount"));
    const keys = await Promise.all(Array.from({ length: n }, (_, i) => read<Hex>("rollups", [BigInt(i)])));
    return (await Promise.all(keys.map(async (key) => (await read<any[]>("lanesOf", [key])).map((l) => ({ key, l }))))).flat();
  })();
  const poolEventsP = lanesP.then((all) =>
    all.length ? eventsOf(all.map(({ l }) => l.pool as Address), poolAbi, ["BatchConfirmed", "InstantExit"], H.deployBlock) : [],
  );
  const [opened, all, poolEvents] = await Promise.all([openedP, lanesP, poolEventsP]);
  const idOf = new Map<string, string>(), txOf = new Map<string, Hex>();
  for (const e of opened as any[]) {
    idOf.set(e.args.rollupKey, e.args.rollupId);
    txOf.set(String(e.args.pool).toLowerCase(), e.transactionHash);
  }
  const ours = (await Promise.all([
    client.readContract({ address: CONTRACTS.pool, abi: poolAbi, functionName: "adminA" }),
    client.readContract({ address: CONTRACTS.pool, abi: poolAbi, functionName: "adminB" }),
  ])).map((a) => String(a).toLowerCase());
  const evOf = (pool: string, name: string) => poolEvents.filter((e) => e.eventName === name && String(e.address).toLowerCase() === pool.toLowerCase());
  const rows: LaneRow[] = [];
  await Promise.all(all.map(async ({ key, l }) => {
    {
      const rollupId = idOf.get(key) ?? names.get(String(key).toLowerCase()) ?? key;
      const confirmed = evOf(l.pool, "BatchConfirmed"), exits = evOf(l.pool, "InstantExit");
      const [liquidityWei, lane, assets, shares, outstandingWei] = await Promise.all([
        client.getBalance({ address: l.pool }),
        read<any[]>("lanes", [keccak256(toHex(rollupId))], l.pool, poolAbi),
        read<bigint>("totalAssets", [], l.pool, poolAbi),
        read<bigint>("totalShares", [], l.pool, poolAbi),
        read<bigint>("outstandingWei", [], l.pool, poolAbi),
      ]);
      const feesWei = (exits as any[]).reduce((t, e) => t + BigInt(e.args.feeWei ?? 0n), 0n);
      const y = yieldOf(feesWei, liquidityWei, assets, shares, Number(l.openedAt));
      rows.push({
        rollupId, pool: l.pool, registry: l.registry, adminA: l.adminA, adminB: l.adminB, opener: l.opener, openedAt: Number(l.openedAt),
        openTx: txOf.get(String(l.pool).toLowerCase()), liquidityWei,
        windowSecs: Number(lane[0]), feeBps: Number(lane[2]), quorum: Number(lane[3]), lockPerWatcherWei: BigInt(lane[4]), enabled: Boolean(lane[5]),
        fromQorexHub: H.address === LANE_HUB_V2.address, confirmations: confirmed.length, exits: exits.length, ...y, outstandingWei,
        isWicketgateAdmin: ours.includes(String(l.adminA).toLowerCase()) || ours.includes(String(l.adminB).toLowerCase()),
      });
    }
  }));
  return rows.sort((a, b) => a.openedAt - b.openedAt);
}

/** Every lane on every LaneHub, oldest first. */
/**
 * Rollup names for LaneHub keys. A lane opened from QoreX is opened by a cross-VM call, and QoreChain's
 * eth_getLogs does not return events emitted inside one (seen 1 Dec), so its LaneOpened name is not
 * readable; the hub stores keccak(rollupId), which we match against every rollup the watchers follow.
 */
async function rollupNamesByKey(): Promise<Map<string, string>> {
  const idx: any = await fetchIndex().catch(() => undefined);
  const ids: string[] = (idx?.rollups ?? []).map((r: any) => String(r.rollupId ?? "")).filter(Boolean);
  return new Map(ids.map((id) => [keccak256(toHex(id)).toLowerCase(), id]));
}

export async function fetchLanes(): Promise<LaneRow[]> {
  const names = await rollupNamesByKey();
  const all = await Promise.all(LANE_HUBS.map((h) => fetchLanesOf(h, names)));
  return all.flat().sort((a, b) => a.openedAt - b.openedAt);
}

const BIG = ["liquidityWei", "lockPerWatcherWei", "feesWei", "lpFeesWei", "outstandingWei"] as const;

/** For the browser: the lanes from the server's cached GET /api/lanes (bigints travel as strings). */
export async function fetchLanesCached(): Promise<LaneRow[]> {
  const r = await fetch("/api/lanes", { signal: AbortSignal.timeout(45_000) });
  if (!r.ok) throw new Error(`lanes: HTTP ${r.status}`);
  const body = await r.json();
  return (body.lanes as any[]).map((x) => { const o = { ...x }; for (const k of BIG) o[k] = BigInt(o[k]); return o as LaneRow; });
}

/** For the server route: the same rows with bigints as strings. */
export const lanesToJson = (rows: LaneRow[]) => rows.map((x) => { const o: any = { ...x }; for (const k of BIG) o[k] = String(o[k]); return o; });

export const qor = (wei: bigint) => Number(formatEther(wei)).toLocaleString(undefined, { maximumFractionDigits: 3 });

/** Fee split from ExitPool: 30% to the confirming watchers, 10% to the keeper, the rest stays in the pool. */
export const LP_SHARE_BPS = 10_000n - 3_000n - 1_000n;

export function yieldOf(feesWei: bigint, liquidityWei: bigint, totalAssets: bigint, totalShares: bigint, sinceSecs: number) {
  const lpFeesWei = (feesWei * LP_SHARE_BPS) / 10_000n;
  // ExitPool mints 1e6 shares per wei at the start (virtual shares guard against inflation attacks),
  // so value per share is scaled by 1e6 to read 1.0 at opening and grow with fees from there.
  const sharePrice = Number(((totalAssets + 1n) * 1_000_000n * 1_000_000n) / (totalShares + 1_000_000n)) / 1e6;
  const age = Math.max(Date.now() / 1000 - sinceSecs, 3600);
  const ageDays = age / 86400;
  const principal = liquidityWei > lpFeesWei ? liquidityWei - lpFeesWei : liquidityWei;
  const aprPct = principal > 0n ? (Number(lpFeesWei) / Number(principal)) * (365 * 86400 / age) * 100 : 0;
  return { feesWei, lpFeesWei, sharePrice, aprPct, ageDays };
}


/** Lanes opened through LaneHub v2 (from QoreX): read from the hub's own state (their events are not in eth_getLogs). */
export async function fetchQorexLanePools(): Promise<{ rollupId: string; pool: Address; opener: Address }[]> {
  const read = <T>(functionName: string, args: unknown[] = []) => client.readContract({ address: LANE_HUB_V2.address, abi: hubAbi, functionName, args }) as Promise<T>;
  const [names, n] = await Promise.all([rollupNamesByKey(), read<bigint>("rollupCount")]);
  const keys = await Promise.all(Array.from({ length: Number(n) }, (_, i) => read<Hex>("rollups", [BigInt(i)])));
  const lanes = await Promise.all(keys.map(async (key) => (await read<any[]>("lanesOf", [key])).map((l) => ({ key, l }))));
  return lanes.flat().map(({ key, l }) => ({ rollupId: names.get(String(key).toLowerCase()) ?? String(key), pool: l.pool as Address, opener: l.opener as Address }));
}
