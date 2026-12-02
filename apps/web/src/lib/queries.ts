import { FEED_BASE, MAIN_POOLS, POOLS } from "./config";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { keccak256, toHex } from "viem";
import { deriveLanes, fetchEventsFast, type EventLog } from "./events";
import type { Address } from "viem";
import { fetchIndex, fetchMetrics, fetchRollup, type RollupFeed } from "./feed";
import { fetchBatch, fetchPool, fetchWatcher } from "./chain";

const MIN = 60_000;

import { derivePreconfs, PRECONF_POOLS } from "./preconf";

export const useIndex = () => useQuery({ queryKey: ["index"], queryFn: fetchIndex, refetchInterval: 2 * MIN });

export const useMetrics = () => useQuery({ queryKey: ["metrics"], queryFn: fetchMetrics, staleTime: 10 * MIN });

/** One rollup's feed; `every` reads it more often (the wallet does while a deposit or payment is on its way). */
export function useRollup(rollupId: string | undefined, every = 2 * MIN) {
  return useQuery({
    queryKey: ["rollup", rollupId],
    queryFn: () => fetchRollup(`${rollupId}.json`),
    enabled: !!rollupId,
    refetchInterval: every,
  });
}

/** Every rollup in the feed index, loaded in parallel. */
export function useAllRollups() {
  const index = useIndex();
  const files = index.data?.rollups ?? [];
  const results = useQueries({
    queries: files.map((r) => ({
      queryKey: ["rollup", r.rollupId],
      queryFn: () => fetchRollup(r.file),
      refetchInterval: 2 * MIN,
    })),
  });
  const rollups = results.map((q) => q.data).filter((d): d is RollupFeed => !!d);
  return {
    index,
    rollups,
    isLoading: index.isLoading || results.some((q) => q.isLoading),
    error: index.error ?? results.find((q) => q.error)?.error ?? null,
  };
}

/** Pool and registry events; the first load scans from deployment, later refreshes only new blocks. */
export function useEvents() {
  const qc = useQueryClient();
  return useQuery({
    queryKey: ["events"],
    queryFn: () => fetchEventsFast(qc.getQueryData<EventLog>(["events"]), "main", MAIN_POOLS),
    refetchInterval: 30_000,
    staleTime: 20_000,
  });
}

/** LaneHub lanes' events (exits paid by lanes), loaded only where they are shown: every page shares useEvents for the main pools. */
export function useLaneEvents() {
  const qc = useQueryClient();
  return useQuery({
    queryKey: ["lane-events"],
    queryFn: () => fetchEventsFast(qc.getQueryData<EventLog>(["lane-events"]), "lanes", POOLS.filter((p) => p.kind === "lane")),
    refetchInterval: 60_000,
    staleTime: 30_000,
  });
}

/** PreconfPool's events (exits paid before their batch), loaded only where exits are listed or followed. */
export function usePreconfs() {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["preconf-events"],
    queryFn: () => fetchEventsFast(qc.getQueryData<EventLog>(["preconf-events"]), "preconf", PRECONF_POOLS),
    refetchInterval: 30_000,
    staleTime: 10_000,
  });
  return { exits: q.data ? derivePreconfs(q.data) : [], loading: !q.data && !q.error, error: q.error };
}

/** Whether the pool has an enabled lane for a rollup, from LaneSet events (undefined while loading). */
export function useLanes() {
  const events = useEvents();
  const lanes = events.data ? deriveLanes(events.data) : undefined;
  return {
    lanes,
    laneOf: (rollupId: string) => lanes?.get(keccak256(toHex(rollupId)).toLowerCase()),
    isLoading: !events.data,
  };
}

/** Map a pool batchKey (lower-case) to its rollup and batch, from the feed. */
export function useBatchKeyMap() {
  const { rollups } = useAllRollups();
  const map = new Map<string, { rollupId: string; index: number; submittedTime: number }>();
  for (const r of rollups) for (const b of r.batches) if (b.pool?.batchKey) map.set(b.pool.batchKey.toLowerCase(), { rollupId: r.rollupId, index: b.index, submittedTime: b.submittedTime });
  return map;
}

export const usePool = () => useQuery({ queryKey: ["pool"], queryFn: fetchPool, refetchInterval: 30_000 });

export function useWatchers(addresses: string[]) {
  return useQueries({
    queries: addresses.map((a) => ({
      queryKey: ["watcher", a.toLowerCase()],
      queryFn: () => fetchWatcher(a as Address),
      refetchInterval: MIN,
    })),
  });
}

export function useOnChainBatch(rollupId: string | undefined, index: number | undefined) {
  return useQuery({
    queryKey: ["batch", rollupId, index],
    queryFn: () => fetchBatch(rollupId!, index!),
    enabled: !!rollupId && index !== undefined,
    refetchInterval: 30_000,
  });
}

/** Fraud proofs upheld on the chain, and how many on other teams' rollups were Wicketgate's (live, from /api/frauds). */
export interface FraudSummary {
  total: number;
  byWicketgate: number;
  onOtherTeamsRollups: { total: number; byWicketgate: number; rollups: string[]; rewardsToWicketgateUqor: string };
}
export function useFraudSummary() {
  return useQuery({
    queryKey: ["fraud-summary"],
    queryFn: async (): Promise<FraudSummary> => {
      const r = await fetch("/api/frauds", { signal: AbortSignal.timeout(45_000) });
      if (!r.ok) throw new Error(`HTTP ${r.status} reading /api/frauds`);
      return r.json();
    },
    staleTime: 5 * 60_000,
    refetchInterval: 10 * 60_000,
  });
}

/** When each watcher on the team's server last finished a full round (published with the feed every minute). */
export interface Heartbeat { generatedAt: string; watchers: { id: string; lastRoundAt: string; running: boolean; reader: string }[] }
export function useHeartbeat() {
  return useQuery({
    queryKey: ["heartbeat"],
    queryFn: async (): Promise<Heartbeat> => {
      const r = await fetch(`${FEED_BASE}/heartbeat.json`, { cache: "no-store", signal: AbortSignal.timeout(30_000) });
      if (!r.ok) throw new Error(`HTTP ${r.status} reading heartbeat.json`);
      return r.json();
    },
    refetchInterval: 60_000,
    retry: 1,
  });
}
