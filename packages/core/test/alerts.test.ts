// Rollup alerts: signed with a watcher's ML-DSA-87 key, verified against the key the chain holds.
import { describe, expect, it } from "vitest";
import { mldsa87 } from "@qorechain/pqc";
import { signAlert, verifyAlert, type RollupAlert } from "../src/alerts.ts";

const kp = mldsa87.keygen();
const alert: RollupAlert = {
  version: 1, chainId: "qorechain-diana", rollupId: "some-rollup", batchIndex: 12, verdict: "mismatch",
  detail: "withdrawals root differs from re-execution", claimed: { stateRoot: "0xaa", withdrawalsRoot: "0xbb" },
  detectedAt: "2026-11-24T00:00:00Z", watcher: "qor1watcher",
};
const chain = (pk: Uint8Array, proven = true) => (async () => new Response(JSON.stringify({ account: { public_key: Buffer.from(pk).toString("base64"), possession_proven: proven } }), { status: 200 })) as unknown as typeof fetch;

describe("rollup alerts", () => {
  const sig = signAlert(alert, kp.secretKey);
  it("verifies against the watcher's on-chain key", async () => {
    expect(await verifyAlert(alert, sig, "https://rest", chain(kp.publicKey))).toEqual({ valid: true });
  });
  it("rejects any changed field", async () => {
    for (const changed of [{ ...alert, batchIndex: 13 }, { ...alert, rollupId: "other" }, { ...alert, verdict: "rejected-on-chain" as const }, { ...alert, claimed: { ...alert.claimed, stateRoot: "0xcc" } }]) {
      expect((await verifyAlert(changed, sig, "https://rest", chain(kp.publicKey))).valid).toBe(false);
    }
  });
  it("rejects a signature by another key", async () => {
    const other = mldsa87.keygen();
    expect((await verifyAlert(alert, signAlert(alert, other.secretKey), "https://rest", chain(kp.publicKey))).valid).toBe(false);
  });
  it("rejects a key registered without proof of possession", async () => {
    expect((await verifyAlert(alert, sig, "https://rest", chain(kp.publicKey, false))).reason).toMatch(/possession/);
  });
});
