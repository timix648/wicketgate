// Stress run for the other visitor features, all at the same moment through the app's real queues:
// N "Try one" demos, three lane requests that must be refused for three different reasons, and K
// liquidity deposits through LiquidityBox (plain transfers to each user's deposit slot, as QoreX
// makes them), then one full withdrawal. Times every item from the queue records and checks the
// money on chain. Usage: npx tsx src/stress-misc.ts [demos=6] [lp=3] [funder=LANE_A]
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { encodeAbiParameters, keccak256, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { hexToBech32 } from "@qorechain/rdk";
import { account } from "@wicketgate/core/env";
import { explorerTx, sendNative } from "@wicketgate/core/chain";
import { artifact, publicClient } from "@wicketgate/core/evm";

const DEMOS = Number(process.argv[2] ?? 6), LPS = Number(process.argv[3] ?? 3), FUNDER = process.argv[4] ?? "LANE_A";
const ROOT = new URL("../../../", import.meta.url);
const BOX = JSON.parse(readFileSync(new URL("deployments/liquiditybox.json", ROOT), "utf8")).box as Address;
const POOL = JSON.parse(readFileSync(new URL("deployments/diana.json", ROOT), "utf8")).pool as Address;
const U = process.env.UPSTASH_REDIS_REST_URL!, T = process.env.UPSTASH_REDIS_REST_TOKEN!;
const TTL = 60 * 60 * 24 * 30;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (m: string) => console.log(`${new Date().toISOString().slice(11, 19)} ${m}`);
const redis = async (c: (string | number)[][]) => ((await (await fetch(`${U}/pipeline`, { method: "POST", headers: { authorization: `Bearer ${T}` }, body: JSON.stringify(c) })).json()) as any[]).map((x) => x.result);
const put = (kind: string, list: string, item: any): (string | number)[][] => [["SET", `wg:${kind}:item:${item.id}`, JSON.stringify(item), "EX", TTL], ["ZADD", `wg:${kind}:pending:${list}`, item.createdAt, item.id]];
const enc32 = (v: Hex) => encodeAbiParameters([{ type: "bytes32" }], [v]);
const box = artifact("LiquidityBox").abi as any;

async function follow(kind: string, ids: string[], terminal: RegExp, maxMs: number) {
  const t0 = Date.now();
  for (;;) {
    const [vals] = await redis([["MGET", ...ids.map((id) => `wg:${kind}:item:${id}`)]]);
    const items = (vals as (string | null)[]).map((v) => (v ? JSON.parse(v) : undefined));
    if (items.every((i) => i && terminal.test(i.status)) || Date.now() - t0 > maxMs) return items;
    await sleep(3000);
  }
}

async function main() {
  const funder = await account(FUNDER as any);
  const now = Date.now();
  // liquidity users: a secret each, its commitment, and the deposit slot QoreX would pay
  const lps = await Promise.all(Array.from({ length: LPS }, async () => {
    const s = `0x${randomBytes(32).toString("hex")}` as Hex, h = keccak256(enc32(s)), C = keccak256(enc32(h));
    const user = privateKeyToAccount(generatePrivateKey()).address;
    const slot = (await publicClient.readContract({ address: BOX, abi: box, functionName: "depositSlot", args: [user, POOL, C] })) as Address;
    return { user, h, C, slot, id: randomUUID() };
  }));
  const tx = await sendNative(funder, lps.map((l) => ({ typeUrl: "/cosmos.bank.v1beta1.MsgSend", value: { fromAddress: funder.cosmos, toAddress: hexToBech32(l.slot, "qor"), amount: [{ denom: "uqor", amount: "1000000" }] } })), { gas: 150_000 * LPS + 100_000 });
  log(`sent 1 QOR to each of ${LPS} liquidity users' deposit slots in one transaction: ${explorerTx(tx.transactionHash)}`);

  const demos = Array.from({ length: DEMOS }, () => ({ id: randomUUID(), rollupId: "wicketgate-pay", status: "queued", createdAt: now, updatedAt: now, steps: {} }));
  const lanes = ["setoff-1", "no-such-rollup-zz", "sdiqt-1"].map((target) => ({ id: randomUUID(), rollupId: "lane", status: "queued", createdAt: now, updatedAt: now, target }));
  const lpItems = lps.map((l) => ({ id: l.id, rollupId: "lp", status: "queued", createdAt: now, updatedAt: now, action: "fund", user: l.user, pool: POOL, tag: l.C }));
  await redis([...demos.flatMap((d) => put("demo", "wicketgate-pay", d)), ...lanes.flatMap((l) => put("lane", "lane", l)), ...lpItems.flatMap((l) => put("lp", "lp", l))]);
  const queuedAt = Date.now();
  log(`queued at once: ${DEMOS} demos, ${lanes.length} lane requests, ${LPS} liquidity deposits`);

  const [d, l, p] = await Promise.all([
    follow("demo", demos.map((x) => x.id), /paid|failed/, 15 * 60_000),
    follow("lane", lanes.map((x) => x.id), /done|failed/, 10 * 60_000),
    follow("lp", lpItems.map((x) => x.id), /done|failed/, 10 * 60_000),
  ]);
  const secs = (i: any) => (i ? Math.round((i.updatedAt - queuedAt) / 1000) : null);
  log(`demos: ${d.filter((x) => x?.status === "paid").length}/${DEMOS} paid; finished after ${d.map(secs).join(", ")} s; ${d.filter((x) => x?.status === "failed").map((x) => x.error).join(" | ") || "no failures"}`);
  for (const x of l) log(`lane request ${x?.target}: ${x?.status} after ${secs(x)} s: ${x?.error ?? x?.step ?? ""}`);
  let credited = 0;
  for (const x of lps) if (((await publicClient.readContract({ address: BOX, abi: box, functionName: "sharesOf", args: [x.user, POOL] })) as bigint) > 0n) credited++;
  log(`liquidity: ${p.filter((x) => x?.status === "done").length}/${LPS} moved into the pool after ${p.map(secs).join(", ")} s; ${credited}/${LPS} positions credited on chain`);

  // one full withdrawal: the request transfer to the withdraw slot, then the box pays everything back
  const w = lps[0];
  const wslot = (await publicClient.readContract({ address: BOX, abi: box, functionName: "withdrawSlot", args: [w.user, POOL, w.h] })) as Address;
  await sendNative(funder, [{ typeUrl: "/cosmos.bank.v1beta1.MsgSend", value: { fromAddress: funder.cosmos, toAddress: hexToBech32(wslot, "qor"), amount: [{ denom: "uqor", amount: "10000" }] } }], { gas: 300_000 });
  const wid = randomUUID(), t1 = Date.now();
  await redis(put("lp", "lp", { id: wid, rollupId: "lp", status: "queued", createdAt: t1, updatedAt: t1, action: "withdraw", user: w.user, pool: POOL, tag: w.h }));
  const [wr] = await follow("lp", [wid], /done|failed/, 10 * 60_000);
  const back = await publicClient.getBalance({ address: w.user });
  log(`liquidity withdrawal: ${wr?.status} after ${Math.round(((wr?.updatedAt ?? Date.now()) - t1) / 1000)} s; the user now holds ${Number(back) / 1e18} QOR (put in 1, plus the 0.01 request)`);
}
main().catch((e) => { console.error(e?.shortMessage ?? e?.message ?? e); process.exitCode = 1; });
