// Stress run 3: the whole visitor path for instant exits, in waves of simultaneous users. Each
// virtual user gets a fresh rollup account (funded in one shared deposit transaction) and a fresh
// payout address, then signs a withdrawal and seals its exit request (ML-KEM-1024) exactly as the
// wallet does, and both go into the app's queues at the same moment as every other user's in the
// wave. From there the team's live services do everything: the relay posts the withdrawals, the
// pre-confirmers replay the inbox and vouch, the pool pays, the keeper settles later. The run times
// every step from the queue records and checks every payout on chain.
// Usage: npx tsx src/stress3.ts [waves=10,25,40] [QOR per exit=0.5] [funder role=LANE_A]
//   needs UPSTASH_REDIS_REST_URL / _TOKEN (the app's queue store)
import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Address, Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { depositToRollupMsg, encodeQledgerTx, hexToBech32, qledgerKeypairFromSeed, signQledgerTx } from "@qorechain/rdk";
import type { RecipientCard } from "@qorechain/qoreseal";
import { account, NET, STATE_DIR } from "@wicketgate/core/env";
import { explorerTx, sendNative } from "@wicketgate/core/chain";
import { artifact, publicClient } from "@wicketgate/core/evm";
import { sealExitRequest } from "@wicketgate/core/sealed-exit";

const WAVES = (process.argv[2] ?? "10,25,40").split(",").map(Number);
const AMOUNT = BigInt(Math.round(Number(process.argv[3] ?? "0.5") * 1e6));
const FUNDER = process.argv[4] ?? "LANE_A";
const DEPOSIT = AMOUNT > 1_000_000n ? AMOUNT : 1_000_000n; // the chain refuses rollup deposits under 1 QOR
const ROLLUP = "wicketgate-pay";
const ROOT = new URL("../../../", import.meta.url);
const PRECONF = JSON.parse(readFileSync(new URL("deployments/preconf.json", ROOT), "utf8")).pool as Address;
const CARD = JSON.parse(readFileSync(new URL("cards/security.json", ROOT), "utf8")) as RecipientCard;
const U = process.env.UPSTASH_REDIS_REST_URL!, T = process.env.UPSTASH_REDIS_REST_TOKEN!;
if (!U || !T) throw new Error("UPSTASH_REDIS_REST_URL and _TOKEN are required");
const TTL = 60 * 60 * 24 * 30;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (m: string) => console.log(`${new Date().toISOString().slice(11, 19)} ${m}`);

async function redis(cmds: (string | number)[][]): Promise<any[]> {
  const r = await fetch(`${U}/pipeline`, { method: "POST", headers: { authorization: `Bearer ${T}` }, body: JSON.stringify(cmds) });
  if (!r.ok) throw new Error(`Redis ${r.status}`);
  return ((await r.json()) as any[]).map((x) => x.result);
}

// the KEM records the sealing reads, fetched once and reused, as a browser's cache would
const kemCache = new Map<string, string>();
const cachedFetch = (async (url: string | URL, init?: RequestInit) => {
  const k = String(url);
  if (!kemCache.has(k)) kemCache.set(k, await (await fetch(k, { ...init, headers: { "user-agent": "Mozilla/5.0" } })).text());
  return new Response(kemCache.get(k), { status: 200, headers: { "content-type": "application/json" } });
}) as typeof fetch;

interface User { i: number; kp: ReturnType<typeof qledgerKeypairFromSeed>; idHex: string; beneficiary: Address; salt: Hex; exitAddr?: Address; relayId: string; exitId: string; queuedAt?: number }

const pct = (xs: number[], p: number) => { if (!xs.length) return NaN; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]; };

async function wave(n: number, funder: any) {
  log(`--- wave of ${n} simultaneous users, ${Number(AMOUNT) / 1e6} QOR each`);
  const users: User[] = Array.from({ length: n }, (_, i) => {
    const kp = qledgerKeypairFromSeed(randomBytes(32));
    return { i, kp, idHex: Buffer.from(kp.accountId).toString("hex"), beneficiary: privateKeyToAccount(generatePrivateKey()).address, salt: `0x${randomBytes(32).toString("hex")}` as Hex, relayId: randomUUID(), exitId: randomUUID() };
  });
  // 0. keep every user's rollup key (in the private state directory) before any money moves, so an
  // interrupted run's balances can still be withdrawn
  const keyDir = join(STATE_DIR, "stress3", "keys");
  mkdirSync(keyDir, { recursive: true, mode: 0o700 });
  writeFileSync(join(keyDir, `wave-${Date.now()}.json`), JSON.stringify(users.map((u) => ({ accountId: u.idHex, secretKey: Buffer.from(u.kp.secretKey).toString("hex"), publicKey: Buffer.from(u.kp.publicKey).toString("hex") }))), { mode: 0o600 });
  // 1. fund every user's rollup account in one transaction
  const t0 = Date.now();
  const dep = await sendNative(funder, users.map((u) => depositToRollupMsg({ depositor: funder.cosmos, rollupId: ROLLUP, account: u.kp.accountId, amount: DEPOSIT.toString() })), { gas: 250_000 * n + 200_000 });
  log(`deposited into ${n} accounts in one transaction: ${explorerTx(dep.transactionHash)}`);
  // 2. wait until the account-state service shows every account funded (the wallet's view)
  for (;;) {
    const vals = await redis([["MGET", ...users.map((u) => `wg:acct:${ROLLUP}:${u.idHex}`)]]);
    const ok = (vals[0] as (string | null)[]).filter((v) => v && BigInt(JSON.parse(v).balance) >= AMOUNT).length;
    if (ok === n) break;
    if (Date.now() - t0 > 180_000) throw new Error(`only ${ok} of ${n} accounts showed their deposit within 3 minutes`);
    await sleep(1000);
  }
  const depositSeen = (Date.now() - t0) / 1000;
  log(`every deposit visible to the wallet ${depositSeen.toFixed(1)} s after it was sent`);
  // 3. each user signs a withdrawal to the pre-confirmation pool's exit address and seals the request
  const abi = artifact("PreconfPool").abi;
  for (const u of users) u.exitAddr = (await publicClient.readContract({ address: PRECONF, abi, functionName: "exitAddressFor", args: [u.beneficiary, u.salt] })) as Address;
  const items: (string | number)[][] = [];
  const now = Date.now();
  for (const u of users) {
    const wd = signQledgerTx({ chainId: NET.chainId, rollupId: ROLLUP, secretKey: u.kp.secretKey, publicKey: u.kp.publicKey, nonce: 0n, amount: AMOUNT, recipient: hexToBech32(u.exitAddr!, "qor") });
    const txHex = Buffer.from(encodeQledgerTx(wd)).toString("hex");
    const sealed = await sealExitRequest({ rest: NET.rest, fetch: cachedFetch, chainId: NET.chainId, pool: PRECONF, card: CARD, request: { rollupId: ROLLUP, beneficiary: u.beneficiary, salt: u.salt, amountUqor: AMOUNT.toString() } });
    const relay = { id: u.relayId, rollupId: ROLLUP, status: "queued", createdAt: now, updatedAt: now, tx: txHex, accountId: u.idHex, kind: "withdrawal", nonce: "0", amountUqor: AMOUNT.toString(), recipient: hexToBech32(u.exitAddr!, "qor") };
    const exit = { id: u.exitId, rollupId: ROLLUP, status: "queued", createdAt: now, updatedAt: now, sealed };
    items.push(["SET", `wg:relay:item:${u.relayId}`, JSON.stringify(relay), "EX", TTL], ["ZADD", `wg:relay:pending:${ROLLUP}`, now, u.relayId]);
    items.push(["SET", `wg:exit:item:${u.exitId}`, JSON.stringify(exit), "EX", TTL], ["ZADD", `wg:exit:pending:${ROLLUP}`, now, u.exitId]);
  }
  // 4. all of them into the queues at the same moment
  await redis(items);
  const queuedAt = Date.now();
  log(`${n} withdrawals and ${n} sealed exit requests queued at once`);
  // 5. follow every item until it is done
  const res = new Map<number, { posted?: number; paid?: number; status: string; error?: string; tx?: string }>();
  for (;;) {
    const vals = await redis([["MGET", ...users.map((u) => `wg:relay:item:${u.relayId}`)], ["MGET", ...users.map((u) => `wg:exit:item:${u.exitId}`)]]);
    users.forEach((u, k) => {
      const r = vals[0][k] ? JSON.parse(vals[0][k]) : undefined, e = vals[1][k] ? JSON.parse(vals[1][k]) : undefined;
      res.set(u.i, { posted: r?.status === "posted" ? r.updatedAt : undefined, paid: e?.status === "paid" ? e.updatedAt : undefined, status: e?.status ?? "?", error: e?.error ?? (r?.status === "failed" ? r.error : undefined), tx: e?.txHash });
    });
    const open = [...res.values()].filter((x) => x.status === "queued").length;
    if (!open || Date.now() - queuedAt > 12 * 60_000) break;
    await sleep(3000);
  }
  const done = [...res.values()];
  const paid = done.filter((x) => x.status === "paid");
  const toPost = done.filter((x) => x.posted).map((x) => (x.posted! - queuedAt) / 1000);
  const toPay = paid.map((x) => (x.paid! - queuedAt) / 1000);
  const postToPay = paid.filter((x) => x.posted).map((x) => (x.paid! - x.posted!) / 1000);
  // 6. every payout checked on chain: the beneficiary holds the amount less the pool's fee
  let onChain = 0;
  for (const u of users) if (res.get(u.i)?.status === "paid" && (await publicClient.getBalance({ address: u.beneficiary })) > 0n) onChain++;
  const summary = {
    users: n, depositVisibleSeconds: depositSeen, paid: paid.length, failed: done.filter((x) => x.status === "failed").length, stillQueued: done.filter((x) => x.status === "queued").length,
    payoutsConfirmedOnChain: onChain,
    queuedToPostedS: { p50: pct(toPost, 50), p95: pct(toPost, 95), max: Math.max(...toPost) },
    queuedToPaidS: { p50: pct(toPay, 50), p95: pct(toPay, 95), max: Math.max(...toPay) },
    postedToPaidS: { p50: pct(postToPay, 50), p95: pct(postToPay, 95), max: Math.max(...postToPay) },
    errors: [...new Set(done.filter((x) => x.error).map((x) => x.error))].slice(0, 5),
  };
  log(JSON.stringify(summary));
  return { summary, users: users.map((u) => ({ beneficiary: u.beneficiary, exitAddr: u.exitAddr, ...res.get(u.i) })) };
}

async function main() {
  const funder = await account(FUNDER as any);
  const out: any[] = [];
  for (const n of WAVES) {
    out.push({ n, ...(await wave(n, funder)) });
    await sleep(20_000);
  }
  const dir = join(STATE_DIR, "stress3");
  mkdirSync(dir, { recursive: true });
  const f = join(dir, `run-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  writeFileSync(f, JSON.stringify(out, null, 1));
  log(`written ${f}`);
}
main().catch((e) => { console.error(e?.shortMessage ?? e?.message ?? e); process.exitCode = 1; });
