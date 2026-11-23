// Stress run 2: the whole exit path under load, as built by 23 Nov 2026. Each round posts K
// withdrawals of mixed sizes from wicketgate-pay in ONE native transaction (so they share a batch),
// each routed beforehand to the cheapest pool that can take it (Wicketgate's main pool or the
// LaneHub lane, respecting the lane's exit and outstanding limits), then waits for the batch, the
// watchers' ML-DSA-87 confirmations in each pool, and takes every instant exit. Records, per exit:
// size, pool, fee, and the seconds from posting to batching, to confirmation and to payment; and
// every refusal with the pool's reason. Writes ~/.wicketgate/stress2/run.json.
// It only touches our own rollup and pools. Usage: npx tsx src/stress2.ts [rounds=6] [perRound=8]
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { encodeAbiParameters, keccak256, toHex, type Address, type Hex } from "viem";
import { depositToRollupMsg, postRollupDataMsg, signQledgerTx, encodeQledgerTx, hexToBech32, bytesToHex } from "@qorechain/rdk";
import { account, ledgerKey, NET, STATE_DIR } from "@wicketgate/core/env";
import { sendNative, balanceUqor } from "@wicketgate/core/chain";
import { artifact, closeWindow, openWindow, publicClient, walletFor, windowBudget, withAccountLock } from "@wicketgate/core/evm";
import { verifyExitProof, exitLeaf } from "@wicketgate/core/exit-tree";

const ROLLUP = "wicketgate-pay";
const ROUNDS = Number(process.argv[2] ?? 6), K = Number(process.argv[3] ?? 8);
const ROOT = new URL("../../../", import.meta.url);
const MAIN = JSON.parse(readFileSync(new URL("deployments/diana.json", ROOT), "utf8")).pool as Address;
const LANE = JSON.parse(readFileSync(new URL("deployments/lanes/wicketgate-pay.json", ROOT), "utf8")).pool as Address;
const FEED = join(STATE_DIR, "feed-w1", `${ROLLUP}.json`);
const OUT = join(STATE_DIR, "stress2");
const P = artifact("ExitPool").abi;
const KEY = keccak256(toHex(ROLLUP));
const ZERO = `0x${"00".repeat(32)}` as Hex;
const W = 10n ** 12n; // wei per uqor
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const now = () => Date.now() / 1000;
const log = (m: string) => console.log(`${new Date().toISOString()} [stress2] ${m}`);
const read = <T>(address: Address, functionName: string, args: unknown[] = []) => publicClient.readContract({ address, abi: P, functionName, args }) as Promise<T>;
const feed = () => JSON.parse(readFileSync(FEED, "utf8"));

async function poolView(pool: Address) {
  const [risk, idle, lane, out] = await Promise.all([read<any[]>(pool, "risk", [KEY]), read<bigint>(pool, "idleLiquidity"), read<any[]>(pool, "lanes", [KEY]), read<bigint>(pool, "laneOutstanding", [KEY])]);
  return { maxExit: BigInt(risk[2]), maxOut: BigInt(risk[3]), tip: BigInt(risk[4]), idle, enabled: Boolean(lane[5]), out };
}

async function fee(pool: Address, amountWei: bigint, tip: bigint) {
  return (amountWei * (await read<bigint>(pool, "feeBpsFor", [KEY, amountWei]))) / 10_000n + tip;
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  const A = await account("ADMIN_A");
  const la = await ledgerKey("ADMIN_A");
  const myId = bytesToHex(la.accountId).replace(/^0x/, "");
  const run: any = { startedAt: new Date().toISOString(), rounds: [], config: { rounds: ROUNDS, perRound: K, mainPool: MAIN, lane: LANE } };

  // enough on the rollup for every round (sizes average about 1.75 QOR)
  const need = BigInt(Math.ceil(ROUNDS * K * 3.2)) * 1_000_000n;
  const acct = (feed().accounts ?? []).find((a: any) => a.id.replace(/^0x/, "") === myId);
  const have = BigInt(acct?.balance ?? 0);
  if (have < need) {
    const dep = need - have + 2_000_000n;
    if ((await balanceUqor(A.cosmos)) < dep + 5_000_000n) {
      const W1 = await account("W1");
      await sendNative(W1, [{ typeUrl: "/cosmos.bank.v1beta1.MsgSend", value: { fromAddress: W1.cosmos, toAddress: A.cosmos, amount: [{ denom: "uqor", amount: String(dep + 10_000_000n) }] } }]);
    }
    const r = await sendNative(A, [depositToRollupMsg({ depositor: A.cosmos, rollupId: ROLLUP, account: la.accountId, amount: dep.toString() })], { gas: 500_000 });
    log(`deposited ${Number(dep) / 1e6} QOR to the rollup ledger: ${r.transactionHash}`);
    run.deposit = { uqor: dep.toString(), tx: r.transactionHash };
  }

  for (let round = 1; round <= ROUNDS; round++) {
    // the chain's own ledger state, via the watcher feed: wait until it shows our latest nonce settled
    let nonce = BigInt((feed().accounts ?? []).find((a: any) => a.id.replace(/^0x/, "") === myId)?.nonce ?? 0);
    const main = await poolView(MAIN), lane = await poolView(LANE);
    let laneRoom = lane.maxOut - lane.out;
    let laneIdle = lane.idle, mainIdle = main.idle;
    const items: any[] = [];
    for (let i = 0; i < K; i++) {
      const uqor = BigInt(Math.round((0.5 + Math.random() * 2.5) * 1e6 / 1000) * 1000);
      const wei = uqor * W;
      const fl = await fee(LANE, wei, lane.tip), fm = await fee(MAIN, wei, main.tip);
      const laneOk = lane.enabled && wei <= (lane.maxExit || wei) && wei <= laneRoom && wei - fl <= laneIdle;
      const mainOk = main.enabled && wei - fm <= mainIdle;
      const choice = laneOk && (fl <= fm || !mainOk) ? "lane" : mainOk ? "main" : laneOk ? "lane" : "none";
      const why = choice === "lane" ? (fl <= fm ? "cheaper" : "main pool cannot pay") : choice === "main" ? (lane.enabled && wei > laneRoom ? "lane at its outstanding limit" : wei > (lane.maxExit || wei) ? "over the lane's per-exit limit" : !laneOk ? "lane short of liquidity" : "cheaper") : "no pool can pay";
      if (choice === "lane") { laneRoom -= wei; laneIdle -= wei - fl; }
      if (choice === "main") mainIdle -= wei - fm;
      const pool = choice === "lane" ? LANE : MAIN;
      const salt = `0x${randomBytes(32).toString("hex")}` as Hex;
      const exitAddr = await read<Address>(pool, "exitAddressFor", [A.evm, salt]);
      items.push({ i, uqor: uqor.toString(), pool, choice, why, quoteFeeQor: Number(choice === "lane" ? fl : fm) / 1e18, salt, exitAddr, nonce: (nonce++).toString() });
    }
    const msgs = items.map((it) => postRollupDataMsg({ poster: A.cosmos, rollupId: ROLLUP, data: encodeQledgerTx(signQledgerTx({ chainId: NET.chainId, rollupId: ROLLUP, secretKey: la.secretKey, publicKey: la.publicKey, nonce: BigInt(it.nonce), amount: BigInt(it.uqor), recipient: hexToBech32(it.exitAddr, "qor") })) }));
    const postedAt = now();
    const posted = await sendNative(A, msgs, { gas: 300_000 + 450_000 * msgs.length });
    log(`round ${round}: posted ${K} withdrawals (${items.filter((x) => x.choice === "lane").length} routed to the lane, ${items.filter((x) => x.choice === "main").length} to the main pool) in ${posted.transactionHash}`);

    // wait for the batch carrying them, then for each pool's confirmation
    let batch: any;
    for (let t = 0; t < 120 && !batch; t++) {
      batch = feed().batches?.find((b: any) => b.verdict === "match" && (b.withdrawals ?? []).some((w: any) => String(w.recipientEvm).toLowerCase() === items[0].exitAddr.toLowerCase()));
      if (!batch) await sleep(5000);
    }
    if (!batch) { log(`round ${round}: batch not seen in 10 minutes; skipping`); run.rounds.push({ round, items, error: "batch not seen" }); continue; }
    const batchedAt = Number(batch.submittedTime ?? now());
    const facts = { stateRoot: batch.stateRoot as Hex, withdrawalsRoot: (batch.withdrawalsRoot === "0x" ? ZERO : batch.withdrawalsRoot) as Hex, exitRoot: batch.exitRoot as Hex };
    const fh = keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "bytes32" }, { type: "bytes32" }], [facts.stateRoot, facts.withdrawalsRoot, facts.exitRoot]));
    const confirmedAt: Record<string, number> = {};
    for (const pool of [...new Set(items.map((x) => x.pool as Address))]) {
      const bk = await read<Hex>(pool, "batchKey", [KEY, BigInt(batch.index)]);
      for (let t = 0; t < 120; t++) {
        const rec = await read<any[]>(pool, "getBatch", [bk]);
        if (rec[1] !== 0n && rec[0] === fh) { confirmedAt[pool] = now(); break; }
        await sleep(5000);
      }
    }
    // take the exits, one EVM window per pool
    for (const pool of [...new Set(items.map((x) => x.pool as Address))]) {
      const mine = items.filter((x) => x.pool === pool);
      if (!confirmedAt[pool]) { for (const it of mine) it.result = "not confirmed in 10 minutes"; continue; }
      await withAccountLock(A, async () => {
        await openWindow(A, { blocks: 300, maxTxs: mine.length, maxValueUqor: await windowBudget(mine.length, 600_000n), allowedTargets: [pool] });
        try {
          for (const it of mine) {
            const w = batch.withdrawals.find((x: any) => String(x.recipientEvm).toLowerCase() === it.exitAddr.toLowerCase());
            if (!w || !verifyExitProof(w.exitProof, facts.exitRoot, exitLeaf(BigInt(w.index), it.exitAddr, BigInt(w.amountUqor)))) { it.result = "exit proof missing or wrong"; continue; }
            const args = [KEY, BigInt(batch.index), facts, BigInt(w.index), A.evm, it.salt, BigInt(it.uqor), w.exitProof];
            try {
              await publicClient.simulateContract({ address: pool, abi: P, functionName: "instantExit", args, account: A.evm as Address } as any);
            } catch (e: any) {
              let c = e; while (c && !c.data?.errorName) c = c.cause;
              it.result = `refused: ${c?.data?.errorName ?? e?.shortMessage ?? "unknown"}`;
              continue;
            }
            const hash = await walletFor(A).writeContract({ address: pool, abi: P, functionName: "instantExit", args, gas: 600_000n } as any);
            const rc = await publicClient.waitForTransactionReceipt({ hash });
            it.result = rc.status === "success" ? "paid" : "reverted";
            it.tx = hash;
            it.gasUsed = Number(rc.gasUsed);
            it.paidAt = now();
          }
        } finally {
          await closeWindow(A);
        }
      });
    }
    for (const it of items) {
      it.secsToBatch = Math.round(batchedAt - postedAt);
      it.secsToConfirm = confirmedAt[it.pool] ? Math.round(confirmedAt[it.pool] - postedAt) : null;
      it.secsToPaid = it.paidAt ? Math.round(it.paidAt - postedAt) : null;
    }
    run.rounds.push({ round, batch: batch.index, postTx: posted.transactionHash, postedAt, items });
    const paid = items.filter((x) => x.result === "paid").length;
    log(`round ${round}: batch ${batch.index}; ${paid}/${K} paid; ${items.filter((x) => x.result !== "paid").map((x) => `${x.choice}:${x.result}`).join(", ") || "no refusals"}`);
    writeFileSync(join(OUT, "run.json"), JSON.stringify(run, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2));
  }
  run.finishedAt = new Date().toISOString();
  writeFileSync(join(OUT, "run.json"), JSON.stringify(run, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2));
  log(`done: ${join(OUT, "run.json")}`);
}
main().catch((e) => { console.error(e.shortMessage ?? e.message ?? e); process.exitCode = 1; });
