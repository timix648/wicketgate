import { expect, it } from "vitest";
import { warmUpFraudPath } from "../src/watcher.js";
it("warms the fraud path up: a correctly hashed wrong batch is proven wrong", () => {
  expect(warmUpFraudPath()).toBeGreaterThanOrEqual(0); // throws if the proof did not hold
});
