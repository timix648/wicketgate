import { describe, expect, it } from "vitest";
import { keccak256, toHex, type Address, type Hex } from "viem";
import { callsFromSignedPlan, checkSignedPlan, planLane, qorexDomain, toSignedPlan } from "../src/lane-plan.ts";

const HUB = "0xc207aa4164db02eba86267acb519f979c0d1afee" as Address;
const OPENER = "0x5697D0d3612000a7937Aa7e51826A3a33cEE38CD" as Address;
const CO = "0x55f9F01f00AE56078E9B3F0F27F222C89CfE7Ef8" as Address;
const input = { evmChainId: 9800, hub: HUB, rollupId: "wicketgate-pay", opener: OPENER, coAdmin: CO, existingLanes: 0, registryCode: "0x6080aa" as Hex, poolCode: "0x6080bb" as Hex, deadline: 2_000_000_000n };
const sig = (c: string) => (`0x${c.repeat(4627 * 2)}`) as Hex;
const plan = planLane(input);
const signed = toSignedPlan(plan, input, [sig("b"), sig("c"), sig("d")]);
const want = { evmChainId: 9800, hub: HUB, rollupId: "wicketgate-pay", opener: OPENER };

describe("lane plan", () => {
  it("passes its own check", () => expect(checkSignedPlan(signed, want)).toBeUndefined());
  it("rebuilds exactly the same four calls in the browser", () => {
    const a = [sig("1"), sig("2"), sig("3")];
    expect(callsFromSignedPlan(signed, a)).toEqual(plan.calls(a, signed.sigsB));
  });
  it("is deterministic: the same inputs give the same addresses", () => {
    const again = planLane(input);
    expect([again.pool, again.registry]).toEqual([plan.pool, plan.registry]);
    expect(planLane({ ...input, existingLanes: 1 }).pool).not.toBe(plan.pool);
  });
  it("refuses a plan for someone else", () => expect(checkSignedPlan(signed, { ...want, opener: CO })).toMatch(/different opener/));
  it("refuses another rollup", () => expect(checkSignedPlan(signed, { ...want, rollupId: "sdiqt-1" })).toMatch(/different rollup/));
  it("refuses another hub", () => expect(checkSignedPlan(signed, { ...want, hub: CO })).toMatch(/different LaneHub/));
  it("refuses a message that does not match the terms", () => {
    const bad = { ...signed, actions: signed.actions.map((x: (typeof signed.actions)[number], k: number) => (k === 1 ? { ...x, message: (x.message.slice(0, 100) + (x.message[100] === "f" ? "0" : "f") + x.message.slice(101)) as Hex } : x)) };
    expect(checkSignedPlan(bad, want)).toMatch(/setLane message/);
  });
  it("refuses an openLane call that makes someone else admin A", () => {
    const other = toSignedPlan(planLane({ ...input, opener: CO, coAdmin: OPENER }), { ...input, opener: CO, coAdmin: OPENER }, signed.sigsB);
    const mixed = { ...signed, openLaneData: other.openLaneData };
    expect(checkSignedPlan(mixed, want)).toMatch(/admin|co-admin/);
  });
  it("refuses an openLane call for another rollup", () => {
    const other = toSignedPlan(planLane({ ...input, rollupId: "sdiqt-1" }), { ...input, rollupId: "sdiqt-1" }, signed.sigsB);
    expect(checkSignedPlan({ ...signed, openLaneData: other.openLaneData }, want)).toMatch(/different rollup/);
  });
  it("names QoreX's message domain", () => expect(qorexDomain("qorechain-diana")).toBe("qorechain-msg-v1|qorechain-diana|"));
  it("keys the rollup the way the contracts do", () => expect(signed.rollupKey).toBe(keccak256(toHex("wicketgate-pay"))));
});
