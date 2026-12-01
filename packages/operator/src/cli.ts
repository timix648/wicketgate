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
import { existsSync, readFileSync } from "node:fs";
import type { Address } from "viem";
import { DEPLOYMENTS_FILE } from "@wicketgate/core/env";
import { artifact, closeWindow, openWindow, publicClient, walletFor, windowBudget, withAccountLock } from "@wicketgate/core/evm";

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
    // --no-queues: batch only, and leave the app's queues to the relay-only process, whose rounds never
    // wait on re-reading the rollup's batches (a round here can take a minute under the public API's limits)
    rollupId, me, relayUrl: process.argv.includes("--no-queues") ? undefined : process.env.WICKETGATE_RELAY_URL, relayToken: process.env.WICKETGATE_RELAY_TOKEN,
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
/**
 * LiquidityBox requests from the app: once the user's QoreX transfer has reached their slot, move it
 * (fundFor) or pay the position back to them (withdrawFor). Anyone could make these calls; funds only
 * ever go to the user. A request whose transfer never arrives fails after 30 minutes.
 */
async function liquidity(items: any[], me: any, url: string, token?: string) {
  const dep = JSON.parse(readFileSync(new URL("liquiditybox.json", DEPLOYMENTS_FILE), "utf8"));
  const v2File = new URL("liquiditybox-v2.json", DEPLOYMENTS_FILE);
  const boxV2 = existsSync(v2File) ? (JSON.parse(readFileSync(v2File, "utf8")).box as Address) : undefined;
  const abi = artifact("LiquidityBox").abi;
  // the v1 box serves the main pool and LaneHub v1 lanes; lanes opened from QoreX (LaneHub v2) go through the v2 box
  const boxFor = async (pool: Address): Promise<Address> =>
    boxV2 && !((await publicClient.readContract({ address: dep.box as Address, abi, functionName: "isPool", args: [pool] })) as boolean) ? boxV2 : (dep.box as Address);
  const done = (id: string, body: Record<string, unknown>) => fetch(`${url}/lp/done`, { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ id, ...body }) }).catch(() => undefined);
  for (const it of items) {
    const box = await boxFor(it.pool as Address);
    const fn = it.action === "fund" ? "fundFor" : "withdrawFor";
    const slot = (await publicClient.readContract({ address: box, abi, functionName: it.action === "fund" ? "depositSlot" : "withdrawSlot", args: [it.user, it.pool, it.tag] })) as Address;
    if ((await publicClient.getBalance({ address: slot })) === 0n) {
      if (Date.now() - Number(it.createdAt) > 30 * 60_000) await done(it.id, { status: "failed", error: "the transfer to your slot never arrived" });
      continue; // QoreX's transfer not in a block yet
    }
    try {
      await publicClient.simulateContract({ address: box, abi, functionName: fn, args: [it.user, it.pool, it.tag], account: me.evm } as any);
    } catch (e: any) {
      let c = e; while (c && !c.data?.errorName) c = c.cause;
      const why = c?.data?.errorName ?? e?.shortMessage ?? "refused";
      if (why === "NoLiquidity") continue; // the pool's liquidity is out on exits right now: try again later
      await done(it.id, { status: "failed", error: `the box refuses this request (${why})` });
      continue;
    }
    await withAccountLock(me, async () => {
      await openWindow(me, { blocks: 300, maxTxs: 1, maxValueUqor: await windowBudget(1, 1_000_000n), allowedTargets: [box] });
      try {
        const hash = await walletFor(me).writeContract({ address: box, abi, functionName: fn, args: [it.user, it.pool, it.tag], gas: 900_000n } as any);
        const rc = await publicClient.waitForTransactionReceipt({ hash });
        await done(it.id, rc.status === "success" ? { status: "done", txHash: hash } : { status: "failed", txHash: hash, error: "the transaction reverted" });
        console.log(`${new Date().toISOString()} liquidity ${it.action} for ${it.user}: ${rc.status} ${hash}`);
      } finally {
        await closeWindow(me);
      }
    });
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
  // while visitors are active, read the queues every few seconds; when idle, every `interval`, which
  // keeps the queue store's free allowance
  const hotEvery = Number(arg("hot-interval", "4")) * 1000;
  let lastWork = 0;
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
      const res = await fetch(`${url}/queues?rollupIds=${ids.map(encodeURIComponent).join(",")}&lp=1`, { headers: token ? { authorization: `Bearer ${token}` } : {} });
      if (!res.ok) throw new Error(`queues answered ${res.status}`);
      const q = (await res.json()) as { relay: Record<string, any[]>; exits: Record<string, any[]>; lp?: any[] };
      if (q.lp?.length || Object.keys(q.relay ?? {}).length || Object.keys(q.exits ?? {}).length) lastWork = Date.now();
      if (q.lp?.length) await liquidity(q.lp, me, url, token).catch((e) => console.error(`liquidity: ${e?.shortMessage ?? e?.message ?? e}`));
      for (const id of new Set([...Object.keys(q.relay ?? {}), ...Object.keys(q.exits ?? {})])) {
        let op = ops.get(id);
        if (!op) { op = new Operator({ rollupId: id, me, relayUrl: url, relayToken: token, relayOnly: true, ...(sealAs ? { sealAs } : {}) }); ops.set(id, op); }
        await op.drain(q.relay?.[id] ?? [], q.exits?.[id] ?? []);
      }
    } catch (e: any) {
      console.error(`${new Date().toISOString()} relay poll failed: ${e?.message ?? e}`);
    }
    await new Promise((r) => setTimeout(r, Date.now() - lastWork < 10 * 60_000 ? hotEvery : interval));
  }
}

main().catch((e) => {
  console.error(e?.message ?? e);
  process.exitCode = 1;
});
