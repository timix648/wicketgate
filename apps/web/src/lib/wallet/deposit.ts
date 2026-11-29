// Depositing into a rollup when QoreX cannot sign the deposit.
//
// QoreX signs only the message types it can display, and /qorechain.rdk.v1.MsgDepositToRollup is not
// one of them yet (QoreX 0.4.5: "QoreX cannot show what ... does, so it will not sign it"). QoreChain's
// docs give no other way for a site to sign one, so the deposit is made in two signed steps instead:
//
//   1. QoreX signs a plain QOR transfer (a message it shows) of the amount plus a small fee buffer,
//      from the user's wallet to this rollup account's deposit key.
//   2. The deposit key, made in this browser from the rollup account's own seed, signs
//      MsgDepositToRollup with a hybrid secp256k1 + ML-DSA-87 signature (registering its ML-DSA-87
//      key the first time), crediting the user's own rollup account.
//
// The deposit key holds money only between the two steps (the unspent fee buffer goes straight back), it is restored by the same backup file as
// the rollup key, and it is used for nothing but deposits into this account. When QoreX can sign the
// deposit itself, the wallet uses QoreX directly and this path is never taken.
import { createRdkRegistry, depositToRollupMsg } from "@qorechain/rdk";
import {
  buildHybridTx,
  buildRegisterPqcKeyMsg,
  directSignerFromPrivateKey,
  generatePqcKeypair,
  qorechainRegistry,
  signProofOfPossession,
  type PqcKeypair,
} from "@qorechain/sdk";
import { getQorexNative } from "@qorechain/qorex-types";
import { NET } from "../config";
import type { Unlocked } from "./vault";

/** The chain's REST API through the app's narrow relay (the API sends no CORS headers). */
const REST = typeof window === "undefined" ? NET.rest : `${window.location.origin}/api/chain`;
const GAS_PRICE = 0.15; // uqor per gas
/** Fee buffer sent with the deposit: the deposit transaction's fee, with room to spare. */
export const DEPOSIT_FEE_UQOR = 150_000n;
/** Extra sent the first time: registering the deposit key's ML-DSA-87 key. */
export const REGISTER_FEE_UQOR = 400_000n; // measured 0.29 QOR on testnet, 29 Nov

export type DepositStage = "transfer" | "register" | "deposit";

export interface DepositKey {
  address: string;
  privateKey: Uint8Array;
  pqc: PqcKeypair;
}

const sha256 = async (tag: string, seed: Uint8Array) =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array([...new TextEncoder().encode(tag), ...seed])));

/** This rollup account's deposit key on QoreChain: deterministic from its seed, never stored on its own. */
export async function depositKey(keys: Unlocked): Promise<DepositKey> {
  const privateKey = await sha256("secp256k1:", keys.depositSeed);
  const signer = await directSignerFromPrivateKey(privateKey, "qor");
  const [acct] = await signer.getAccounts();
  const pqc = generatePqcKeypair(await sha256("ml-dsa-87:", keys.depositSeed));
  return { address: acct.address, privateKey, pqc };
}

async function rest<T>(path: string, body?: unknown): Promise<{ ok: boolean; status: number; json: T }> {
  const r = await fetch(`${REST}/${path}`, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : { cache: "no-store" });
  const text = await r.text();
  let json: T;
  try {
    json = JSON.parse(text) as T;
  } catch {
    json = { message: text.slice(0, 200) } as T;
  }
  return { ok: r.ok, status: r.status, json };
}

export async function balanceUqor(address: string): Promise<bigint> {
  const r = await rest<{ balances?: { denom: string; amount: string }[] }>(`cosmos/bank/v1beta1/balances/${address}`);
  return BigInt(r.json.balances?.find((b) => b.denom === "uqor")?.amount ?? "0");
}

/** Whether the chain already holds this account's ML-DSA-87 key. */
async function pqcRegistered(address: string): Promise<boolean> {
  const r = await rest<{ account?: { public_key?: string } }>(`qorechain/pqc/v1/account/${address}`);
  return r.ok && !!r.json.account;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));

/** Waits until a transaction is in a block; throws if it failed there. */
async function confirmed(hash: string, what: string): Promise<number> {
  for (let i = 0; i < 45; i++) {
    await sleep(2000);
    const t = await rest<{ tx_response?: { code: number; height: string; raw_log?: string } }>(`cosmos/tx/v1beta1/txs/${hash}`);
    const r = t.json.tx_response;
    if (!t.ok || !r) continue;
    if (r.code) throw new Error(`The ${what} failed on chain (code ${r.code}): ${r.raw_log ?? ""}`);
    return Number(r.height);
  }
  throw new Error(`The ${what} (${hash}) is not confirmed yet; check again in a minute`);
}

/** Sign `messages` from the deposit key, hybrid secp256k1 + ML-DSA-87, simulate for gas, broadcast, wait. */
async function sendFromDepositKey(k: DepositKey, messages: { typeUrl: string; value: unknown }[], opts: { registry: any; registering: boolean; what: string }) {
  const info = await rest<{ account?: { account_number: string; sequence: string } }>(`cosmos/auth/v1beta1/accounts/${k.address}`);
  if (!info.json.account) throw new Error("The deposit key has no QOR yet");
  const signer = await directSignerFromPrivateKey(k.privateKey, "qor");
  const build = (gas: number) =>
    buildHybridTx({
      registry: opts.registry,
      signer,
      pqcKeypair: k.pqc,
      includePqcPublicKey: opts.registering,
      messages: messages as any,
      fee: { amount: [{ denom: "uqor", amount: String(Math.ceil(gas * GAS_PRICE)) }], gas: String(gas) },
      chainId: NET.chainId,
      accountNumber: BigInt(info.json.account!.account_number),
      sequence: BigInt(info.json.account!.sequence),
      rest: REST,
    });
  const sim = await rest<{ gas_info?: { gas_used: string }; message?: string }>("cosmos/tx/v1beta1/simulate", { tx_bytes: b64((await build(1_500_000)).txRawBytes) });
  if (!sim.ok || !sim.json.gas_info) throw new Error(`QoreChain refused the ${opts.what}: ${sim.json.message ?? `HTTP ${sim.status}`}`);
  const gas = Math.ceil(Number(sim.json.gas_info.gas_used) * 1.3) + 5_000;
  const sent = await rest<{ tx_response?: { txhash: string; code: number; raw_log?: string }; message?: string }>("cosmos/tx/v1beta1/txs", {
    tx_bytes: b64((await build(gas)).txRawBytes),
    mode: "BROADCAST_MODE_SYNC",
  });
  const res = sent.json.tx_response;
  if (!sent.ok || !res) throw new Error(`Could not send the ${opts.what}: ${sent.json.message ?? `HTTP ${sent.status}`}`);
  if (res.code) throw new Error(`QoreChain refused the ${opts.what} (code ${res.code}): ${res.raw_log ?? ""}`);
  await confirmed(res.txhash, opts.what);
  return res.txhash;
}

/**
 * Send whatever is left on the deposit key, less the fee of this transfer, back to the user's QoreX
 * address, so the key holds nothing between deposits. Skipped when the rest would not cover the fee.
 */
async function returnLeftover(k: DepositKey, to: string): Promise<string | undefined> {
  const left = await balanceUqor(k.address);
  const info = await rest<{ account?: { account_number: string; sequence: string } }>(`cosmos/auth/v1beta1/accounts/${k.address}`);
  if (!info.json.account || left <= 0n) return undefined;
  const signer = await directSignerFromPrivateKey(k.privateKey, "qor");
  const build = (gas: number, amount: bigint) =>
    buildHybridTx({
      registry: qorechainRegistry() as any,
      signer,
      pqcKeypair: k.pqc,
      includePqcPublicKey: false,
      messages: [{ typeUrl: "/cosmos.bank.v1beta1.MsgSend", value: { fromAddress: k.address, toAddress: to, amount: [{ denom: "uqor", amount: amount.toString() }] } }] as any,
      fee: { amount: [{ denom: "uqor", amount: String(Math.ceil(gas * GAS_PRICE)) }], gas: String(gas) },
      chainId: NET.chainId,
      accountNumber: BigInt(info.json.account!.account_number),
      sequence: BigInt(info.json.account!.sequence),
      rest: REST,
    });
  const sim = await rest<{ gas_info?: { gas_used: string } }>("cosmos/tx/v1beta1/simulate", { tx_bytes: b64((await build(400_000, 1n)).txRawBytes) });
  if (!sim.json.gas_info) return undefined;
  const gas = Math.ceil(Number(sim.json.gas_info.gas_used) * 1.3) + 5_000;
  const fee = BigInt(Math.ceil(gas * GAS_PRICE));
  if (left <= fee * 2n) return undefined; // not worth a transaction
  const sent = await rest<{ tx_response?: { txhash: string; code: number } }>("cosmos/tx/v1beta1/txs", { tx_bytes: b64((await build(gas, left - fee)).txRawBytes), mode: "BROADCAST_MODE_SYNC" });
  const res = sent.json.tx_response;
  if (!res || res.code) return undefined;
  await confirmed(res.txhash, "return of the leftover").catch(() => undefined);
  return res.txhash;
}

/** True when QoreX refused the deposit only because it cannot display the message type. */
export const qorexCannotShowDeposit = (e: unknown) => /cannot show what \/qorechain\.rdk\.v1\.MsgDepositToRollup/.test(String((e as any)?.message ?? e));

/**
 * Deposit `amountUqor` into the rollup account through its deposit key: QoreX signs the transfer of the
 * amount (plus fees, less anything already on the key), then the key signs the deposit.
 */
export async function depositThroughKey(input: {
  keys: Unlocked;
  native: string;
  rollupId: string;
  amountUqor: bigint;
  onStage?: (stage: DepositStage, detail?: string) => void;
}): Promise<{ depositKey: string; transferTx?: string; registerTx?: string; depositTx: string; returnTx?: string }> {
  const k = await depositKey(input.keys);
  const registered = await pqcRegistered(k.address);
  const need = input.amountUqor + DEPOSIT_FEE_UQOR + (registered ? 0n : REGISTER_FEE_UQOR);
  const have = await balanceUqor(k.address);
  // QoreX signs a plain transfer to the deposit key: a message it can show
  const fund = async (amount: bigint, target: bigint) => {
    input.onStage?.("transfer", k.address);
    const n = getQorexNative();
    if (!n) throw new Error("QoreX is not installed in this browser");
    const msg = qorechainRegistry().encodeAsAny({
      typeUrl: "/cosmos.bank.v1beta1.MsgSend",
      value: { fromAddress: input.native, toAddress: k.address, amount: [{ denom: "uqor", amount: amount.toString() }] },
    });
    const res = await n.signAndBroadcast({ chainId: NET.chainId, messages: [{ typeUrl: msg.typeUrl, value: msg.value }], memo: `Wicketgate deposit into ${input.rollupId}`.slice(0, 256) });
    if (res.code !== 0) throw new Error(`The chain refused the transfer (code ${res.code}, transaction ${res.txHash})`);
    for (let i = 0; i < 30 && (await balanceUqor(k.address)) < target; i++) await sleep(2000);
    return res.txHash;
  };
  let transferTx: string | undefined;
  if (have < need) transferTx = await fund(need - have, need);
  let registerTx: string | undefined;
  if (!registered) {
    input.onStage?.("register");
    const pop = signProofOfPossession({ chainId: NET.chainId, account: k.address, keypair: k.pqc });
    registerTx = await sendFromDepositKey(k, [buildRegisterPqcKeyMsg(k.address, { pqcKeypair: k.pqc, proofOfPossession: pop }) as any], {
      registry: qorechainRegistry(),
      registering: true,
      what: "key registration",
    });
  }
  // registration fees vary: if what is left cannot cover the deposit, ask QoreX for the difference
  const left = await balanceUqor(k.address);
  if (left < input.amountUqor + DEPOSIT_FEE_UQOR) transferTx = await fund(input.amountUqor + DEPOSIT_FEE_UQOR - left, input.amountUqor + DEPOSIT_FEE_UQOR);
  input.onStage?.("deposit");
  const account = Uint8Array.from(input.keys.accountId.match(/../g)!.map((x) => parseInt(x, 16)));
  const depositTx = await sendFromDepositKey(k, [depositToRollupMsg({ depositor: k.address, rollupId: input.rollupId, account, amount: input.amountUqor.toString() }) as any], {
    registry: createRdkRegistry(),
    registering: false,
    what: "deposit",
  });
  // the key keeps nothing between deposits: the fee buffer not spent goes back to the user's wallet
  const returnTx = await returnLeftover(k, input.native).catch(() => undefined);
  return { depositKey: k.address, transferTx, registerTx, depositTx, returnTx };
}
