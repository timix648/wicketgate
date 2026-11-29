// Where the board reads from. Everything here is public: no keys, no accounts.
import deployments from "../../../../deployments/diana.json";
import laneIndex from "../../../../deployments/lanes/index.json";
import preconfDep from "../../../../deployments/preconf.json";
import type { Address } from "viem";

export const NET = {
  name: "QoreChain testnet (diana)",
  chainId: "qorechain-diana",
  evmChainId: 9800,
  evmRpc: "https://evm-testnet.qore.host",
  rest: "https://api-testnet.qore.host",
  explorer: "https://explore.qore.network",
};

/** The watcher feed, published every 5 minutes by the team's watcher. */
export const FEED_BASE = "https://raw.githubusercontent.com/timix648/wicketgate-feed/main";
export const REPO_URL = "https://github.com/timix648/wicketgate";

/** A file in the repository on main, for "source" links under figures. */
export const repoFile = (path: string) => `${REPO_URL}/blob/main/${path}`;
/** A file in the public watcher feed repository. */
export const feedFile = (path: string) => `${FEED_BASE.replace("raw.githubusercontent.com", "github.com").replace("/main", "/blob/main")}/${path}`;
/** The source line for headline figures recomputed from chain data by `pnpm metrics`. */
export const METRICS_SOURCE = { label: "docs/metrics.json", href: repoFile("docs/metrics.json") };

/** First block to scan for a pool whose deployment file does not record one (pool v2.1, brief section 6). */
const FALLBACK_DEPLOY_BLOCK = 10_212_000;

type Deployment = { pool: string; registry: string; version?: string; deployBlock?: number; file?: string };
const dep = deployments as Deployment & { previous?: Deployment };

export const CONTRACTS = {
  pool: dep.pool as Address,
  registry: dep.registry as Address,
  version: dep.version ?? "current",
  deployBlock: BigInt(dep.deployBlock ?? FALLBACK_DEPLOY_BLOCK),
};

/**
 * Every pool whose events the board reads: the live one, then the one it replaced, so history
 * (exits, attestations, watchers) stays visible across an upgrade. Each is scanned from its own deploy block.
 */
export interface PoolDeployment {
  version: string;
  pool: Address;
  registry: Address;
  fromBlock: bigint;
  live: boolean;
  /** "main": a Wicketgate pool version; "lane": a LaneHub lane (its own pool, run by its provider). */
  kind?: "main" | "lane" | "preconf";
  /** For lanes: the rollup the lane serves. */
  rollupId?: string;
}

/** LaneHub lanes (deployments/lanes/index.json): their exits, settlements and attestations are read like the main pool's. */
const LANE_POOLS: PoolDeployment[] = (laneIndex.lanes as { rollupId: string; pool: string; registry: string; deployBlock: number }[]).map((l) => ({
  version: `lane:${l.rollupId}`,
  pool: l.pool as Address,
  registry: l.registry as Address,
  fromBlock: BigInt(l.deployBlock),
  live: false,
  kind: "lane" as const,
  rollupId: l.rollupId,
}));

/** Every pool the board reads events from: Wicketgate's pool versions, then the LaneHub lanes. */
export const POOLS: PoolDeployment[] = [
  { version: CONTRACTS.version, pool: CONTRACTS.pool, registry: CONTRACTS.registry, fromBlock: CONTRACTS.deployBlock, live: true },
  ...(dep.previous?.pool && dep.previous.registry
    ? [
        {
          version: dep.previous.version ?? dep.previous.file?.match(/v([\d.]+)\.json$/)?.[1] ?? "previous",
          pool: dep.previous.pool as Address,
          registry: dep.previous.registry as Address,
          fromBlock: BigInt(dep.previous.deployBlock ?? FALLBACK_DEPLOY_BLOCK),
          live: false,
        },
      ]
    : []),
  ...LANE_POOLS,
];

/** Only Wicketgate's own pool versions (the /pool page and LP positions). */
export const MAIN_POOLS = POOLS.filter((p) => p.kind !== "lane");

/** Which deployment a pool or registry address belongs to. */
export function poolOf(address: string): PoolDeployment | undefined {
  const a = address.toLowerCase();
  return POOLS.find((p) => p.pool.toLowerCase() === a || p.registry.toLowerCase() === a);
}

/** The public RPC refuses eth_getLogs over more than 10,000 blocks. */
export const LOG_RANGE = 10_000n;

/** The team's own accounts, labelled as the frontend brief asks. Anyone else shows as an address. */
export const KNOWN_WATCHERS: Record<string, { name: string; note: string; reader?: "rdk" | "independent" }> = {
  "0xe754dfbe7c4c4061d089b8e262f6f4c36e563bc0": { name: "Wicketgate 1", note: "Active watcher; caught LedgerPump's staged fraud demo", reader: "rdk" },
  "0x65261e42c226e4a34256f5f144ae2ea63db5bae4": { name: "Wicketgate 2", note: "Active watcher; earned the 500 QOR fraud bounty", reader: "rdk" },
  "0xe9916f8cf1d98e47f7fcc518800c2ef72cb703d8": { name: "Wicketgate 5", note: "Active watcher on Wicketgate's second, independent inbox reader", reader: "independent" },
  "0x1f564ca25a41b8c6f41215fc9f195c4c289a0d1b": { name: "Wicketgate 6", note: "Active watcher on a second server; caught two of the Workshop 4 forgeries" },
  "0xac82ffe5610f14d09ef451e5c71254be9164cc88": { name: "Wicketgate 3", note: "Drill account, key handed to the attack bot" },
  "0x718ed43cba438b9d7095e56787b315ab433903cc": { name: "Wicketgate 4", note: "Q-Day demo (deliberately weak classical key)" },
};

export function watcherName(addr: string): string | undefined {
  return KNOWN_WATCHERS[addr.toLowerCase()]?.name;
}

/**
 * PreconfPool: pays a withdrawal that two bonded pre-confirmers vouch for, seconds after it is
 * posted and before any batch exists. Its pre-confirmers replay these rollups' inboxes.
 */
export const PRECONF = {
  pool: preconfDep.pool as Address,
  deployBlock: BigInt(preconfDep.block),
  signers: preconfDep.signers.map((s) => s.evm as Address),
  rollups: ["wicketgate-pay"],
};
export const isPreconfPool = (pool?: string) => !!pool && pool.toLowerCase() === PRECONF.pool.toLowerCase();
