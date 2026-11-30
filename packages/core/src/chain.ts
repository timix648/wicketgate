// Small helpers for reading the chain and sending hybrid-signed native transactions
// from a unified eth-native account.
import { StargateClient } from "@cosmjs/stargate";
import { createRdkRegistry } from "@qorechain/rdk";
import {
  EthNativeSigner,
  buildRegisterPqcKeyMsg,
  signProofOfPossession,
  type UnifiedAccount,
  resolveSignBytesVersion,
  type SignBytesVersion,
} from "@qorechain/sdk";
type EncodeObject = { typeUrl: string; value: unknown };
import { NET } from "./env.js";
import { politeFetch, politeFetchNow } from "./polite.js";

const UA = { "User-Agent": "wicketgate-scripts/0.1" };

export async function restGet<T = any>(path: string): Promise<{ status: number; body: T }> {
  const r = await politeFetch(NET.rest + path, { headers: UA });
  const body = (await r.json().catch(() => ({}))) as T;
  return { status: r.status, body };
}

/** Throws when the balance cannot be read, so a failed read is never mistaken for an empty account. */
export async function balanceUqor(address: string): Promise<bigint> {
  const { status, body } = await restGet<any>(`/cosmos/bank/v1beta1/balances/${address}/by_denom?denom=uqor`);
  if (status !== 200 || body?.balance?.amount === undefined) throw new Error(`balance of ${address} unreadable (HTTP ${status})`);
  return BigInt(body.balance.amount);
}

export async function pqcStatus(address: string): Promise<{ registered: boolean; proven: boolean }> {
  const { status, body } = await restGet<any>(`/qorechain/pqc/v1/account/${address}`);
  if (status !== 200) return { registered: false, proven: false };
  const a = body?.account ?? body?.pqc_account ?? body;
  const registered = Boolean(a?.public_key || a?.pubkey || a?.pqc_pubkey);
  const proven = Boolean(a?.possession_proven ?? a?.possessionProven);
  return { registered, proven };
}

export async function accountSeq(address: string): Promise<{ accountNumber: number; sequence: number } | undefined> {
  // read just before signing, so it jumps the request queue: a challenge should not wait behind a round's reads
  const r = await politeFetchNow(`${NET.rest}/cosmos/auth/v1beta1/accounts/${address}`, { headers: UA });
  const status = r.status;
  const body = (await r.json().catch(() => ({}))) as any;
  if (status === 404) return undefined; // the account does not exist yet
  if (status !== 200) throw new Error(`account ${address} unreadable (HTTP ${status})`);
  const a = body?.account?.base_account ?? body?.account;
  return { accountNumber: Number(a.account_number), sequence: Number(a.sequence ?? 0) };
}

export const qor = (uqor: bigint) => `${(Number(uqor) / 1e6).toFixed(6)} QOR`;

let transport: Promise<StargateClient> | undefined;
async function getTransport() {
  transport ??= StargateClient.connect(NET.rpc).catch((e) => { transport = undefined; throw e; });
  return transport;
}

/** Open the RPC connection ahead of time (a watcher in challenge mode), so a challenge does not pay for it. */
export async function warmTransport(): Promise<void> {
  await getTransport();
}

/**
 * Everything a first transaction would otherwise fetch, fetched now: the account's number and
 * sequence, and the chain's hybrid sign-bytes version (cached by the SDK for the process).
 */
export async function warmSigning(acc: UnifiedAccount): Promise<void> {
  const read = await accountSeq(acc.cosmos);
  if (read) {
    accountNumbers.set(acc.cosmos, read.accountNumber);
    nextSeq.set(acc.cosmos, Math.max(read.sequence, nextSeq.get(acc.cosmos) ?? 0));
  }
  await new EthNativeSigner(acc, { rest: NET.rest, signMode: "hybrid" }).resolveSignBytesVersion(NET.chainId);
}

/**
 * Re-read the account's sequence and adopt it when the chain is ahead of this process's count. The
 * count goes stale when a losing challenge still uses up a sequence but its broadcast reports an
 * error, or when another process signs with the same key; a stale count costs a clash and a retry,
 * about half a second, in the one moment that decides a fraud race (setoff-1 batch 8, 28 Nov).
 * A lower read is ignored: the REST node can lag a block behind.
 */
export async function resyncSequence(acc: UnifiedAccount): Promise<void> {
  const read = await accountSeq(acc.cosmos).catch(() => undefined);
  if (!read) return;
  accountNumbers.set(acc.cosmos, read.accountNumber);
  const known = nextSeq.get(acc.cosmos);
  if (known === undefined || read.sequence > known) nextSeq.set(acc.cosmos, read.sequence);
}

const freshTimers = new Map<string, ReturnType<typeof setInterval>>();
/** Keep the sequence count true in the background (one light read every `everyMs`), so a challenge signs right first time. */
export function keepSequenceFresh(acc: UnifiedAccount, everyMs = 45_000): void {
  if (freshTimers.has(acc.cosmos)) return;
  const t = setInterval(() => void resyncSequence(acc), everyMs);
  (t as any).unref?.();
  freshTimers.set(acc.cosmos, t);
}

/**
 * Gas for a fraud proof. A proof carries every inbox entry of the batch, so its size, and the chain's
 * per-byte charge for it, grows with the batch: lazarus-1 batch 2 (64 entries, 28 Nov) needed about
 * 2 million gas and a fixed 1.2 million failed. The fee stays small (0.15 uqor per gas).
 */
export function challengeGas(proof: unknown): number {
  const bytes = JSON.stringify(proof, (_k, v) => (typeof v === "bigint" ? v.toString() : v instanceof Uint8Array ? Buffer.from(v).toString("base64") : v)).length;
  return Math.max(1_200_000, 1_500_000 + bytes * 25);
}

/** Send, and if the chain reports out of gas, send once more with three times what it used. */
export async function sendWithGasRetry(acc: UnifiedAccount, messages: EncodeObject[], opts: { gas: number; log?: (m: string) => void }) {
  try {
    return await sendNative(acc, messages, opts);
  } catch (e: any) {
    const used = Number(String(e?.message).match(/gasUsed:\s*(\d+)/)?.[1]);
    if (!/out of gas/i.test(String(e?.message)) || !Number.isFinite(used)) throw e;
    const gas = Math.ceil(Math.max(used, opts.gas) * 3);
    opts.log?.(`out of gas at ${opts.gas.toLocaleString("en-US")} (used ${used.toLocaleString("en-US")}); sending again with ${gas.toLocaleString("en-US")}`);
    return sendNative(acc, messages, { ...opts, gas });
  }
}

/** Sign and broadcast native messages from a unified account. Throws on a non-zero code. */
// The next sequence this process expects for each account. The REST node can lag a block behind a
// transaction the account just sent, so a fresh read alone can hand back a used sequence; in a fraud
// race that costs a failed broadcast and a retry while another challenger lands first.
const nextSeq = new Map<string, number>();
const accountNumbers = new Map<string, number>();

let signBytes: Promise<SignBytesVersion> | undefined;

export async function sendNative(
  acc: UnifiedAccount,
  messages: EncodeObject[],
  opts: { gas?: number; classical?: boolean; memo?: string; log?: (m: string) => void } = {},
) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await sendOnce(acc, messages, opts);
    } catch (e: any) {
      const msg = String(e?.message);
      if (attempt < 4 && /sequence mismatch|incorrect account sequence/i.test(msg)) {
        // the chain says which sequence it wants: use it at once rather than re-reading after a pause
        const expected = Number(msg.match(/expected (\d+)/i)?.[1]);
        if (Number.isInteger(expected)) nextSeq.set(acc.cosmos, expected);
        opts.log?.(`sequence clash for ${acc.cosmos} (attempt ${attempt + 1}); retrying${Number.isInteger(expected) ? ` at once with ${expected}` : ""}`);
        if (!Number.isInteger(expected) || attempt > 0) await new Promise((r) => setTimeout(r, 1500 + attempt * 1500));
        continue;
      }
      // the transaction may still have used up its sequence on chain: re-read in the background
      void resyncSequence(acc);
      throw e;
    }
  }
}

async function sendOnce(acc: UnifiedAccount, messages: EncodeObject[], opts: { gas?: number; classical?: boolean; memo?: string; log?: (m: string) => void }) {
  // once this process knows the account, sign from its own count: no API read, so a rate limit
  // cannot delay a challenge. A clash (another process used the account) names the right number.
  const known = nextSeq.get(acc.cosmos), num = accountNumbers.get(acc.cosmos);
  let seq: { accountNumber: number; sequence: number };
  if (known !== undefined && num !== undefined) seq = { accountNumber: num, sequence: known };
  else {
    const read = await accountSeq(acc.cosmos);
    if (!read) throw new Error(`${acc.cosmos} does not exist on chain yet: fund it first`);
    accountNumbers.set(acc.cosmos, read.accountNumber);
    seq = { ...read, sequence: Math.max(read.sequence, known ?? 0) };
  }
  const gas = opts.gas ?? 600_000;
  // The SDK registry predates the v3.2.8 rollup messages; the RDK's registry knows all of them.
  const rdk = messages.some((m) => m.typeUrl.startsWith("/qorechain.rdk."));
  // the chain's sign-bytes form only changes with a chain upgrade: ask once per process instead of
  // once a minute (the SDK's default), so a rate limit on the public API cannot block a transaction
  signBytes ??= (async () => {
    for (let i = 0; ; i++) {
      try { return await resolveSignBytesVersion({ chainId: NET.chainId, rest: NET.rest, ttlMs: 6 * 3600_000 }); }
      catch (e) { if (i >= 5) throw e; await new Promise((r) => setTimeout(r, 2000 * (i + 1))); }
    }
  })().catch((e) => { signBytes = undefined; throw e; });
  const signBytesVersion = await signBytes;
  const signer = new EthNativeSigner(acc, {
    rest: NET.rest,
    signBytesVersion,
    signMode: opts.classical ? "classical" : "hybrid",
    ...(rdk ? { registry: createRdkRegistry() as any } : {}),
  });
  (opts as any).log?.(`broadcasting from ${acc.cosmos} with sequence ${seq.sequence}`);
  const res = await signer.signAndBroadcast(await getTransport(), {
    chainId: NET.chainId,
    accountNumber: seq.accountNumber,
    sequence: seq.sequence,
    fee: { amount: [{ denom: "uqor", amount: String(Math.ceil(gas * 0.15)) }], gas: String(gas) },
    messages,
    memo: opts.memo,
  });
  nextSeq.set(acc.cosmos, seq.sequence + 1); // the sequence was consumed, whatever the result
  if (res.code !== 0) throw new Error(`tx ${res.transactionHash} failed (code ${res.code}): ${res.rawLog ?? ""}`);
  return res;
}

/** Register the account's ML-DSA-87 key with a proof of possession (the one bootstrap-exempt classical tx). */
export async function registerPqc(acc: UnifiedAccount) {
  const proofOfPossession = signProofOfPossession({ chainId: NET.chainId, account: acc.cosmos, keypair: acc.pqc });
  const msg = buildRegisterPqcKeyMsg(acc.cosmos, { pqcKeypair: acc.pqc, proofOfPossession });
  return sendNative(acc, [msg], { classical: true, gas: 700_000 });
}

export function explorerTx(hash: string) {
  return `${NET.explorer}/tx/${hash}`;
}
