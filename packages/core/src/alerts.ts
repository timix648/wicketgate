// Rollup alerts, signed post-quantum. When a Wicketgate watcher finds a batch that does not match
// its re-execution (or that the chain rejected), it sends the rollup's subscribers an alert signed
// with the watcher's ML-DSA-87 key. A recipient verifies it against the key the chain itself holds
// for that watcher (/qorechain/pqc/v1/account/{address}, registered with proof of possession), so it
// never has to trust Wicketgate's servers or the transport.
import { mldsa87 } from "@qorechain/pqc";

export const ALERT_DOMAIN = "wicketgate-alert-v1";

export interface RollupAlert {
  version: 1;
  chainId: string;
  rollupId: string;
  batchIndex: number;
  /** "mismatch": the batch's roots differ from re-execution; "rejected-on-chain": the chain rejected it (fraud proven). */
  verdict: "mismatch" | "rejected-on-chain";
  detail: string;
  claimed: { stateRoot: string; withdrawalsRoot: string };
  submitter?: string;
  challengeTx?: string;
  detectedAt: string;
  /** The watcher's qor1 address; its ML-DSA-87 key is read from the chain to verify. */
  watcher: string;
}

/** The exact bytes signed: a domain tag, then the alert's fields in a fixed order. */
export function alertSignBytes(a: RollupAlert): Uint8Array {
  const fields = [ALERT_DOMAIN, a.version, a.chainId, a.rollupId, a.batchIndex, a.verdict, a.detail, a.claimed.stateRoot, a.claimed.withdrawalsRoot, a.submitter ?? "", a.challengeTx ?? "", a.detectedAt, a.watcher];
  return new TextEncoder().encode(JSON.stringify(fields));
}

export function signAlert(a: RollupAlert, mldsaSecretKey: Uint8Array): string {
  return Buffer.from(mldsa87.sign(mldsaSecretKey, alertSignBytes(a))).toString("base64");
}

/** Verify an alert against the watcher's ML-DSA-87 key as registered on chain. */
export async function verifyAlert(a: RollupAlert, signatureB64: string, rest: string, fetchImpl: typeof fetch = fetch): Promise<{ valid: boolean; reason?: string }> {
  const r = await fetchImpl(`${rest.replace(/\/$/, "")}/qorechain/pqc/v1/account/${a.watcher}`);
  if (!r.ok) return { valid: false, reason: `the chain has no post-quantum key for ${a.watcher} (${r.status})` };
  const acc = (await r.json()).account;
  if (!acc?.public_key) return { valid: false, reason: "no public key on chain" };
  if (acc.possession_proven !== true) return { valid: false, reason: "the watcher's key was not registered with proof of possession" };
  const pk = Uint8Array.from(Buffer.from(acc.public_key, "base64"));
  const ok = mldsa87.verify(pk, alertSignBytes(a), Uint8Array.from(Buffer.from(signatureB64, "base64")));
  return ok ? { valid: true } : { valid: false, reason: "the ML-DSA-87 signature does not match this alert and the watcher's on-chain key" };
}

// ---------------------------------------------------------------- sealed alerts (QoreSeal, ML-KEM-1024)

export const SEALED_ALERT_PURPOSE = "wicketgate-alert";

/**
 * Seal an alert (and the watcher's signature over it) to a subscriber's ML-KEM-1024 key from the
 * chain's KEM registry, so only that subscriber can read it. They open it with their key, then
 * verify the signature with verifyAlert as for a plain alert.
 */
export async function sealAlert(alert: RollupAlert, signatureB64: string, sealTo: string, rest: string): Promise<string> {
  const { seal, envelopeToText } = await import("@qorechain/qoreseal");
  const { fetchMlkemPublicKey } = await import("@qorechain/qoreseal/network");
  const pk = await fetchMlkemPublicKey({ rest, address: sealTo });
  const env = seal({ chainId: alert.chainId, purpose: SEALED_ALERT_PURPOSE, mode: "mlkem", recipients: [{ mlkemPublicKey: pk }], plaintext: new TextEncoder().encode(JSON.stringify({ alert, signature: signatureB64 })) });
  return envelopeToText(env);
}

export async function openSealedAlert(text: string, chainId: string, keys: { mlkemSecretKey: Uint8Array; mlkemPublicKey: Uint8Array } & Record<string, unknown>): Promise<{ alert: RollupAlert; signature: string }> {
  const { open, envelopeFromText } = await import("@qorechain/qoreseal");
  const plain = open({ chainId, purpose: SEALED_ALERT_PURPOSE, envelope: envelopeFromText(text), keys: keys as any });
  return JSON.parse(new TextDecoder().decode(plain));
}
