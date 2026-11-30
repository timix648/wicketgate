import { describe, expect, it } from "vitest";
import { challengeGas } from "../src/chain.js";

describe("challengeGas", () => {
  it("keeps the old floor for a small proof", () => {
    expect(challengeGas({ entries: ["aa"] })).toBeGreaterThanOrEqual(1_200_000);
  });
  it("grows with the proof: a 64-entry proof like lazarus-1 batch 2 gets well over the 2 million it needed", () => {
    const entry = "x".repeat(1_100); // a posted inbox entry of about a kilobyte
    const big = { entries: Array.from({ length: 64 }, () => entry), witness: "y".repeat(20_000) };
    expect(challengeGas(big)).toBeGreaterThan(3_000_000);
    expect(challengeGas(big)).toBeGreaterThan(challengeGas({ entries: [entry] }));
  });
  it("handles bigints and bytes inside the proof", () => {
    expect(() => challengeGas({ n: 5n, b: new Uint8Array([1, 2, 3]) })).not.toThrow();
  });
});
