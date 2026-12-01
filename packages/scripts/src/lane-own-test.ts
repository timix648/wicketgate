// Live test of "open a lane in your own name from QoreX" (LaneHub v2), in two phases around the
// browser, which holds the opener's QoreX:
//   npx tsx src/lane-own-test.ts plan <rollup-id> <opener 0x..> <opener qor1..>   -> /tmp/lane-own/plan.json
//   npx tsx src/lane-own-test.ts tx                                                -> /tmp/lane-own/tx.json
// Phase 1 plans the lane and has the co-admin (LANE_B, a team key) sign its half of the three setup
// actions. The browser then has QoreX sign the same three messages and writes /tmp/lane-own/sigs.json.
// Phase 2 builds the one native transaction: four MsgCrossVMCall messages (open, setPool, setLane, setRisk).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { hexToBytes, keccak256, toHex, type Address, type Hex } from "viem";
import { qorechainRegistry } from "@qorechain/sdk";
import { account, NET } from "@wicketgate/core/env";
import { artifact, pqSign, publicClient } from "@wicketgate/core/evm";
import { planLane } from "@wicketgate/core/lane-plan";

const ROOT = new URL("../../../", import.meta.url);
const DIR = "/tmp/lane-own";
const hub = JSON.parse(readFileSync(new URL("deployments/lanehub-v2.json", ROOT), "utf8")).hub as Address;
const rawCode = (name: string) => JSON.parse(readFileSync(new URL(`contracts/out/${name}.sol/${name}.json`, ROOT), "utf8")).bytecode.object as Hex;
const [cmd, rollupId, opener, openerQor] = process.argv.slice(2);
mkdirSync(DIR, { recursive: true });

async function plan() {
  const co: any = await account("LANE_B");
  const existing = ((await publicClient.readContract({ address: hub, abi: artifact("LaneHub").abi, functionName: "lanesOf", args: [keccak256(toHex(rollupId))] })) as any[]).length;
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 3600);
  const p = planLane({ evmChainId: NET.evmChainId, hub, rollupId, opener: opener as Address, coAdmin: co.evm, existingLanes: existing, registryCode: rawCode("WatcherRegistry"), poolCode: rawCode("ExitPool"), deadline });
  const sigsB = p.actions.map((a) => pqSign(co, a.message));
  writeFileSync(`${DIR}/plan.json`, JSON.stringify({ rollupId, opener, openerQor, coAdmin: co.evm, existing, deadline: String(deadline), hub, registry: p.registry, pool: p.pool, actions: p.actions, sigsB }, null, 1));
  console.log(`planned lane ${existing + 1} for ${rollupId}: registry ${p.registry}, pool ${p.pool}; co-admin ${co.evm} signed 3 actions`);
}

async function tx() {
  const s = JSON.parse(readFileSync(`${DIR}/plan.json`, "utf8"));
  const sigsA = JSON.parse(readFileSync(`${DIR}/sigs.json`, "utf8")) as Hex[];
  const p = planLane({ evmChainId: NET.evmChainId, hub: s.hub, rollupId: s.rollupId, opener: s.opener, coAdmin: s.coAdmin, existingLanes: s.existing, registryCode: rawCode("WatcherRegistry"), poolCode: rawCode("ExitPool"), deadline: BigInt(s.deadline) });
  if (p.pool !== s.pool) throw new Error("plan changed between phases");
  const reg = qorechainRegistry();
  const msgs = p.calls(sigsA, s.sigsB).map((c) => {
    const any = reg.encodeAsAny({ typeUrl: "/qorechain.crossvm.v1.MsgCrossVMCall", value: { sender: s.openerQor, sourceVm: "cosmwasm", targetVm: "evm", targetContract: c.to, payload: hexToBytes(c.data), funds: [], async: false } });
    return { typeUrl: any.typeUrl, value: Buffer.from(any.value).toString("hex") };
  });
  writeFileSync(`${DIR}/tx.json`, JSON.stringify(msgs));
  console.log(`built one transaction with ${msgs.length} cross-VM calls`);
}

if (cmd === "plan") await plan();
else if (cmd === "tx") await tx();
else throw new Error("usage: plan <rollup> <opener 0x> <opener qor1> | tx");
