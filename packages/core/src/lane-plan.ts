// Opening a lane in one's own name from QoreX (LaneHub v2).
//
// Everything about a new lane is known before it exists: LaneHub deploys its registry and pool with
// CREATE2, so their addresses follow from the hub, the rollup, the opener and how many lanes the
// rollup already has. That lets both admins sign the three setup actions (registry.setPool,
// pool.setLane, pool.setRisk) in advance, and the opener's wallet send one transaction that opens
// and configures the lane together: four cross-VM calls in one native transaction, so they all land
// or none do.
//
// The plan is pure data (no keys, no network beyond what the caller passes in), so the lane service,
// the website and the tests compute exactly the same bytes.
import { concat, encodeAbiParameters, encodeFunctionData, getContractAddress, keccak256, toHex, type Address, type Hex } from "viem";

export const QOR = 10n ** 18n;
export const ADMIN_TYPEHASH = keccak256(toHex("Wicketgate.Admin.v1"));
/** QoreX 0.4.6 signs an arbitrary message as ML-DSA-87 over this prefix plus the message. */
export const qorexDomain = (cosmosChainId: string) => `qorechain-msg-v1|${cosmosChainId}|`;

export interface LaneTerms {
  windowSecs: bigint; graceSecs: bigint; feeBps: number; quorum: number; lockPerWatcher: bigint; enabled: boolean;
}
export interface LaneRisk {
  kinkBps: number; maxFeeBps: number; maxExitWei: bigint; maxOutstandingWei: bigint; keeperTipWei: bigint;
}
/** The same terms the team's own lanes use (lane-open.ts), with a provider-chosen fee. */
export function defaultTerms(feeBps = 30): { lane: LaneTerms; risk: LaneRisk; minStake: bigint; leaveDelay: bigint } {
  const lane: LaneTerms = { windowSecs: 3600n, graceSecs: 1800n, feeBps, quorum: 2, lockPerWatcher: 4n * QOR, enabled: true };
  const risk: LaneRisk = { kinkBps: 5000, maxFeeBps: 300, maxExitWei: lane.lockPerWatcher, maxOutstandingWei: 8n * QOR, keeperTipWei: 0n };
  return { lane, risk, minStake: 5n * QOR, leaveDelay: 2n * 3600n };
}

const LANE_T = [{ type: "bytes32" }, { type: "tuple", components: [
  { name: "windowSecs", type: "uint64" }, { name: "graceSecs", type: "uint64" }, { name: "feeBps", type: "uint16" },
  { name: "quorum", type: "uint8" }, { name: "lockPerWatcher", type: "uint128" }, { name: "enabled", type: "bool" },
] }] as const;
const RISK_T = [{ type: "bytes32" }, { type: "tuple", components: [
  { name: "kinkBps", type: "uint16" }, { name: "maxFeeBps", type: "uint16" },
  { name: "maxExitWei", type: "uint128" }, { name: "maxOutstandingWei", type: "uint128" }, { name: "keeperTipWei", type: "uint128" },
] }] as const;
const PARAMS_T = { name: "p", type: "tuple", components: [
  { name: "adminA", type: "address" }, { name: "adminB", type: "address" }, { name: "minStake", type: "uint256" }, { name: "leaveDelay", type: "uint64" },
] } as const;

const HUB_ABI = [{ type: "function", name: "openLane", stateMutability: "nonpayable", inputs: [{ name: "rollupId", type: "string" }, PARAMS_T, { name: "registryCode", type: "bytes" }, { name: "poolCode", type: "bytes" }], outputs: [{ type: "address" }, { type: "address" }] }] as const;
const SIG_ARGS = [{ name: "deadline", type: "uint256" }, { name: "sigA", type: "bytes" }, { name: "sigB", type: "bytes" }] as const;
const REG_ABI = [{ type: "function", name: "setPool", stateMutability: "nonpayable", inputs: [{ name: "pool", type: "address" }, ...SIG_ARGS], outputs: [] }] as const;
const POOL_ABI = [
  { type: "function", name: "setLane", stateMutability: "nonpayable", inputs: [{ name: "rollupKey", type: "bytes32" }, { name: "lane", type: "tuple", components: LANE_T[1].components }, ...SIG_ARGS], outputs: [] },
  { type: "function", name: "setRisk", stateMutability: "nonpayable", inputs: [{ name: "rollupKey", type: "bytes32" }, { name: "r", type: "tuple", components: RISK_T[1].components }, ...SIG_ARGS], outputs: [] },
] as const;

/** DualAdmin.adminMessage, computed off chain (the contract does not exist yet when we sign). */
export function adminMessage(evmChainId: number, target: Address, action: string, payload: Hex, nonce: bigint, deadline: bigint): Hex {
  return encodeAbiParameters(
    [{ type: "bytes32" }, { type: "uint256" }, { type: "address" }, { type: "bytes32" }, { type: "bytes32" }, { type: "uint256" }, { type: "uint256" }],
    [ADMIN_TYPEHASH, BigInt(evmChainId), target, toHex(action, { size: 32 }), keccak256(payload), nonce, deadline],
  );
}

export interface LanePlanInput {
  evmChainId: number;
  hub: Address;
  rollupId: string;
  /** The opener: admin A, the account sending the transaction. */
  opener: Address;
  /** The co-admin (admin B): the team's lane service. */
  coAdmin: Address;
  /** How many lanes the rollup already has on this hub (LaneHub.lanesOf(rollupKey).length). */
  existingLanes: number;
  registryCode: Hex;
  poolCode: Hex;
  feeBps?: number;
  /** Unix seconds after which the setup signatures stop working. */
  deadline: bigint;
}

export interface SetupAction { name: "setPool" | "setLane" | "setRisk"; target: Address; message: Hex }
export interface LanePlan {
  rollupId: string; rollupKey: Hex; registry: Address; pool: Address; deadline: bigint;
  terms: ReturnType<typeof defaultTerms>;
  /** The three messages each admin signs, in order. */
  actions: SetupAction[];
  /** Calldata for the one transaction, once both admins' signatures (in `actions` order) are known. */
  calls: (sigsA: Hex[], sigsB: Hex[]) => { to: Address; data: Hex }[];
}

export function planLane(i: LanePlanInput): LanePlan {
  const terms = defaultTerms(i.feeBps);
  const rollupKey = keccak256(toHex(i.rollupId));
  const salt = keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "address" }, { type: "uint256" }], [rollupKey, i.opener, BigInt(i.existingLanes)]));
  const regInit = concat([i.registryCode, encodeAbiParameters([{ type: "address" }, { type: "address" }, { type: "uint256" }, { type: "uint64" }], [i.opener, i.coAdmin, terms.minStake, terms.leaveDelay])]);
  const registry = getContractAddress({ opcode: "CREATE2", from: i.hub, salt, bytecode: regInit });
  const poolInit = concat([i.poolCode, encodeAbiParameters([{ type: "address" }, { type: "address" }, { type: "address" }], [i.opener, i.coAdmin, registry])]);
  const pool = getContractAddress({ opcode: "CREATE2", from: i.hub, salt, bytecode: poolInit });

  const setPoolPayload = encodeAbiParameters([{ type: "address" }], [pool]);
  const lanePayload = encodeAbiParameters(LANE_T, [rollupKey, terms.lane]);
  const riskPayload = encodeAbiParameters(RISK_T, [rollupKey, terms.risk]);
  const actions: SetupAction[] = [
    { name: "setPool", target: registry, message: adminMessage(i.evmChainId, registry, "setPool", setPoolPayload, 0n, i.deadline) },
    // a new pool's admin nonce starts at 0: setLane uses 0, setRisk 1
    { name: "setLane", target: pool, message: adminMessage(i.evmChainId, pool, "setLane", lanePayload, 0n, i.deadline) },
    { name: "setRisk", target: pool, message: adminMessage(i.evmChainId, pool, "setRisk", riskPayload, 1n, i.deadline) },
  ];
  const calls = (a: Hex[], b: Hex[]) => {
    if (a.length !== 3 || b.length !== 3) throw new Error("three signatures from each admin are needed");
    return [
      { to: i.hub, data: encodeFunctionData({ abi: HUB_ABI, functionName: "openLane", args: [i.rollupId, { adminA: i.opener, adminB: i.coAdmin, minStake: terms.minStake, leaveDelay: terms.leaveDelay }, i.registryCode, i.poolCode] }) },
      { to: registry, data: encodeFunctionData({ abi: REG_ABI, functionName: "setPool", args: [pool, i.deadline, a[0], b[0]] }) },
      { to: pool, data: encodeFunctionData({ abi: POOL_ABI, functionName: "setLane", args: [rollupKey, terms.lane, i.deadline, a[1], b[1]] }) },
      { to: pool, data: encodeFunctionData({ abi: POOL_ABI, functionName: "setRisk", args: [rollupKey, terms.risk, i.deadline, a[2], b[2]] }) },
    ];
  };
  return { rollupId: i.rollupId, rollupKey, registry, pool, deadline: i.deadline, terms, actions, calls };
}
