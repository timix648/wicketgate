// What the wallet does (frontend brief, section 8.6):
// - the deposit is the only transaction the user's QoreX wallet signs (window.qorex.native.signAndBroadcast);
// - transfers and withdrawals are signed with the app's own rollup key and posted through /api/relay;
// - the instant exit is taken by the backend's exit relay (/api/exit), so the user signs nothing on EVM;
//   the request is sealed to the operator's ML-KEM-1024 key first, so the relay only stores ciphertext.
import { encodeQledgerTx, hexToBech32, signQledgerTx } from "@qorechain/rdk";
import { DEPOSIT_TYPE_URL, encodeDeposit } from "./deposit-msg";
import { getQorexNative, hasCapability, QOREX_DOWNLOAD_URLS, type QorexSignAndBroadcastResult } from "@qorechain/qorex-types";
import { hexToBytes, keccak256, ripemd160, sha256, toHex, type Abi, type Address, type Hex } from "viem";
import poolAbiJson from "@wicketgate/core/abi/ExitPool.json";
import hubAbiJson from "@wicketgate/core/abi/LaneHub.json";
import preconfAbiJson from "@wicketgate/core/abi/PreconfPool.json";
import { LANE_HUBS } from "../lanes";
import { client } from "../chain";
import { CONTRACTS, FEED_BASE, NET, PRECONF } from "../config";
import { toHexStr, type Unlocked } from "./vault";
import { balanceUqor } from "./deposit";
import { EXIT_OPERATOR, mlkemFingerprint, sealExitRequest } from "@wicketgate/core/sealed-exit";
import { envelopeToText, seal, type RecipientCard } from "@qorechain/qoreseal";
import { resolveRecipient } from "@qorechain/qoreseal/network";
import operatorCard from "../../../../../cards/security.json";

const poolAbi = poolAbiJson as Abi;
const hubAbi = hubAbiJson as Abi;
const readPool = <T>(functionName: string, args: unknown[] = [], pool: Address = CONTRACTS.pool) =>
  client.readContract({ address: pool, abi: poolAbi, functionName, args }) as Promise<T>;

/** The chain's minimum deposit into a rollup. */
export const MIN_DEPOSIT_UQOR = 1_000_000n;
export const UQOR_PER_QOR = 1_000_000n;
const WEI_PER_UQOR = 1_000_000_000_000n;

export const qorexDownloadUrls = QOREX_DOWNLOAD_URLS;

/** Parses "1.5" QOR into uqor; undefined for anything else. */
export function parseQor(input: string): bigint | undefined {
  const m = input.trim().match(/^(\d{1,12})(?:\.(\d{0,6}))?$/);
  if (!m) return undefined;
  return BigInt(m[1]) * UQOR_PER_QOR + BigInt((m[2] ?? "").padEnd(6, "0") || "0");
}

// ------------------------------------------------------------- QoreX native lane

export class WalletError extends Error {}

function native() {
  const n = getQorexNative();
  if (!n) throw new WalletError("QoreX is not installed in this browser");
  return n;
}

/** The user's qor1 address on the native lane (connects the site if needed). */
export async function connectNative(): Promise<string> {
  const key = await native().getKey(NET.chainId);
  return key.bech32Address;
}

// ------------------------------------------------------------- QoreX balance and plain errors

const FEE_BUFFER_UQOR = 100_000n; // about 0.1 QOR covers any one QoreX transaction's network fee here
const qorText = (u: bigint) => (Number(u) / 1e6).toLocaleString("en-US", { maximumFractionDigits: 6 });

/**
 * Refuse before QoreX is even asked when the wallet cannot cover the amount plus its fee: otherwise the
 * chain rejects the transaction, QoreX still charges the fee, and the user sees only "code 1".
 * If the balance cannot be read, QoreX decides as before.
 */
export async function ensureQorexCovers(address: string, amountUqor: bigint, what: string) {
  const have = await balanceUqor(address).catch(() => undefined);
  if (have === undefined) return;
  if (have < amountUqor + FEE_BUFFER_UQOR) {
    throw new WalletError(`Your QoreX wallet holds ${qorText(have)} QOR: not enough for ${what} of ${qorText(amountUqor)} QOR plus about 0.1 QOR in network fees. Top it up in QoreX or use a smaller amount; nothing was sent.`);
  }
}

/** QoreX gave up waiting (a timeout or lost connection): the transaction may or may not have been broadcast. */
export function isUnclearOutcome(e: unknown): boolean {
  return /signal is aborted|aborted|timed? ?out|timeout|network ?error|failed to fetch|load failed|lost contact/i.test(String((e as any)?.message ?? e));
}

/** A QoreX or chain rejection in words a user can act on. */
export function plainChainError(e: unknown): Error {
  const m = String((e as any)?.message ?? e);
  if (/insufficient funds|smaller than|insufficient fee/i.test(m)) return new WalletError("Your QoreX wallet does not have enough QOR for this plus its network fee. Top it up in QoreX and try again.");
  if (/reject|denied|cancel/i.test(m)) return new WalletError("You declined in QoreX; nothing was sent.");
  if (/out of gas/i.test(m)) return new WalletError("The transaction ran out of gas and was not applied; try again.");
  if (isUnclearOutcome(e)) return new WalletError("QoreX lost contact with QoreChain before it could confirm. Check QoreX's activity: if the transaction is there it went through; if not, nothing was sent and you can try again.");
  if (/sequence mismatch|account sequence/i.test(m)) return new WalletError("QoreX's view of your account was a step behind; try again in a few seconds.");
  if (/failed on-chain \(code \d+\)/i.test(m)) return new WalletError(`${m} QoreChain refused it; check your QoreX balance and try again.`);
  return e instanceof Error ? e : new Error(m);
}

/** MsgDepositToRollup crediting the app's rollup account, signed and broadcast by QoreX. */
export async function deposit(input: { depositor: string; rollupId: string; accountId: string; amountUqor: bigint }): Promise<QorexSignAndBroadcastResult> {
  const n = native();
  if (!hasCapability(n, "signAndBroadcast")) throw new WalletError("This QoreX version cannot sign QoreChain transactions for sites yet; update QoreX");
  if (input.amountUqor < MIN_DEPOSIT_UQOR) throw new WalletError("The chain's minimum deposit is 1 QOR");
  // encoded by the app: the SDK's codec breaks amounts of 2,147.48 QOR and more (see deposit-msg.ts)
  const any = { typeUrl: DEPOSIT_TYPE_URL, value: encodeDeposit({ depositor: input.depositor, rollupId: input.rollupId, account: hexToBytes(`0x${input.accountId}`), amount: input.amountUqor }) };
  await ensureQorexCovers(input.depositor, input.amountUqor, "a deposit");
  const res = await n.signAndBroadcast({ chainId: NET.chainId, messages: [{ typeUrl: any.typeUrl, value: any.value }], gasLimit: 500_000 }).catch((e) => { throw plainChainError(e); });
  if (res.code !== 0) throw new WalletError(`The chain refused the deposit (code ${res.code}, transaction ${res.txHash})`);
  return res;
}

// ------------------------------------------------------------- rollup transactions through the relay

const SERVER_BUSY = "Wicketgate's server could not take this right now.";

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  // the network itself failing, or the app's server/queue being down, reads the same to a user
  const res = await fetch(path, { ...init, headers: { "content-type": "application/json", ...(init?.headers ?? {}) } }).catch(() => {
    throw new WalletError(SERVER_BUSY);
  });
  const body = (await res.json().catch(() => ({}))) as any;
  if (!res.ok) {
    if (res.status >= 500 || /UPSTASH|queue storage/i.test(String(body?.error ?? ""))) throw new WalletError(SERVER_BUSY);
    throw new WalletError(body?.error ?? `HTTP ${res.status}`);
  }
  return body as T;
}

export function relay(rollupId: string, txHex: string) {
  return api<{ queued: true; id: string }>("/api/relay", { method: "POST", body: JSON.stringify({ rollupId, tx: txHex }) });
}
export const relayStatus = (id: string) => api<{ status: "queued" | "posted" | "failed"; txHash?: string; error?: string }>(`/api/relay/${id}`);

/**
 * Queue an instant exit. The request is sealed here, in the browser, with QoreSeal
 * (ML-KEM-1024 + X25519, AES-256-GCM) to the exit operator's key from the chain's KEM registry,
 * checked against the fingerprint pinned in the app and the operator's signed card. The app's
 * server and queue only ever see the rollup id and ciphertext.
 */
export async function requestExit(input: {
  rollupId: string;
  beneficiary: Address;
  salt: Hex;
  amountUqor: bigint;
  pool?: Address;
  /** Called as the request is sealed and then sent, so the page can show each step. */
  onStage?: (stage: "sealing" | "sending") => void;
}) {
  input.onStage?.("sealing");
  const sealed = await sealExitRequest({
    rest: `${window.location.origin}/api/kem-rest`,
    fetch: kemFetch,
    chainId: NET.chainId,
    pool: input.pool ?? CONTRACTS.pool,
    card: operatorCard as RecipientCard,
    request: { rollupId: input.rollupId, beneficiary: input.beneficiary, salt: input.salt, amountUqor: input.amountUqor.toString() },
  });
  input.onStage?.("sending");
  const res = await api<{ queued: true; id: string; sealed: true }>("/api/exit", { method: "POST", body: JSON.stringify({ rollupId: input.rollupId, sealed }) });
  // `sealedText` is exactly what left the browser: the page shows it as "what the server saw".
  return { ...res, sealedText: sealed };
}

/** The exit operator's ML-KEM-1024 key as the chain's KEM registry serves it, and its pinned fingerprint. */
export const EXIT_OPERATOR_KEY = {
  address: EXIT_OPERATOR.address,
  fingerprint: EXIT_OPERATOR.mlkemKeySha3,
  chainUrl: `${NET.rest}/qorechain/pqc/v1/kem/${EXIT_OPERATOR.address}`,
};

/** Maps the chain REST paths QoreSeal reads (/qorechain/pqc/v1/{kem|account}/{addr}) to the app's relay of them. */
const kemFetch = ((url: string | URL, init?: RequestInit) => {
  const m = String(url).match(/\/qorechain\/pqc\/v1\/(kem|account)\/([a-z0-9]+)$/);
  if (!m) return Promise.reject(new WalletError(`unexpected chain lookup: ${String(url)}`));
  return fetch(`/api/kem/${m[1]}/${m[2]}`, init);
}) as typeof fetch;

/**
 * Seal a vulnerability report in this browser to the team's ML-KEM-1024 security key (the card pinned
 * in the app, checked against the chain's KEM registry), anonymously. Only the team can open it
 * (npx tsx src/disclose.ts --open); the page only shows the sealed text for a public GitHub issue.
 */
export async function sealSecurityReport(text: string): Promise<string> {
  if (!text.trim()) throw new WalletError("Write what you found first");
  if (text.length > 20_000) throw new WalletError("Keep the report under 20,000 characters, or link to a longer write-up inside it");
  const card = operatorCard as RecipientCard;
  const recipient = await resolveRecipient({ rest: `${window.location.origin}/api/kem-rest`, fetch: kemFetch, chainId: NET.chainId, address: card.address, card });
  if (mlkemFingerprint(recipient.mlkemPublicKey) !== EXIT_OPERATOR.mlkemKeySha3) throw new WalletError("The chain's security key is not the one pinned in this app; do not send the report and tell us in a GitHub issue");
  const env = seal({ chainId: NET.chainId, purpose: "wicketgate-security-report", recipients: [recipient], plaintext: new TextEncoder().encode(text), anonymous: true });
  return envelopeToText(env);
}

export const exitStatus = (id: string) => api<{ status: "queued" | "paid" | "failed"; txHash?: string; error?: string; exitAddr?: Address; doneAt?: number; collect?: { status: "waiting" | "collected" | "failed"; txHash?: string; note?: string; at: number } }>(`/api/exit/${id}`);

/** A transfer to another rollup account (64 hex characters). */
export function signTransfer(keys: Unlocked, rollupId: string, nonce: bigint, amountUqor: bigint, toAccountId: string): string {
  const tx = signQledgerTx({
    chainId: NET.chainId,
    rollupId,
    secretKey: keys.secretKey,
    publicKey: keys.publicKey,
    nonce,
    amount: amountUqor,
    to: hexToBytes(`0x${toAccountId}`),
  });
  return toHexStr(encodeQledgerTx(tx));
}

/** A fresh salt and the exit address the pool will pay against for (beneficiary, salt). */
export async function newExitAddress(beneficiary: Address, pool: Address = CONTRACTS.pool): Promise<{ salt: Hex; exitAddr: Address }> {
  const salt = toHex(crypto.getRandomValues(new Uint8Array(32)));
  const exitAddr = await readPool<Address>("exitAddressFor", [beneficiary, salt], pool);
  return { salt, exitAddr };
}

/** A withdrawal from the rollup to the exit address, in its canonical qor1 form. */
export function signWithdrawal(keys: Unlocked, rollupId: string, nonce: bigint, amountUqor: bigint, exitAddr: Address): string {
  const tx = signQledgerTx({
    chainId: NET.chainId,
    rollupId,
    secretKey: keys.secretKey,
    publicKey: keys.publicKey,
    nonce,
    amount: amountUqor,
    recipient: hexToBech32(exitAddr, "qor"),
  });
  return toHexStr(encodeQledgerTx(tx));
}

// ------------------------------------------------------------- what an exit will get

export const QUOTE_STATUS: Record<number, { ok: boolean; text: string }> = {
  0: { ok: true, text: "Ready: the pool will pay this exit" },
  1: { ok: false, text: "The pool is paused: no instant exits right now" },
  2: { ok: false, text: "Not verified by the watchers yet" },
  3: { ok: false, text: "Watchers disagree on this batch: payouts frozen" },
  4: { ok: false, text: "The window for instant exits on this batch has closed: collect the normal way" },
  5: { ok: false, text: "This exit is larger than the pool allows in one exit" },
  6: { ok: false, text: "The pool's limit for this rollup is reached: try a smaller amount or wait" },
  7: { ok: false, text: "The watchers' stake behind this batch is used up: take the normal path" },
  8: { ok: false, text: "The pool does not have enough idle liquidity right now" },
  9: { ok: false, text: "The amount is too small to cover the fee" },
};

export interface ExitEstimate {
  feeWei: bigint;
  payoutWei: bigint;
  feeBps: bigint;
  tipWei: bigint;
  /** A reason the exit cannot be paid whatever batch carries it, if any. */
  blocker?: string;
  paused: boolean;
}

/** Before the withdrawal is batched: the fee and the checks that do not depend on the batch. */
export async function estimateExit(rollupId: string, amountUqor: bigint, pool: Address = CONTRACTS.pool): Promise<ExitEstimate> {
  const rollupKey = keccak256(toHex(rollupId));
  const amountWei = amountUqor * WEI_PER_UQOR;
  const [feeBps, risk, paused, idle] = await Promise.all([
    readPool<bigint>("feeBpsFor", [rollupKey, amountWei], pool),
    readPool<readonly [number, number, bigint, bigint, bigint]>("risk", [rollupKey], pool),
    readPool<boolean>("paused", [], pool),
    readPool<bigint>("idleLiquidity", [], pool),
  ]);
  const tipWei = risk[4];
  const feeWei = (amountWei * feeBps) / 10_000n + tipWei;
  const payoutWei = feeWei < amountWei ? amountWei - feeWei : 0n;
  let blocker: string | undefined;
  if (paused) blocker = QUOTE_STATUS[1].text;
  else if (feeWei >= amountWei) blocker = QUOTE_STATUS[9].text;
  else if (risk[2] !== 0n && amountWei > risk[2]) blocker = QUOTE_STATUS[5].text;
  else if (payoutWei > idle) blocker = QUOTE_STATUS[8].text;
  return { feeWei, payoutWei, feeBps, tipWei, blocker, paused };
}

/** After batching: exactly what the pool would pay now against that batch (pool v3.1 `quote`). */
export async function quoteExit(rollupId: string, batchIndex: number, amountUqor: bigint, pool: Address = CONTRACTS.pool) {
  const [status, feeWei, payoutWei, coverRoomWei] = await readPool<readonly [number, bigint, bigint, bigint]>("quote", [
    keccak256(toHex(rollupId)),
    BigInt(batchIndex),
    amountUqor,
  ], pool);
  return { status: Number(status), ...QUOTE_STATUS[Number(status)], feeWei, payoutWei, coverRoomWei };
}

// ------------------------------------------------------------- lane routing

export interface RouteOption {
  pool: Address;
  label: string;
  estimate: ExitEstimate;
  /** "preconf": paid by PreconfPool before any batch; "batch": once the watchers confirm the batch. */
  kind?: "preconf" | "batch";
}

/**
 * Which rollups the pre-confirmers vouch for right now: they publish it in the watcher feed
 * (preconf-status.json, rewritten every 2 minutes, published every 5). Read at most once a minute.
 */
let statusCache: { at: number; data: any } | undefined;
export async function preconfStatus(): Promise<{ updatedAt?: string; rollups?: Record<string, { ready: boolean; reason: string; ours: boolean }> } | undefined> {
  if (statusCache && Date.now() - statusCache.at < 60_000) return statusCache.data;
  const r = await fetch(`${FEED_BASE}/preconf-status.json`, { cache: "no-store" }).catch(() => undefined);
  const data = r?.ok ? await r.json().catch(() => undefined) : undefined;
  statusCache = { at: Date.now(), data };
  return data;
}
export async function preconfServes(rollupId: string): Promise<boolean> {
  const d = await preconfStatus().catch(() => undefined);
  return d?.rollups ? !!d.rollups[rollupId]?.ready : PRECONF.rollups.includes(rollupId);
}

/** PreconfPool's fee and limits for an exit of this size (it pays before any batch, so no batch checks). */
export async function estimatePreconf(amountUqor: bigint): Promise<ExitEstimate> {
  const abi = preconfAbiJson as Abi;
  const rd = <T>(functionName: string) => client.readContract({ address: PRECONF.pool, abi, functionName }) as Promise<T>;
  const [bps, liquidity, max] = await Promise.all([rd<number>("feeBps"), rd<bigint>("liquidity"), rd<bigint>("maxPayoutWei")]);
  const amountWei = amountUqor * WEI_PER_UQOR;
  const feeWei = (amountWei * BigInt(bps)) / 10_000n;
  const payoutWei = amountWei - feeWei;
  let blocker: string | undefined;
  if (amountWei > max) blocker = `The pre-confirmation pool pays at most ${Number(max) / 1e18} QOR in one exit`;
  else if (payoutWei > liquidity) blocker = QUOTE_STATUS[8].text;
  return { feeWei, payoutWei, feeBps: BigInt(bps), tipWei: 0n, blocker, paused: false };
}

/**
 * Every pool that can pay an instant exit on `rollupId` (Wicketgate's main pool and any LaneHub
 * lane), each with its estimate, cheapest payable first. The withdrawal is signed to an exit
 * address of the chosen pool, so the choice is made before signing.
 */
export async function routeExit(rollupId: string, amountUqor: bigint): Promise<{ best?: RouteOption; options: RouteOption[] }> {
  const rollupKey = keccak256(toHex(rollupId));
  const candidates: { pool: Address; label: string }[] = [];
  const mainLane = await readPool<readonly unknown[]>("lanes", [rollupKey]);
  if (mainLane[5]) candidates.push({ pool: CONTRACTS.pool, label: "Wicketgate main pool" });
  try {
    // every lane on every hub competes for the exit; the cheapest that can pay wins
    const perHub = await Promise.all(LANE_HUBS.map((h) => client.readContract({ address: h.address, abi: hubAbi, functionName: "lanesOf", args: [rollupKey] }).then((x) => x as any[], () => [] as any[])));
    perHub.flat().forEach((l, i) => candidates.push({ pool: l.pool as Address, label: `LaneHub lane ${i + 1} (${String(l.pool).slice(0, 8)}…)` }));
  } catch {
    // no hub reachable: the main pool alone
  }
  const options: RouteOption[] = await Promise.all(candidates.map(async (c) => ({ ...c, kind: "batch" as const, estimate: await estimateExit(rollupId, amountUqor, c.pool) })));
  // the pre-confirmation pool, where it serves this rollup: paid seconds after posting, before any batch.
  // Preferred whenever it can pay; it is also the cheapest (no keeper tip, since it settles itself).
  if (await preconfServes(rollupId)) {
    try {
      options.unshift({ pool: PRECONF.pool, label: "Instant pool", kind: "preconf", estimate: await estimatePreconf(amountUqor) });
    } catch {
      // unreachable: the batch-confirmed pools alone
    }
  }
  options.sort((a, b) => Number(!!a.estimate.blocker) - Number(!!b.estimate.blocker) || Number(b.kind === "preconf") - Number(a.kind === "preconf") || (a.estimate.feeWei < b.estimate.feeWei ? -1 : a.estimate.feeWei > b.estimate.feeWei ? 1 : 0));
  return { best: options.find((o) => !o.estimate.blocker), options };
}

// ------------------------------------------------------------- exit straight to another chain (IBC)

/** QoreChain testnet's 10 open ICS-20 channels (checked live 26 Nov 2026, all STATE_OPEN, counterparty chain ids from their client states). */
export const IBC_DESTINATIONS = {
  osmosis: { name: "Osmosis testnet", channel: "channel-1", prefix: "osmo", keyKind: "cosmos" as const, explorer: (a: string) => `https://lcd.osmotest5.osmosis.zone/cosmos/bank/v1beta1/balances/${a}` },
  injective: { name: "Injective testnet", channel: "channel-2", prefix: "inj", keyKind: "eth" as const, explorer: (a: string) => `https://testnet.sentry.lcd.injective.network/cosmos/bank/v1beta1/balances/${a}` },
  cosmoshub: { name: "Cosmos Hub testnet", channel: "channel-0", prefix: "cosmos", keyKind: "cosmos" as const, explorer: undefined as ((a: string) => string) | undefined },
  akash: { name: "Akash sandbox", channel: "channel-3", prefix: "akash", keyKind: "cosmos" as const, explorer: undefined as ((a: string) => string) | undefined },
  celestia: { name: "Celestia Mocha", channel: "channel-4", prefix: "celestia", keyKind: "cosmos" as const, explorer: undefined as ((a: string) => string) | undefined },
  coreum: { name: "Coreum testnet", channel: "channel-5", prefix: "testcore", keyKind: "cosmos" as const, explorer: undefined as ((a: string) => string) | undefined },
  dydx: { name: "dYdX testnet", channel: "channel-6", prefix: "dydx", keyKind: "cosmos" as const, explorer: undefined as ((a: string) => string) | undefined },
  fetch: { name: "Fetch.ai Dorado", channel: "channel-7", prefix: "fetch", keyKind: "cosmos" as const, explorer: undefined as ((a: string) => string) | undefined },
  allora: { name: "Allora testnet", channel: "channel-8", prefix: "allo", keyKind: "cosmos" as const, explorer: undefined as ((a: string) => string) | undefined },
  ixo: { name: "ixo Pandora", channel: "channel-9", prefix: "ixo", keyKind: "cosmos" as const, explorer: undefined as ((a: string) => string) | undefined },
};
export type IbcDestination = keyof typeof IBC_DESTINATIONS;

/**
 * Forward a paid exit to the user's own address on another chain, in one QoreX signature. The
 * receiver is derived from the user's own key (Cosmos chains: RIPEMD160(SHA256(pubkey)); Injective,
 * which uses Ethereum keys: the user's EVM address), so only the user controls it. If the relayer
 * never delivers, the transfer times out after 15 minutes and the chain refunds it here.
 */
export async function forwardOverIbc(input: { dest: IbcDestination; amountUqor: bigint; evm: Address }) {
  const n = native();
  if (!hasCapability(n, "signAndBroadcast")) throw new WalletError("This QoreX version cannot sign QoreChain transactions for sites yet; update QoreX");
  const d = IBC_DESTINATIONS[input.dest];
  const key = await n.getKey(NET.chainId);
  const receiver = d.keyKind === "eth" ? hexToBech32(input.evm, d.prefix) : hexToBech32(toHex(Uint8Array.from(key.address)), d.prefix);
  const { MsgTransfer } = await import("cosmjs-types/ibc/applications/transfer/v1/tx");
  const value = MsgTransfer.encode(MsgTransfer.fromPartial({
    sourcePort: "transfer", sourceChannel: d.channel, token: { denom: "uqor", amount: input.amountUqor.toString() },
    sender: key.bech32Address, receiver, timeoutHeight: { revisionNumber: 0n, revisionHeight: 0n },
    timeoutTimestamp: BigInt(Date.now() + 15 * 60_000) * 1_000_000n, memo: "wicketgate instant exit",
  })).finish();
  await ensureQorexCovers(key.bech32Address, input.amountUqor, "sending to another chain");
  const res = await n.signAndBroadcast({ chainId: NET.chainId, messages: [{ typeUrl: "/ibc.applications.transfer.v1.MsgTransfer", value }], gasLimit: 400_000 }).catch((e) => { throw plainChainError(e); });
  if (res.code !== 0) throw new WalletError(`The chain refused the transfer (code ${res.code}, transaction ${res.txHash})`);
  return { ...res, receiver, destination: d };
}

// ------------------------------------------------------------- exit straight into a token (QoreChain AMM)

export interface TokenRoute { symbol: string; denom: string; decimals: number; hops: { poolId: string; denomIn: string; denomOut: string }[] }

const erc20Abi = [
  { type: "function", name: "symbol", stateMutability: "view", inputs: [], outputs: [{ type: "string" }] },
  { type: "function", name: "decimals", stateMutability: "view", inputs: [], outputs: [{ type: "uint8" }] },
] as const;

async function quote(poolId: string, denomIn: string, amountIn: bigint, denomOut: string, tries = 3): Promise<bigint | undefined> {
  for (let i = 0; i < tries; i++) {
    const q = await quoteOnce(poolId, denomIn, amountIn, denomOut);
    if (q !== undefined) return q;
    await new Promise((r) => setTimeout(r, 800 * (i + 1)));
  }
  return undefined;
}

async function quoteOnce(poolId: string, denomIn: string, amountIn: bigint, denomOut: string): Promise<bigint | undefined> {
  const r = await fetch(`/api/amm/quote/exact_in?pool_id=${poolId}&denom_in=${encodeURIComponent(denomIn)}&amount_in=${amountIn}&denom_out=${encodeURIComponent(denomOut)}`);
  if (!r.ok) return undefined;
  const b = await r.json();
  const out = BigInt(b.amount_out ?? 0);
  return out > 0n ? out : undefined;
}

/**
 * Every token a QOR payout can become through QoreChain's native AMM: each token paired with QOR,
 * directly or, when its direct pool cannot take the trade, through fUSD. Read from the chain, so
 * new pools appear on their own.
 */
export async function swapRoutes(amountUqor: bigint): Promise<(TokenRoute & { amountOut: bigint })[]> {
  const pr = await fetch("/api/amm/pools");
  if (!pr.ok) throw new WalletError(`Could not read the AMM pools (HTTP ${pr.status}); retrying`);
  const pools = ((await pr.json()).pools ?? []) as any[];
  const other = (p: any, d: string) => (p.token_a === d ? p.token_b : p.token_b === d ? p.token_a : undefined);
  const meta = new Map<string, { symbol: string; decimals: number }>();
  const info = async (denom: string) => {
    if (meta.has(denom)) return meta.get(denom)!;
    const addr = denom.replace(/^erc20:/, "") as Address;
    // A token's name and decimals are needed to quote and to bound the swap; a guessed value (decimals 0)
    // would mis-size both. So retry a slow RPC, and if it keeps failing, fail the quote: the swap box
    // retries by itself rather than offering a swap built on wrong numbers.
    let got: readonly [unknown, unknown] | undefined;
    for (let i = 0; i < 3 && !got; i++) {
      got = await Promise.all([client.readContract({ address: addr, abi: erc20Abi, functionName: "symbol" }), client.readContract({ address: addr, abi: erc20Abi, functionName: "decimals" })]).catch(() => undefined);
      if (!got) await new Promise((r) => setTimeout(r, 600 * (i + 1)));
    }
    if (!got) throw new WalletError(`Could not read token ${addr.slice(0, 10)}…'s name and decimals from the chain; retrying`);
    const [symbol, decimals] = got;
    const m = { symbol: String(symbol), decimals: Number(decimals) };
    meta.set(denom, m);
    return m;
  };
  const out: (TokenRoute & { amountOut: bigint })[] = [];
  const direct = pools.filter((p) => p.status === "active" && other(p, "uqor"));
  let usd: { poolId: string; denom: string } | undefined;
  for (const p of direct) if ((await info(other(p, "uqor"))).symbol === "fUSD") usd = { poolId: String(p.id), denom: other(p, "uqor") };
  const tokens = [...new Set<string>(pools.flatMap((p) => [p.token_a, p.token_b]).filter((d) => d && d !== "uqor"))];
  // every token at once: each route is a few quotes, and doing them one after another was slow
  const routes = await Promise.all(tokens.map(async (denom) => {
    const m = await info(denom);
    const dp = direct.find((p) => other(p, "uqor") === denom);
    const q1 = dp ? await quote(String(dp.id), "uqor", amountUqor, denom) : undefined;
    if (dp && q1) return { ...m, denom, hops: [{ poolId: String(dp.id), denomIn: "uqor", denomOut: denom }], amountOut: q1 };
    if (!usd || denom === usd.denom) return undefined;
    const via = pools.find((p) => p.status === "active" && other(p, usd!.denom) === denom);
    if (!via) return undefined;
    const a = await quote(usd.poolId, "uqor", amountUqor, usd.denom);
    const b = a ? await quote(String(via.id), usd.denom, (a * 97n) / 100n, denom) : undefined;
    return b ? { ...m, denom, hops: [{ poolId: usd.poolId, denomIn: "uqor", denomOut: usd.denom }, { poolId: String(via.id), denomIn: usd.denom, denomOut: denom }], amountOut: b } : undefined;
  }));
  for (const r of routes) if (r) out.push(r);
  // pools exist but no quote came back: a passing error on the way, so let the caller retry
  if (!out.length && direct.length) throw new WalletError("The AMM did not quote any pool just now; retrying");
  return out.sort((x, y) => x.symbol.localeCompare(y.symbol));
}

/** Swap a paid exit's QOR into a token in one QoreX signature, with a 3% minimum-output guard on every hop. */
export async function swapPaidExit(route: TokenRoute, amountUqor: bigint) {
  const n = native();
  if (!hasCapability(n, "signAndBroadcast")) throw new WalletError("This QoreX version cannot sign QoreChain transactions for sites yet; update QoreX");
  const { qorechainTypes } = await import("@qorechain/sdk");
  const key = await n.getKey(NET.chainId);
  const messages = [];
  let amountIn = amountUqor;
  for (const h of route.hops) {
    const q = await quote(h.poolId, h.denomIn, amountIn, h.denomOut);
    if (!q) throw new WalletError(`The AMM would not quote pool ${h.poolId} right now`);
    const minOut = (q * 97n) / 100n;
    const value = qorechainTypes.amm.MsgSwapExactIn.encode({ sender: key.bech32Address, poolId: h.poolId, tokenIn: { denom: h.denomIn, amount: amountIn.toString() }, denomOut: h.denomOut, minOut: minOut.toString() }).finish();
    messages.push({ typeUrl: "/qorechain.amm.v1.MsgSwapExactIn", value });
    amountIn = minOut;
  }
  await ensureQorexCovers(key.bech32Address, amountUqor, "a swap");
  const res = await n.signAndBroadcast({ chainId: NET.chainId, messages, gasLimit: 400_000 * messages.length }).catch((e) => { throw plainChainError(e); });
  if (res.code !== 0) throw new WalletError(`The chain refused the swap (code ${res.code}, transaction ${res.txHash})`);
  return { ...res, minOut: amountIn };
}

// ------------------------------------------------------------- pay a QoreX payment request (pay link)

export interface QorexPayRequest { to: string; handle?: string; amountUqor: bigint; tag: string; note?: string; id: string }

/**
 * Parse and check a QoreX pay link (link.qore.network/pay?...). It must be for this chain, in QOR,
 * with a positive amount and a QoreX request tag, and the key it carries must be the payee's own
 * (RIPEMD160(SHA256(pk)) = the "to" address), so a link pasted from elsewhere cannot quietly name
 * someone else's key. Paying it is a plain transfer whose memo is the request's tag: that is how
 * QoreX recognises the request as received (checked live, 26 Nov 2026).
 */
export function parsePayLink(link: string): QorexPayRequest {
  let u: URL;
  try { u = new URL(link.trim()); } catch { throw new WalletError("That is not a link"); }
  if (u.hostname !== "link.qore.network" || u.pathname !== "/pay") throw new WalletError("Not a QoreX pay link (link.qore.network/pay)");
  const p = u.searchParams;
  if (p.get("v") !== "1") throw new WalletError("Unsupported pay link version");
  if (p.get("net") !== NET.chainId) throw new WalletError(`This request is for ${p.get("net")}, not ${NET.chainId}`);
  if (p.get("d") !== "uqor") throw new WalletError("Only QOR requests are supported");
  const amt = p.get("amt") ?? "";
  if (!/^[1-9][0-9]{0,20}$/.test(amt)) throw new WalletError("The request has no valid amount");
  const to = p.get("to") ?? "", tag = p.get("tag") ?? "", pk = p.get("pk") ?? "";
  if (!/^qor1[02-9ac-hj-np-z]{38}$/.test(to)) throw new WalletError("The request has no valid recipient");
  if (!/^qorex:req:[0-9a-f]{8}$/.test(tag)) throw new WalletError("The request has no valid QoreX tag");
  if (!/^0[23][0-9a-f]{64}$/.test(pk)) throw new WalletError("The request carries no valid public key");
  const derived = hexToBech32(ripemd160(sha256(hexToBytes(`0x${pk}`))), "qor");
  if (derived !== to) throw new WalletError("The key in this link does not belong to its recipient; do not pay it");
  return { to, handle: p.get("h") ?? undefined, amountUqor: BigInt(amt), tag, note: p.get("n") ?? undefined, id: p.get("id") ?? "" };
}

/** Pay a QoreX request in one QoreX signature: a transfer of exactly the requested QOR, memo = the request's tag. */
export async function payQorexRequest(req: QorexPayRequest) {
  const n = native();
  if (!hasCapability(n, "signAndBroadcast")) throw new WalletError("This QoreX version cannot sign QoreChain transactions for sites yet; update QoreX");
  const key = await n.getKey(NET.chainId);
  const { MsgSend } = await import("cosmjs-types/cosmos/bank/v1beta1/tx");
  const value = MsgSend.encode(MsgSend.fromPartial({ fromAddress: key.bech32Address, toAddress: req.to, amount: [{ denom: "uqor", amount: req.amountUqor.toString() }] })).finish();
  await ensureQorexCovers(key.bech32Address, req.amountUqor, "this payment");
  const res = await n.signAndBroadcast({ chainId: NET.chainId, messages: [{ typeUrl: "/cosmos.bank.v1beta1.MsgSend", value }], memo: req.tag, gasLimit: 200_000 }).catch((e) => { throw plainChainError(e); });
  if (res.code !== 0) throw new WalletError(`The chain refused the payment (code ${res.code}, transaction ${res.txHash})`);
  return res;
}
