// wicketgate-operator --rollup <id> [--as ADMIN_A] [--bond <QOR>] [--interval s] [--once]
//   [--relay-only --seal-as ADMIN_A]: only drain the app's queues (post users' transactions, pay their
//   exits), never batch or settle, sending from --as; the sealed requests are opened with --seal-as's
//   ML-KEM key, which sends nothing. Lets a second app (the private preview) be served beside the
//   live operator without the two sharing a transaction sequence.
// wicketgate-operator --rollup all --relay-only --seal-as ADMIN_A --as <ROLE> [--skip id,id] [--interval s]
//   serves every active qledger-v1 rollup that has no operator of ours (the --skip list): posts users'
//   transactions and pays their exits (pre-confirmed or batch-confirmed). One request to the app per
//   poll covers all of them.
// Relay queue settings come from the environment: WICKETGATE_RELAY_URL, WICKETGATE_RELAY_TOKEN.
import { account, type Role } from "@wicketgate/core/env";
import { Operator } from "./operator.js";
import { discoverRollups } from "@wicketgate/core/preconf-policy";

function arg(name: string, fallback?: string) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
}

async function main() {
  const rollupId = arg("rollup");
  if (!rollupId) throw new Error("--rollup <id> is required");
  if (rollupId === "all") return multiRelay();
  const me = await account((arg("as", "ADMIN_A") as Role));
  const sealAs = arg("seal-as");
  const op = new Operator({
    rollupId, me, relayUrl: process.env.WICKETGATE_RELAY_URL, relayToken: process.env.WICKETGATE_RELAY_TOKEN,
    relayOnly: process.argv.includes("--relay-only"),
    ...(sealAs ? { sealAs: await account(sealAs as Role) } : {}),
  });
  const bond = arg("bond");
  if (bond) await op.bond(BigInt(Math.round(Number(bond) * 1e6)));
  const interval = Number(arg("interval", "20")) * 1000;
  console.log(`wicketgate operator: rollup=${rollupId} as ${me.cosmos}`);
  for (;;) {
    await op.round().catch((e) => console.error(`round failed: ${e?.message ?? e}`));
    if (process.argv.includes("--once")) break;
    await new Promise((r) => setTimeout(r, interval));
  }
}
/** Relay for every rollup with no operator of ours, polling the app once for all of them. */
async function multiRelay() {
  const url = process.env.WICKETGATE_RELAY_URL, token = process.env.WICKETGATE_RELAY_TOKEN;
  if (!url) throw new Error("WICKETGATE_RELAY_URL is required");
  const me = await account(arg("as", "ADMIN_A") as Role);
  const sealAs = arg("seal-as") ? await account(arg("seal-as") as Role) : undefined;
  const skip = new Set((arg("skip", "") ?? "").split(",").filter(Boolean));
  const interval = Number(arg("interval", "30")) * 1000;
  const ops = new Map<string, Operator>();
  let ids: string[] = [], lastDiscover = 0;
  console.log(`wicketgate relay for every rollup without our operator, as ${me.cosmos}; skipping ${[...skip].join(", ") || "none"}`);
  for (;;) {
    try {
      if (Date.now() - lastDiscover > 10 * 60_000) {
        ids = (await discoverRollups()).map((r) => r.rollupId).filter((id) => !skip.has(id));
        lastDiscover = Date.now();
        console.log(`${new Date().toISOString()} serving ${ids.length} rollups: ${ids.join(", ")}`);
      }
      const res = await fetch(`${url}/queues?rollupIds=${ids.map(encodeURIComponent).join(",")}`, { headers: token ? { authorization: `Bearer ${token}` } : {} });
      if (!res.ok) throw new Error(`queues answered ${res.status}`);
      const q = (await res.json()) as { relay: Record<string, any[]>; exits: Record<string, any[]> };
      for (const id of new Set([...Object.keys(q.relay ?? {}), ...Object.keys(q.exits ?? {})])) {
        let op = ops.get(id);
        if (!op) { op = new Operator({ rollupId: id, me, relayUrl: url, relayToken: token, relayOnly: true, ...(sealAs ? { sealAs } : {}) }); ops.set(id, op); }
        await op.drain(q.relay?.[id] ?? [], q.exits?.[id] ?? []);
      }
    } catch (e: any) {
      console.error(`${new Date().toISOString()} relay poll failed: ${e?.message ?? e}`);
    }
    await new Promise((r) => setTimeout(r, interval));
  }
}

main().catch((e) => {
  console.error(e?.message ?? e);
  process.exitCode = 1;
});
