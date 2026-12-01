// The Wicketgate watcher. Each round it rebuilds every watched rollup's ledger from
// chain data alone, re-executes every batch, and then, depending on its mode:
//   observe   - publishes verdicts only (needs no key)
//   attest    - also signs ML-DSA-87 attestations for matching batches and sends them to ExitPool
//   challenge - also sends a fraud proof for any wrong batch that is still in its window
// It also releases its locked stake once a confirmed batch can take no more advances.
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  RestClient,
  isRestNotFound,
  QledgerLedger,
  EMPTY_INBOX_ACC,
  executeQledger,
  fetchQledgerEntries,
  qledgerAccumulate,
  qledgerWithdrawalProof,
  buildQledgerFraudProof,
  checkQledgerFraud,
  challengeBatchMsg,
  bytesToHex,
  inboxRangeHash,
  QLEDGER_DEPOSIT_POSTER_PREFIX,
  encodeQledgerDeposit,
  encodeQledgerTx,
  hexToBech32,
  qledgerKeypairFromSeed,
  signQledgerTx,
  type QledgerEntry,
  type QledgerWithdrawal,
} from "@qorechain/rdk";
import { encodeAbiParameters, keccak256, toHex, type Address, type Hex } from "viem";
import type { UnifiedAccount } from "@qorechain/sdk";
import { NET, account } from "@wicketgate/core/env";
import { sendNative, challengeGas, explorerTx } from "@wicketgate/core/chain";
import { artifact, batchReadClient, closeWindow, openWindow, pqSign, publicClient, walletFor, windowBudget, withAccountLock } from "@wicketgate/core/evm";
import { buildExitTree, ZERO_ROOT } from "@wicketgate/core/exit-tree";
import { TOOLS as MCP_TOOLS, toolContext } from "@qorechain/mcp";
import { restGet } from "@wicketgate/core/chain";
import { politeFetch, politeFetchNow } from "@wicketgate/core/polite";
import { batchViewFromSubmission, type SubmittedBatch } from "@wicketgate/core/batch-msg";
import type { WsInboxEntry } from "@wicketgate/core/ws-entries";
import { robustRest, fetchQledgerEntriesPruneSafe } from "@wicketgate/core/robust-rest";
import { fetchEntriesIndependent } from "@wicketgate/core/independent-entries";
import { alert } from "@wicketgate/core/alert";

const PQ_STATUS = MCP_TOOLS.find((t) => t.name === "get_pq_status")!;
const MCP_CTX = toolContext({ defaultNetwork: "testnet" });

/** Who submitted a batch, and whether the chain-verified ML-DSA-87 layer of that tx checks out (QoreChain MCP get_pq_status). */
export interface Provenance { tx: string; height: number; signer: string | null; pqVerified: boolean | null; tier: string | null }

export type Mode = "observe" | "attest" | "challenge";

/**
 * Run the RDK's execution and fraud-proof code once on a throwaway ledger, so the first real
 * challenge does not pay for warming it up (about 200 ms cold, 13 ms warm).
 */
export function warmUpFraudPath(): number {
  const t0 = performance.now();
  const env = { chainId: NET.chainId, rollupId: "wicketgate-warmup" };
  const k = qledgerKeypairFromSeed(new Uint8Array(32).fill(7));
  const to = hexToBech32(`0x${"ab".repeat(20)}`, "qor");
  const deposit = { height: 1n, poster: `${QLEDGER_DEPOSIT_POSTER_PREFIX}qor1warmup`, payload: encodeQledgerDeposit(k.accountId, 10_000_000n) };
  const spend = { height: 1n, poster: "qor1warmup", payload: encodeQledgerTx(signQledgerTx({ ...env, secretKey: k.secretKey, publicKey: k.publicKey, nonce: 0, amount: 1n, recipient: to })) };
  const parent = new QledgerLedger();
  const after = parent.clone();
  const r = executeQledger(env, after, [deposit, spend]);
  const { proof } = buildQledgerFraudProof(env, parent, EMPTY_INBOX_ACC, [deposit, spend]);
  // a correctly hashed batch that claims a wrong state root, so the check runs end to end and holds
  const accTo = qledgerAccumulate({ chainId: env.chainId, rollupId: env.rollupId, from: 0, accFrom: EMPTY_INBOX_ACC, entries: [deposit, spend] });
  const dataHash = inboxRangeHash({ chainId: env.chainId, rollupId: env.rollupId, from: 0, to: 2, accFrom: EMPTY_INBOX_ACC, accTo });
  const wrong = Uint8Array.from(r.stateRoot); wrong[0] ^= 1;
  if (!checkQledgerFraud(env, { inboxStart: 0, inboxEnd: 2, dataHash, prevStateRoot: parent.root(), stateRoot: wrong, withdrawalsRoot: r.withdrawalsRoot }, proof)) {
    throw new Error("the warm-up fraud proof did not hold");
  }
  return Math.round(performance.now() - t0);
}

/** A short tag for what a batch claims, so a repeat forgery at a reused index is a new event. */
const claimTag = (b: { stateRoot: string; withdrawalsRoot?: string }) =>
  keccak256(toHex(`${b.stateRoot}|${b.withdrawalsRoot ?? ""}`)).slice(2, 14);

/** A rollup's newest batch as we last checked it: the next index, where its inbox ended, the state root it claimed, and the ledger after it. */
type Tip = { next: number; end: number; root: string; ledger: QledgerLedger; acc: Uint8Array | string };

export interface WatcherConfig {
  rollups: string[];
  mode: Mode;
  me?: UnifiedAccount; // required for attest and challenge
  pool?: Address;
  /** Per-rollup pools (LaneHub lanes): rollupId -> pool, or every lane competing for that rollup. Overrides `pool` for those rollups. */
  pools?: Record<string, Address | Address[]>;
  feedDir: string;
  log?: (msg: string) => void;
  /**
   * How inbox entries are read: "rdk" = the RDK fetcher with wrapped posts hoisted (robust-rest.ts);
   * "independent" = our own reader that recovers each payload by its committed hash
   * (independent-entries.ts). Running both kinds of watcher means one reader's bug cannot blind all.
   */
  reader?: "rdk" | "independent";
}

export interface BatchVerdict {
  index: number;
  status: string;
  inboxStart: number;
  inboxEnd: number;
  submittedTime: number;
  stateRoot: string;
  withdrawalsRoot: string;
  verdict: "match" | "mismatch" | "rejected-on-chain";
  reason?: string;
  exitRoot?: Hex;
  attestationTx?: string | null;
  challengeTx?: string | null;
  withdrawals?: {
    index: string;
    recipient: string;
    recipientEvm: string | null;
    amountUqor: string;
    exitProof: Hex[] | null;
    chainProof: Hex[];
  }[];
}

const POOL = artifact("ExitPool").abi;
const hex = (v: Uint8Array | string) => `0x${(typeof v === "string" ? v : bytesToHex(v)).replace(/^0x/, "").toLowerCase()}` as Hex;
const factsHash = (f: { stateRoot: Hex; withdrawalsRoot: Hex; exitRoot: Hex }) =>
  keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "bytes32" }, { type: "bytes32" }], [f.stateRoot, f.withdrawalsRoot, f.exitRoot]));
/** ExitPool.batchKey, computed locally. */
const batchKeyOf = (rollupKey: Hex, i: number) =>
  keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "uint64" }], [rollupKey, BigInt(i)]));
/** The chain stores an empty withdrawals root; the contract needs 32 bytes. */
const root32 = (r: string) => (r && r !== "0x" ? hex(r) : ZERO_ROOT);

const BLIND_ALERT_S = Number(process.env.WICKETGATE_BLIND_ALERT_S ?? 180);
const ROLLUP_LIMIT_MS = 25 * 60_000; // longest one rollup may hold up a round

/** Seconds since the chain's latest block, or undefined if the RPC cannot be read. */
async function chainStalledFor(): Promise<number | undefined> {
  try {
    const res = await fetch(`${NET.rpc}/status`, { signal: AbortSignal.timeout(15_000) });
    const t = (await res.json())?.result?.sync_info?.latest_block_time;
    return t ? (Date.now() - Date.parse(t)) / 1000 : undefined;
  } catch {
    return undefined;
  }
}

export class Watcher {
  private rest = robustRest(new RestClient(NET.rest, { fetch: politeFetch as any }));
  /** The independent reader gets its own client, so it shares no code with robustRest above HTTP. */
  private plainRest = new RestClient(NET.rest, { fetch: politeFetch as any });
  // the hot path's clients jump the request queue (see hotCheck)
  private hotRest = robustRest(new RestClient(NET.rest, { fetch: politeFetchNow as any }));
  private hotPlainRest = new RestClient(NET.rest, { fetch: politeFetchNow as any });
  /** Per rollup: the ledger and inbox accumulator after its newest batch, so the next batch can be checked alone. */
  private tips = new Map<string, Tip>();
  /** Read-ahead results already re-executed on a tip, so a landing batch is a comparison only. */
  private precomputed = new Map<string, { tip: Tip; result: ReturnType<typeof executeQledger>; ledger: QledgerLedger }>();
  private entryFlight = new Map<string, Promise<QledgerEntry[]>>();
  /** Inbox entries delivered by the chain's websocket, per rollup, by sequence. */
  private wsInbox = new Map<string, Map<number, { entry: QledgerEntry; inboxAcc?: string }>>();

  /** Keep inbox entries the websocket delivered (see core/ws-entries.ts). */
  ingest(items: WsInboxEntry[]) {
    for (const it of items) {
      let m = this.wsInbox.get(it.rollupId);
      if (!m) { m = new Map(); this.wsInbox.set(it.rollupId, m); }
      m.set(it.seq, { entry: it.entry, inboxAcc: it.inboxAcc });
      while (m.size > 2000) m.delete(Math.min(...m.keys()));
    }
  }

  /**
   * Entries (from, to] from the websocket, if every one arrived and the accumulator recomputed over
   * them equals the chain's own inbox_acc at `to`; otherwise undefined and the chain is read instead.
   */
  private fromWs(rollupId: string, from: number, to: number, accFrom: Uint8Array | string): QledgerEntry[] | undefined {
    const m = this.wsInbox.get(rollupId);
    const last = m?.get(to);
    if (!m || !last?.inboxAcc || to <= from) return undefined;
    const entries: QledgerEntry[] = [];
    for (let q = from + 1; q <= to; q++) { const e = m.get(q); if (!e) return undefined; entries.push(e.entry); }
    const acc = qledgerAccumulate({ chainId: NET.chainId, rollupId, from, accFrom, entries });
    return hex(acc as any) === hex(last.inboxAcc) ? entries : undefined;
  }
  private prefetchTimer = new Map<string, ReturnType<typeof setTimeout>>();
  private lastOk = new Map<string, number>(); // per rollup: when it was last fully verified
  private blind = new Set<string>(); // rollups we alerted as blind, to say when they recover
  private entryCache = new Map<string, QledgerEntry[]>();
  private sent = new Set<string>();
  private provenance = new Map<string, Provenance>(); // by tx hash
  /** Per rollup: the ledger after its longest prefix of finalised batches, and their verdicts. */
  private checkpoints = new Map<string, { upto: number; end: number; root: string; ledger: QledgerLedger; acc: Uint8Array | string; verdicts: BatchVerdict[] }>();
  /** Pool state of batches that can no longer change (released, or final and never confirmed). */
  private poolCache = new Map<string, any>(); // attestations/challenges sent this process, to avoid repeats while txs land
  private log: (m: string) => void;

  constructor(private cfg: WatcherConfig) {
    this.log = cfg.log ?? ((m) => console.log(`${new Date().toISOString()} ${m}`));
    if (cfg.mode !== "observe" && (!cfg.me || !(cfg.pool || cfg.pools))) throw new Error(`mode ${cfg.mode} needs a watcher account and the pool address`);
    mkdirSync(cfg.feedDir, { recursive: true });
  }

  /** "all" = every rollup on chain that runs the qledger-v1 execution VM, rediscovered each round. */
  private async rollupList(): Promise<string[]> {
    if (!this.cfg.rollups.includes("all")) return this.cfg.rollups;
    const { body } = await restGet<any>("/qorechain/rdk/v1/rollups?pagination.limit=200");
    const ids: string[] = (body?.rollups ?? []).filter((r: any) => r.execution_vm === "qledger-v1" && r.status !== "stopped").map((r: any) => r.rollup_id);
    // smallest first (by the size of each rollup's last feed file), so one huge rollup cannot hold every
    // other rollup's first check, and with it the hot path, back for half an hour after a restart
    const size = (id: string) => { try { return statSync(join(this.cfg.feedDir, `${id}.json`)).size; } catch { return 0; } };
    const sizes = new Map(ids.map((id) => [id, size(id)]));
    // our own rollup always first: a fresh watcher (no feed files yet) must not wait behind a huge one
    const rank = (id: string) => (id === "wicketgate-pay" ? -1 : sizes.get(id)!);
    return ids.sort((x, y) => rank(x) - rank(y) || x.localeCompare(y));
  }

  /** Rollups announced by the chain's websocket (a batch was just submitted): checked before anything else. */
  private urgent = new Set<string>();
  private busy = false;
  private wake?: () => void;

  /** The fast path: a batch was submitted on `rollupId`; check it now rather than at its turn in the round. */
  nudge(rollupId: string) {
    this.urgent.add(rollupId);
    this.wake?.();
  }

  /** Sleep up to `ms`, waking early when the chain announces a batch. */
  sleep(ms: number): Promise<void> {
    return new Promise((res) => {
      const t = setTimeout(() => { this.wake = undefined; res(); }, ms);
      this.wake = () => { clearTimeout(t); this.wake = undefined; res(); };
      if (this.urgent.size) this.wake();
    });
  }

  /**
   * The hot path, for a fraud race: the chain's websocket says batch `index` of `rollupId` was just
   * submitted. If it is the batch right after our tip, fetch only it and its inbox entries (queue-
   * jumping reads), re-execute it on the cached tip and, if it is wrong, challenge at once. Runs
   * beside any round in progress; the full check (feed, attestations) follows through nudge.
   */
  async hotCheck(rollupId: string, index: number, sub?: SubmittedBatch): Promise<void> {
    const t0 = Date.now();
    const tip = this.tips.get(rollupId);
    // never wait silently: if this check has not finished in 15 s, say so and hand the batch to the full check
    const watchdog = setTimeout(() => {
      this.log(`[${rollupId}] hot path: batch ${index} not finished after 15 s; the full check takes it now`);
      this.nudge(rollupId);
    }, 15_000);
    try {
      if (!tip || tip.next !== index) return; // not the next batch (first sight, or a resubmission): the full check handles it
      // the batch as decoded from its own transaction, trusted only if it builds on our tip;
      // otherwise (or with no decoded copy) read the chain's record
      let b: any;
      let source = "decoded from its transaction";
      if (sub && sub.rollupId === rollupId && sub.batchIndex === index) {
        const v = batchViewFromSubmission(sub, tip.end);
        if (tip.root && hex(v.prevStateRoot) === tip.root) b = v;
      }
      if (!b) {
        b = await this.hotRest.getBatch(rollupId, index);
        source = "read from the chain";
      }
      const tBatch = Date.now() - t0;
      if (b.status !== "submitted") return;
      const env = { chainId: NET.chainId, rollupId };
      const entries = await this.entries(rollupId, b.inboxStart, b.inboxEnd, tip.acc, true);
      const pre = this.precomputed.get(`${rollupId}:${b.inboxStart}:${b.inboxEnd}`);
      let ledger: QledgerLedger;
      let result: ReturnType<typeof executeQledger>;
      if (pre && pre.tip === tip) ({ ledger, result } = { ledger: pre.ledger.clone(), result: pre.result });
      else { ledger = tip.ledger.clone(); result = executeQledger(env, ledger, entries); }
      const stateOk = hex(result.stateRoot) === hex(b.stateRoot);
      const wdOk = root32(bytesToHex(result.withdrawalsRoot)) === root32(b.withdrawalsRoot);
      const ms = Date.now() - t0;
      const split = `batch ${source} in ${tBatch} ms, entries ${b.inboxStart}..${b.inboxEnd}${pre && pre.tip === tip ? ", re-executed ahead" : ""}`;
      if (stateOk && wdOk) {
        const acc = qledgerAccumulate({ chainId: NET.chainId, rollupId, from: b.inboxStart, accFrom: tip.acc, entries });
        if (this.tips.get(rollupId) === tip) this.tips.set(rollupId, { next: index + 1, end: b.inboxEnd, root: hex(b.stateRoot), ledger, acc });
        this.log(`[${rollupId}] hot path: batch ${index} matches, checked in ${ms} ms (${split})`);
        return;
      }
      this.log(`[${rollupId}] hot path: batch ${index} is WRONG, found in ${ms} ms (${split})`);
      const reason = !stateOk ? "state root differs from re-execution" : "withdrawals root differs from re-execution";
      let tx: string | null = null;
      if (this.cfg.mode === "challenge") {
        tx = await this.challenge(rollupId, index, tip.ledger, tip.acc, entries, b);
        this.log(`[${rollupId}] hot path: challenge ${tx ?? "not sent"} ${Date.now() - t0} ms after the announcement`);
      }
      // alert after the challenge, never before it; same key as the full check, so it is sent once
      await alert(`mismatch:${rollupId}:${index}:submitted:${claimTag(b)}`,
        `${rollupId} batch ${index} is WRONG (${reason}); found ${ms} ms after the chain announced it; ${tx ? (tx.startsWith("rejected-by") ? tx.replace("rejected-by", "rejected first by") : `challenged: ${tx}`) : "NOT challenged by this watcher"}.`,
        join(this.cfg.feedDir, "alerts-sent.json"));
    } catch (e: any) {
      this.log(`[${rollupId}] hot path failed (the full check follows): ${e?.shortMessage ?? e?.message ?? e}`);
    } finally {
      clearTimeout(watchdog);
      this.nudge(rollupId);
    }
  }

  /**
   * The hot path's head start: the chain's websocket says an entry was posted to `rollupId`'s inbox
   * (sequence `seq`). Read the entries after our tip now, before any batch carries them, so when
   * the batch lands its check needs one read (the batch itself) and the re-execution.
   */
  prefetch(rollupId: string, seq: number) {
    clearTimeout(this.prefetchTimer.get(rollupId));
    // a burst of posts is read once, shortly after it settles
    this.prefetchTimer.set(rollupId, setTimeout(() => {
      this.prefetchTimer.delete(rollupId);
      const tip = this.tips.get(rollupId);
      if (!tip || seq <= tip.end || seq - tip.end > 200) return;
      // ranges are (from, to]: the batch after our tip starts where the tip's inbox ended
      this.entries(rollupId, tip.end, seq, tip.acc, true)
        .then((e) => {
          // re-execute now, so when a batch for exactly this range lands the check is a comparison
          const ledger = tip.ledger.clone();
          const result = executeQledger({ chainId: NET.chainId, rollupId }, ledger, e);
          this.precomputed.set(`${rollupId}:${tip.end}:${seq}`, { tip, result, ledger });
          if (this.precomputed.size > 64) this.precomputed.delete(this.precomputed.keys().next().value!);
          this.log(`[${rollupId}] hot path: read ahead and re-executed inbox ${tip.end + 1}..${seq} (${e.length} entries, ${this.fromWs(rollupId, tip.end, seq, tip.acc) ? "from the websocket" : "read from the chain"}) before any batch`);
        })
        .catch((e) => this.log(`[${rollupId}] hot path: read-ahead failed: ${e?.shortMessage ?? e?.message ?? e}`));
    }, 150));
  }

  /** Check only the announced rollups, at once. */
  async fastRound(): Promise<void> {
    if (this.busy || !this.urgent.size) return;
    this.busy = true;
    try {
      // only what is waiting now: a rollup that posts every few minutes would otherwise keep this loop,
      // and the busy flag with it, going forever, and the full round would never run again
      const now = [...this.urgent];
      this.urgent.clear();
      for (const rollupId of now) {
        // a rollup not yet loaded in full waits for its turn in the full round (see fullRound)
        if (!this.loaded.has(rollupId)) continue;
        const t0 = Date.now();
        try {
          const feed = await this.checkBounded(rollupId);
          this.upsertIndex({ rollupId, updatedAt: feed.updatedAt, batches: feed.batches.length, file: `${rollupId}.json` });
          this.log(`[${rollupId}] fast path: checked ${((Date.now() - t0) / 1000).toFixed(1)} s after the chain announced a batch`);
        } catch (e: any) {
          this.log(`[${rollupId}] fast path failed (the next round retries): ${e?.shortMessage ?? e?.message ?? e}`);
        }
      }
    } finally {
      this.busy = false;
    }
  }

  async round(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      await this.fullRound();
    } finally {
      this.busy = false;
    }
  }

  /**
   * One rollup's check, bounded in time. A request the node accepts and never answers (seen on
   * 28 Nov: a reply that never came froze every later rollup for an hour) must not stop the round:
   * after the limit the round moves on and says so. Generous, because a genuine first read of a
   * very large rollup takes minutes.
   */
  /** Checks of a rollup still running, so a round joins one instead of starting a second copy. */
  private checking = new Map<string, ReturnType<Watcher["checkRollup"]>>();

  /**
   * checkRollup, bounded in time, never run twice at once for the same rollup. A check that outlives
   * the limit keeps going, and when it finishes it still counts: the rollup is marked loaded and
   * verified (sealed-scouts-1's full check takes a little over 10 minutes; 28 Nov).
   */
  private checkBounded(rollupId: string): ReturnType<Watcher["checkRollup"]> {
    let p = this.checking.get(rollupId);
    if (!p) {
      p = this.checkRollup(rollupId);
      this.checking.set(rollupId, p);
      p.then(() => { this.loaded.add(rollupId); this.lastOk.set(rollupId, Date.now()); }, () => undefined)
        .finally(() => this.checking.delete(rollupId));
    }
    return this.bounded(rollupId, p);
  }

  private bounded<T>(rollupId: string, p: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`check took over ${ROLLUP_LIMIT_MS / 60_000} min; moving on, it is retried next round`)), ROLLUP_LIMIT_MS);
    });
    return Promise.race([p, limit]).finally(() => clearTimeout(timer));
  }

  private startedAt = Date.now();
  /** Rollups this process has checked in full at least once (so their state is in memory). */
  private loaded = new Set<string>();

  private async fullRound(): Promise<void> {
    const index: Record<string, unknown>[] = [];
    let rollups: string[];
    try {
      rollups = await this.rollupList();
    } catch (e: any) {
      this.log(`could not list rollups: ${e?.message ?? e}`);
      return;
    }
    for (const rollupId of rollups) {
      // between rollups, jump the queue for any rollup the chain just announced a batch on
      for (const u of [...this.urgent]) {
        this.urgent.delete(u);
        // only a rollup already loaded once: right after a restart, a busy rollup (sealed-scouts-1 posts
        // every few minutes) would otherwise pull its whole history in front of every other rollup
        if (!this.loaded.has(u)) continue;
        await this.checkBounded(u).then(() => this.log(`[${u}] fast path: checked between rollups`)).catch((e) => this.log(`[${u}] fast path between rollups: ${e?.message ?? e}`));
      }
      try {
        const feed = await this.checkBounded(rollupId);
        const entry = { rollupId, updatedAt: feed.updatedAt, batches: feed.batches.length, file: `${rollupId}.json` };
        index.push(entry);
        this.upsertIndex(entry); // the site reads the index: keep it fresh rollup by rollup, not once a round
        this.lastOk.set(rollupId, Date.now());
        this.loaded.add(rollupId);
        if (this.blind.delete(rollupId)) await alert(`recovered:${rollupId}`, `${rollupId} is being verified again.`);
      } catch (e: any) {
        const err = String(e?.shortMessage ?? e?.message ?? e);
        this.log(`[${rollupId}] round failed: ${err}`);
        // a watchtower that cannot verify is blind: say so while the challenge window is still open
        if (!this.lastOk.has(rollupId)) this.lastOk.set(rollupId, Date.now());
        const blindFor = (Date.now() - this.lastOk.get(rollupId)!) / 1000;
        // a first load right after a restart (sealed-scouts-1: 10+ minutes) is not blindness: other
        // watchers still cover the rollup. Only a rollup this process had already loaded alerts at once.
        // quiet while this process's first full load of the rollup is still running (sealed-scouts-1's
        // can take 30+ minutes after a restart), or within 30 minutes of starting
        const firstLoad = !this.loaded.has(rollupId) && (this.checking.has(rollupId) || Date.now() - this.startedAt < 30 * 60_000);
        if (blindFor >= BLIND_ALERT_S && !firstLoad) {
          this.blind.add(rollupId);
          // a stopped chain (a planned upgrade, say) blinds everyone but also stops the clock on
          // batches: report that instead of a false fraud warning
          const stalled = await chainStalledFor();
          if (stalled !== undefined && stalled > 120) {
            await alert("chain-halted", `the chain has produced no block for ${Math.round(stalled / 60)} min (an upgrade?); watching resumes when it does.`);
          } else {
            await alert(`blind:${rollupId}`, `BLIND on ${rollupId} for ${Math.round(blindFor / 60)} min: cannot verify its batches, so a wrong batch could finalise unchallenged. Last error: ${err.slice(0, 300)}`);
          }
        }
      }
    }
    writeFileSync(join(this.cfg.feedDir, "index.json"), JSON.stringify({ version: 1, watcher: this.cfg.me?.evm ?? null, reader: this.cfg.reader ?? "rdk", rollups: index }, null, 2));
  }

  /** Replace one rollup's entry in the feed index (index.json), keeping every other entry. */
  private upsertIndex(entry: { rollupId: string; updatedAt: string; batches: number; file: string }) {
    const path = join(this.cfg.feedDir, "index.json");
    let rollups: any[] = [];
    try { rollups = JSON.parse(readFileSync(path, "utf8")).rollups ?? []; } catch {}
    rollups = [...rollups.filter((x) => x.rollupId !== entry.rollupId), entry].sort((a, b) => String(a.rollupId).localeCompare(String(b.rollupId)));
    writeFileSync(path, JSON.stringify({ version: 1, watcher: this.cfg.me?.evm ?? null, reader: this.cfg.reader ?? "rdk", rollups }, null, 2));
  }

  private async entries(rollupId: string, from: number, to: number, accFrom: Uint8Array | string, hot = false): Promise<QledgerEntry[]> {
    const key = `${rollupId}:${from}:${to}:${hex(accFrom)}`;
    const hit = this.entryCache.get(key);
    if (hit) return hit;
    const ws = this.fromWs(rollupId, from, to, accFrom);
    if (ws) { this.entryCache.set(key, ws); return ws; }
    const flying = this.entryFlight.get(key);
    if (flying) return flying; // the prefetch is already reading this range
    const p = this.readEntries(rollupId, from, to, accFrom, hot, key);
    this.entryFlight.set(key, p);
    try {
      return await p;
    } finally {
      this.entryFlight.delete(key);
    }
  }

  private async readEntries(rollupId: string, from: number, to: number, accFrom: Uint8Array | string, hot: boolean, key: string): Promise<QledgerEntry[]> {
    const input = { chainId: NET.chainId, rollupId, from, to, accFrom };
    const got = this.cfg.reader === "independent" ? await fetchEntriesIndependent(hot ? this.hotPlainRest : this.plainRest, input) : await fetchQledgerEntriesPruneSafe(hot ? this.hotRest : this.rest, input);
    this.entryCache.set(key, got);
    return got;
  }

  async checkRollup(rollupId: string) {
    const env = { chainId: NET.chainId, rollupId };
    const rollupKey = keccak256(toHex(rollupId));
    const [rollup, inbox] = await Promise.all([this.rest.getRollup(rollupId), this.rest.getInbox(rollupId)]);
    if ((rollup as any).executionVm && (rollup as any).executionVm !== "qledger-v1") {
      throw new Error(`execution VM ${(rollup as any).executionVm} is not qledger-v1; nothing to re-execute`);
    }
    const cp = this.checkpoints.get(rollupId);
    let ledger = cp ? cp.ledger.clone() : new QledgerLedger();
    let acc: Uint8Array | string = cp ? cp.acc : EMPTY_INBOX_ACC;
    const verdicts: BatchVerdict[] = cp ? cp.verdicts.map((v) => ({ ...v })) : [];
    const toAttest: { index: number; facts: { stateRoot: Hex; withdrawalsRoot: Hex; exitRoot: Hex } }[] = [];
    // Cold start on a long rollup: read the batch list in pages of 100 and every entry up to the newest
    // batch in ONE read (one search, one accumulator check against the chain), then check batch by batch
    // from memory. Batch by batch over the API cost about three calls per batch: over an hour for
    // sealed-scouts-1's 3,500 batches, on a rollup that adds one a minute (1 Dec 2026).
    const startAt = cp ? cp.upto : 0;
    const listed = new Map<number, any>();
    let bulk: { from: number; to: number; entries: QledgerEntry[] } | undefined;
    if (!cp || Number((inbox as any).consumedSequence) - cp.end > 400) {
      try {
        for (const b of await (this.rest as any).listBatches(rollupId, { startIndex: startAt })) listed.set(Number(b.batchIndex), b);
        const live = [...listed.values()].filter((b) => b.status !== "rejected");
        const to = live.length ? Math.max(...live.map((b) => Number(b.inboxEnd))) : 0;
        const from = cp ? cp.end : 0;
        if (to - from > 400) {
          bulk = { from, to, entries: await this.entries(rollupId, from, to, acc) };
          this.log(`[${rollupId}] loaded ${listed.size} batches and ${bulk.entries.length} inbox entries in bulk`);
        }
      } catch (e: any) {
        this.log(`[${rollupId}] bulk load failed, checking batch by batch: ${String(e?.message ?? e).slice(0, 160)}`);
        listed.clear();
        bulk = undefined;
      }
    }
    // extend the checkpoint while batches are final and match; anything after is re-checked every round
    let prefixFinal = true;
    let lastEnd = cp ? cp.end : 0; // the inbox sequence our ledger has consumed up to
    let lastRoot = cp ? cp.root : ""; // the state root the newest batch claimed (the next batch's prev_state_root)
    // the index the chain gives the next submission: one past the newest batch that was not rejected,
    // because the chain reuses a rejected batch's index for the resubmission
    let trailingRejected = false; // the newest batches were rejected: the chain rolled back
    // The tip the hot path checks the next batch against: the state after the newest batch that checks
    // out. A wrong batch still in its window freezes it there, because that batch is about to be rejected
    // and the chain will take the next submission at its index, from that state. A wrong batch that
    // already finalised is followed, since the chain builds on it.
    let snap: Tip = { next: cp ? cp.upto : 0, end: cp ? cp.end : 0, root: cp ? cp.root : "", ledger: ledger.clone(), acc };
    let frozen = false;

    for (let i = cp ? cp.upto : 0; ; i++) {
      let b;
      try {
        b = listed.get(i) ?? (await this.rest.getBatch(rollupId, i));
      } catch (e) {
        if (isRestNotFound(e)) {
          // the end of the batch list: remember the tip so the hot path can check the next batch alone
          const cur = this.tips.get(rollupId);
          // move forward only, unless the chain shows a rollback (a stale round must not undo the hot path)
          if (!cur || snap.next >= cur.next || trailingRejected || frozen) this.tips.set(rollupId, snap);
          break;
        }
        throw e; // anything else fails the round loudly; never check only part of a rollup
      }
      const base = {
        index: i, status: b.status, inboxStart: b.inboxStart, inboxEnd: b.inboxEnd, submittedTime: b.submittedTime,
        stateRoot: hex(b.stateRoot), withdrawalsRoot: b.withdrawalsRoot ? hex(b.withdrawalsRoot) : "0x",
      };
      if (b.status === "rejected") {
        // not cached: the chain may reuse a rejected batch's index for a resubmission
        prefixFinal = false;
        trailingRejected = true;
        verdicts.push({ ...base, verdict: "rejected-on-chain", reason: "rejected by a fraud proof; its inbox range was rolled back" });
        continue;
      }
      let entries: QledgerEntry[];
      try {
        entries = bulk && Number(b.inboxStart) >= bulk.from && Number(b.inboxEnd) <= bulk.to
          ? bulk.entries.slice(Number(b.inboxStart) - bulk.from, Number(b.inboxEnd) - bulk.from)
          : await this.entries(rollupId, b.inboxStart, b.inboxEnd, acc);
      } catch (e) {
        // A batch seconds old on a busy rollup can carry entries the node's search index has not caught
        // up with (sealed-scouts-1 batches every few seconds). Stop the round at the previous batch, as
        // if the list ended there; the hot path and the next round check this one. Anything older, or any
        // other error, still fails the round.
        const fresh = Date.now() / 1000 - Number(b.submittedTime) < 180;
        if (fresh && /was not found in the node's transaction index/.test(String((e as any)?.message ?? e))) {
          console.log(`${new Date().toISOString()} [${rollupId}] batch ${i} is ${Math.round(Date.now() / 1000 - Number(b.submittedTime))} s old and the node has not indexed all its entries yet; checking it next round`);
          const cur = this.tips.get(rollupId);
          if (!cur || snap.next >= cur.next || trailingRejected || frozen) this.tips.set(rollupId, snap);
          break;
        }
        throw e;
      }
      const parent = ledger.clone();
      const result = executeQledger(env, ledger, entries);
      const stateOk = hex(result.stateRoot) === hex(b.stateRoot);
      const wdOk = root32(bytesToHex(result.withdrawalsRoot)) === root32(b.withdrawalsRoot);
      const accFrom = acc;
      acc = qledgerAccumulate({ chainId: NET.chainId, rollupId, from: b.inboxStart, accFrom: acc, entries });
      lastEnd = b.inboxEnd;
      lastRoot = hex(b.stateRoot);
      trailingRejected = false;

      if (stateOk && wdOk) {
        const ws = result.withdrawals as QledgerWithdrawal[];
        const tree = buildExitTree(ws.map((w) => ({ index: w.index, recipient: w.recipient, amount: w.amount })));
        const byIndex = new Map(tree.entries.map((e) => [e.withdrawal.index, e]));
        verdicts.push({
          ...base, verdict: "match", exitRoot: tree.root,
          withdrawals: ws.map((w, k) => ({
            index: w.index.toString(), recipient: w.recipient, recipientEvm: byIndex.get(w.index)?.recipientEvm ?? null,
            amountUqor: w.amount.toString(), exitProof: byIndex.get(w.index)?.proof ?? null,
            chainProof: qledgerWithdrawalProof(NET.chainId, rollupId, ws, k).map((p) => hex(p)),
          })),
        });
        // Only batches still in their challenge window: once a batch is final its withdrawals can be
        // paid by the chain directly, and confirming it would let an already-paid withdrawal be
        // advanced a second time.
        if (!frozen) snap = { next: i + 1, end: b.inboxEnd, root: hex(b.stateRoot), ledger: ledger.clone(), acc };
        if (b.status === "submitted") {
          toAttest.push({ index: i, facts: { stateRoot: hex(b.stateRoot), withdrawalsRoot: root32(b.withdrawalsRoot), exitRoot: tree.root } });
        }
        if (prefixFinal && b.status === "finalized") {
          this.checkpoints.set(rollupId, { upto: i + 1, end: lastEnd, root: lastRoot, ledger: ledger.clone(), acc, verdicts: verdicts.map((v) => ({ ...v })) });
        } else {
          prefixFinal = false;
        }
      } else {
        ledger = parent; // never build on a wrong batch
        prefixFinal = false;
        if (b.status === "submitted") frozen = true;
        else if (!frozen) snap = { next: i + 1, end: b.inboxEnd, root: hex(b.stateRoot), ledger: parent.clone(), acc };
        const reason = !stateOk ? "state root differs from re-execution" : "withdrawals root differs from re-execution";
        const v: BatchVerdict = { ...base, verdict: "mismatch", reason, challengeTx: null };
        if (b.status === "submitted" && this.cfg.mode === "challenge") {
          v.challengeTx = await this.challenge(rollupId, i, parent, accFrom, entries, b);
        }
        verdicts.push(v);
        this.log(`[${rollupId}] batch ${i} MISMATCH (${reason})`);
        const where = b.status === "submitted"
          ? (v.challengeTx ? `challenged: ${v.challengeTx}` : "still in its window and NOT challenged: send a fraud proof now")
          : `already ${b.status}: its window has closed`;
        await alert(`mismatch:${rollupId}:${i}:${b.status}${b.status === "submitted" ? `:${claimTag(b)}` : ""}`, `${rollupId} batch ${i} is WRONG (${reason}); ${where}.`, join(this.cfg.feedDir, "alerts-sent.json"));
      }
    }

    if (this.cfg.mode !== "observe") await this.attestAll(rollupId, rollupKey, toAttest, verdicts, verdicts.length);

    const oldestPending =
      inbox.headSequence > inbox.consumedSequence
        ? (await this.rest.getPostedData(rollupId, inbox.consumedSequence + 1).catch(() => undefined as any))?.height ?? null
        : null;
    const subs = await this.submissions(rollupId).catch(() => new Map<number, Provenance[]>());
    for (const v of verdicts) {
      const all = subs.get(v.index) ?? [];
      // the current batch at an index is the latest submission; earlier ones were rejected and rolled back
      (v as any).submission = all[all.length - 1] ?? null;
      if (all.length > 1) (v as any).replacedSubmissions = all.slice(0, -1);
    }
    const pool = this.poolOf(rollupKey) ? await this.poolState(rollupKey, verdicts.length, new Map(verdicts.map((v) => [v.index, v.status]))) : null;
    if (pool) for (const v of verdicts) (v as any).pool = pool.batches[v.index] ?? null;
    const feed = {
      version: 1,
      rollupId,
      rollupKey,
      lane: pool?.lane ?? null,
      updatedAt: new Date().toISOString(),
      watcher: this.cfg.me?.evm ?? null,
      mode: this.cfg.mode,
      reader: this.cfg.reader ?? "rdk",
      inbox: { head: inbox.headSequence, consumed: inbox.consumedSequence, oldestPendingHeight: oldestPending },
      // Every non-zero ledger account after the longest valid prefix of batches, so a wallet can show
      // real balances and nonces (the chain exposes neither for a rollup account). balance is in uqor.
      accounts: ledger.accounts().map((a) => ({ id: hex(a.id), balance: a.balance.toString(), nonce: Number(a.nonce) })),
      batches: verdicts,
    };
    writeFileSync(join(this.cfg.feedDir, `${rollupId}.json`), JSON.stringify(feed, null, 2));
    const m = verdicts.filter((v) => v.verdict === "match").length;
    this.log(`[${rollupId}] ${verdicts.length} batches: ${m} match, ${verdicts.filter((v) => v.verdict === "mismatch").length} mismatch, ${verdicts.filter((v) => v.verdict === "rejected-on-chain").length} rejected; inbox ${inbox.consumedSequence}/${inbox.headSequence}`);
    return feed;
  }

  /** Every batch-submitting transaction of a rollup, by batch index, oldest first, with its post-quantum provenance. */
  /**
   * Every batch's submission transaction(s), by batch index. The chain's tx search returns at most 100
   * per page, so each round reads the newest page (newest first) and, until the whole history is in,
   * one older page; what was found is kept, so a rollup with thousands of batches costs two requests a
   * round, at most one older page every 3 minutes. Post-quantum status lookups are capped per round and retried
   * later when they fail.
   */
  private subCache = new Map<string, { byIdx: Map<number, Provenance[]>; nextPage: number; done: boolean; unverified: Map<string, number>; lastBackfill: number }>();
  private async submissions(rollupId: string): Promise<Map<number, Provenance[]>> {
    let c = this.subCache.get(rollupId);
    if (!c) this.subCache.set(rollupId, (c = { byIdx: new Map(), nextPage: 2, done: false, unverified: new Map(), lastBackfill: 0 }));
    const q = encodeURIComponent(`rdk_inbox_consumed.rollup_id='${rollupId}'`);
    const page = async (n: number) =>
      (await restGet<any>(`/cosmos/tx/v1beta1/txs?query=${q}&limit=100&page=${n}&order_by=ORDER_BY_DESC`)).body;
    // the team's services share one IP and one API limit: fill in history slowly
    let budget = 3;
    const provOf = async (hash: string, height: number): Promise<Provenance> => {
      const known = this.provenance.get(hash);
      if (known) return known;
      let ts: any;
      if (budget > 0) {
        budget--;
        // QoreChain's MCP tool has no timeout: a stalled lookup hung W5's whole wicketgate-pay check for
        // 25 minutes (1 Dec). Give it 15 s; an unanswered lookup is retried on a later round
        const r: any = await Promise.race([
          PQ_STATUS.handler({ network: "testnet", target: hash }, MCP_CTX).catch(() => null),
          new Promise((res) => setTimeout(() => res(null), 15_000)),
        ]);
        ts = r?.transaction_status;
      }
      const prov = { tx: hash, height, signer: ts?.signer ?? null, pqVerified: ts?.verification?.verified ?? null, tier: ts?.tier ?? null };
      if (prov.pqVerified !== null) this.provenance.set(hash, prov);
      return prov;
    };
    const put = (idx: number, prov: Provenance) => {
      const list = (c!.byIdx.get(idx) ?? []).filter((x) => x.tx !== prov.tx);
      list.push(prov);
      list.sort((x, y) => x.height - y.height); // the latest submission at an index is the current batch
      c!.byIdx.set(idx, list);
      if (prov.pqVerified === null) c!.unverified.set(prov.tx, idx);
      else c!.unverified.delete(prov.tx);
    };
    const add = async (txs: any[]) => {
      for (const t of txs ?? []) {
        if (t.code !== 0) continue;
        const idx = t.events.filter((e: any) => e.type === "rdk_inbox_consumed").flatMap((e: any) => e.attributes).find((a: any) => a.key === "batch_index")?.value;
        if (idx === undefined) continue;
        put(Number(idx), await provOf(t.txhash, Number(t.height)));
      }
    };
    const first = await page(1);
    await add(first?.tx_responses);
    const total = Number(first?.total ?? first?.pagination?.total ?? 0);
    if (!c.done && Date.now() - c.lastBackfill > 180_000) {
      c.lastBackfill = Date.now();
      if (c.nextPage > Math.ceil(total / 100)) c.done = true;
      else {
        const older = await page(c.nextPage).catch(() => undefined);
        if (older) { await add(older.tx_responses); c.nextPage++; }
      }
    }
    // retry post-quantum lookups that failed or were over the cap
    for (const [hash, idx] of [...c.unverified]) {
      if (budget <= 0) break;
      const prev = c.byIdx.get(idx)?.find((x) => x.tx === hash);
      if (prev) put(idx, await provOf(hash, prev.height));
    }
    return c.byIdx;
  }

  /** The pool's view of each batch, so readers of the feed need no contract calls. */
  /** The pool this watcher attests to for a rollup: its LaneHub lane if configured, else the main pool. */
  /** Every pool this watcher attests to for a rollup: its LaneHub lanes if configured, else the main pool. */
  private poolsOf(rollupKey: Hex): Address[] {
    for (const [id, p] of Object.entries(this.cfg.pools ?? {})) if (keccak256(toHex(id)) === rollupKey) return Array.isArray(p) ? p : [p];
    return this.cfg.pool ? [this.cfg.pool] : [];
  }
  private poolOf(rollupKey: Hex): Address | undefined {
    for (const [id, p] of Object.entries(this.cfg.pools ?? {})) if (keccak256(toHex(id)) === rollupKey) return Array.isArray(p) ? p[0] : p;
    return this.cfg.pool;
  }

  private async poolState(rollupKey: Hex, n: number, verdictsStatus: Map<number, string> = new Map()) {
    const pool = this.poolOf(rollupKey)!;
    const l = (await publicClient.readContract({ address: pool, abi: POOL, functionName: "lanes", args: [rollupKey] })) as any[];
    const lane = { windowSecs: Number(l[0]), graceSecs: Number(l[1]), feeBps: Number(l[2]), quorum: Number(l[3]), lockPerWatcherQor: Number(l[4]) / 1e18, enabled: Boolean(l[5]) };
    const batches: Record<number, unknown> = {};
    if (!lane.enabled) return { lane, batches };
    // reads for batches not cached yet go out together, about 100 per HTTP request (a cold start
    // on sealed-scouts-1 was 3,500 one-by-one reads), then are handled in order as before
    const need: number[] = [];
    for (let i = 0; i < n; i++) {
      const hit = this.poolCache.get(`${pool}:${batchKeyOf(rollupKey, i)}`);
      if (hit) batches[i] = hit; else need.push(i);
    }
    const got = new Map<number, any[]>();
    await inChunks(need, 400, async (i) => {
      got.set(i, (await batchReadClient.readContract({ address: pool, abi: POOL, functionName: "getBatch", args: [batchKeyOf(rollupKey, i)] })) as any[]);
    });
    for (const i of need) {
      const bk = batchKeyOf(rollupKey, i);
      const b = got.get(i)!;
      batches[i] = {
        batchKey: bk,
        confirmed: b[1] > 0n,
        confirmedAt: b[1] > 0n ? new Date(Number(b[1]) * 1000).toISOString() : null,
        contested: b[2],
        released: b[3],
        openAdvances: Number(b[4]),
        coverQor: Number(b[5]) / 1e18,
        advancedQor: Number(b[6]) / 1e18,
        watchers: b[7],
      };
      const final = (verdictsStatus.get(i) ?? "") === "finalized";
      if (b[3] || (final && b[1] === 0n)) this.poolCache.set(`${pool}:${bk}`, batches[i]);
    }
    return { lane, batches };
  }

  private async attestAll(
    rollupId: string,
    rollupKey: Hex,
    todo: { index: number; facts: { stateRoot: Hex; withdrawalsRoot: Hex; exitRoot: Hex } }[],
    verdicts: BatchVerdict[],
    batchCount: number,
  ) {
    // every lane competing for this rollup gets the same verdicts; one lane failing never stops the others
    for (const pool of this.poolsOf(rollupKey)) {
      await this.attestPool(rollupId, rollupKey, pool, todo, verdicts, batchCount)
        .catch((e) => this.log(`[${rollupId}] attesting to ${pool.slice(0, 10)}: ${e?.shortMessage ?? e?.message ?? e}`));
    }
  }

  private async attestPool(
    rollupId: string,
    rollupKey: Hex,
    pool: Address,
    todo: { index: number; facts: { stateRoot: Hex; withdrawalsRoot: Hex; exitRoot: Hex } }[],
    verdicts: BatchVerdict[],
    batchCount: number,
  ) {
    const me = this.cfg.me!;
    const lane = (await publicClient.readContract({ address: pool, abi: POOL, functionName: "lanes", args: [rollupKey] })) as any[];
    if (!lane[5]) return; // no lane for this rollup
    // batches confirmed with my stake that can take no more advances: release the stake
    const now = BigInt(Math.floor(Date.now() / 1000));
    const toRelease: Hex[] = [];
    const scan: number[] = [];
    for (let i = 0; i < batchCount; i++) {
      const bk = batchKeyOf(rollupKey, i);
      if (!this.poolCache.has(`${pool}:${bk}`) && !this.sent.has(`r:${pool}:${bk}`)) scan.push(i); // else released, or nothing to release
    }
    await inChunks(scan, 400, async (i) => {
      const bk = batchKeyOf(rollupKey, i);
      const b = (await batchReadClient.readContract({ address: pool, abi: POOL, functionName: "getBatch", args: [bk] })) as any[];
      const confirmedAt = b[1] as bigint, released = b[3] as boolean, open = Number(b[4]);
      const mine = (b[7] as string[]).some((w) => w.toLowerCase() === me.evm.toLowerCase());
      if (mine && confirmedAt > 0n && !released && open === 0 && now > confirmedAt + BigInt(lane[0]) + BigInt(lane[1])) toRelease.push(bk);
    });
    const pending: typeof todo = [];
    const votes = new Map<number, Hex>();
    await inChunks(todo.map((t) => t.index), 400, async (i) => {
      votes.set(i, (await batchReadClient.readContract({ address: pool, abi: POOL, functionName: "voteOf", args: [batchKeyOf(rollupKey, i), me.evm] })) as Hex);
    });
    for (const t of todo) {
      const bk = batchKeyOf(rollupKey, t.index);
      const voted = votes.get(t.index)!;
      const v = verdicts.find((x) => x.index === t.index)!;
      if (t.facts.exitRoot === ZERO_ROOT && voted === ZERO_ROOT) {
        // nothing in this batch can be exited instantly, so no stake needs to stand behind it;
        // the verdict is still published in the feed
        v.attestationTx = "not-needed: no withdrawals to exit";
        continue;
      }
      if (voted !== ZERO_ROOT) {
        v.attestationTx = voted === factsHash(t.facts) ? "already-attested" : "attested-different-facts";
        continue;
      }
      if (!this.sent.has(`a:${pool}:${bk}`)) pending.push(t);
    }
    const txs = pending.length + toRelease.length;
    if (txs === 0) return;

    // one key may attest to several pools from several processes: one window at a time per key
    await withAccountLock(me, async () => {
      await openWindow(me, { blocks: 600, maxTxs: txs, maxValueUqor: await windowBudget(txs, 2_500_000n), allowedTargets: [pool] });
      try {
        const wallet = walletFor(me);
        for (const bk of toRelease) {
          this.sent.add(`r:${pool}:${bk}`);
          // another watcher of the same batch may release it first; that is fine
          const again = (await publicClient.readContract({ address: pool, abi: POOL, functionName: "getBatch", args: [bk] })) as any[];
          if (again[3]) continue;
          try {
            const hash = await wallet.writeContract({ address: pool, abi: POOL, functionName: "release", args: [bk], gas: 400_000n } as any);
            const rc = await publicClient.waitForTransactionReceipt({ hash });
            this.log(`[${rollupId}] released stake on ${bk.slice(0, 10)}: ${rc.status} ${hash}`);
          } catch (e: any) {
            this.log(`[${rollupId}] release of ${bk.slice(0, 10)} skipped: ${e?.shortMessage ?? e?.message ?? e}`);
          }
        }
        for (const t of pending) {
          const msg = (await publicClient.readContract({
            address: pool, abi: POOL, functionName: "attestationMessage", args: [rollupKey, BigInt(t.index), t.facts],
          })) as Hex;
          const sig = pqSign(me, msg);
          // Fixed gas: an estimate made before another watcher's vote lands misses the costlier
          // confirming path that this vote may then trigger. The chain bills at least half the
          // limit, so the limit is kept close to need: on pool v2.1 a vote uses about 340,000 gas
          // and a confirming vote about 426,000 (measured 18 Nov); 560,000 leaves 31% headroom.
          const hash = await wallet.writeContract({ address: pool, abi: POOL, functionName: "attest", args: [rollupKey, BigInt(t.index), t.facts, sig], gas: 560_000n } as any);
          const rc = await publicClient.waitForTransactionReceipt({ hash });
          const v = verdicts.find((x) => x.index === t.index)!;
          v.attestationTx = rc.status === "success" ? hash : `reverted:${hash}`;
          if (rc.status === "success") {
            this.sent.add(`a:${pool}:${batchKeyOf(rollupKey, t.index)}`);
          }
          this.log(`[${rollupId}] attested batch ${t.index}${this.poolsOf(rollupKey).length > 1 ? ` to ${pool.slice(0, 10)}` : ""}: ${rc.status} ${hash} (gas ${rc.gasUsed})`);
        }
      } finally {
        await closeWindow(me);
      }
    });
  }

  /** Who won the challenge on a rejected batch (the chain's rdk_fraud_upheld event), named if it is one of our watchers. */
  private async whoChallenged(rollupId: string, index: number): Promise<string | undefined> {
    const txs = await this.plainRest.searchTxs(`rdk_fraud_upheld.rollup_id='${rollupId}'`);
    for (const tx of [...txs].reverse()) {
      for (const ev of (tx as any)?.events ?? []) {
        if (ev?.type !== "rdk_fraud_upheld") continue;
        const a = Object.fromEntries((ev.attributes ?? []).map((x: any) => [x.key, x.value]));
        if (Number(a.batch_index) !== index) continue;
        const ours = await teamWatcherName(a.challenger);
        return `${ours ? `our watcher ${ours}` : a.challenger} (tx ${(tx as any).txhash})`;
      }
    }
    return undefined;
  }

  private async challenge(rollupId: string, index: number, parent: QledgerLedger, accFrom: Uint8Array | string, entries: QledgerEntry[], b: any) {
    // the chain reuses a rejected batch's index for the next submission, so a challenge is remembered
    // by what the batch claims, not by its index alone: a repeat forgery at that index is challenged again
    const key = `c:${rollupId}:${index}:${hex(b.stateRoot)}:${b.withdrawalsRoot ? hex(b.withdrawalsRoot) : "-"}:${b.dataHash ? hex(b.dataHash) : "-"}`;
    if (this.sent.has(key) || this.inFlight.has(key)) return "sent";
    this.inFlight.add(key);
    try {
      return await this.challengeOnce(rollupId, index, parent, accFrom, entries, b, key);
    } finally {
      this.inFlight.delete(key);
    }
  }

  private inFlight = new Set<string>();

  private async challengeOnce(rollupId: string, index: number, parent: QledgerLedger, accFrom: Uint8Array | string, entries: QledgerEntry[], b: any, key: string) {
    const env = { chainId: NET.chainId, rollupId };
    const t0 = Date.now();
    const { proof } = buildQledgerFraudProof(env, parent, accFrom, entries);
    const claim = {
      inboxStart: b.inboxStart, inboxEnd: b.inboxEnd, dataHash: b.dataHash,
      prevStateRoot: b.prevStateRoot, stateRoot: b.stateRoot, withdrawalsRoot: b.withdrawalsRoot ?? "",
    };
    if (!checkQledgerFraud(env, claim, proof)) {
      this.log(`[${rollupId}] batch ${index}: local fraud check says the batch is right; not challenging`);
      return null;
    }
    let r;
    try {
      const tProof = Date.now() - t0;
      const msgs = [challengeBatchMsg({ challenger: this.cfg.me!.cosmos, rollupId, batchIndex: index, proof })];
      const log = (m: string) => this.log(`[${rollupId}] ${m}`);
      const gas = challengeGas(proof);
      try {
        r = await sendNative(this.cfg.me!, msgs, { gas, log });
      } catch (e: any) {
        // still out of gas: send once more with three times what the chain says it used
        const used = Number(String(e?.message).match(/gasUsed:\s*(\d+)/)?.[1]);
        if (!/out of gas/i.test(String(e?.message)) || !Number.isFinite(used)) throw e;
        log(`out of gas at ${gas} (used ${used}); sending again with ${Math.ceil(Math.max(used, gas) * 3)}`);
        r = await sendNative(this.cfg.me!, msgs, { gas: Math.ceil(Math.max(used, gas) * 3), log });
      }
      this.log(`[${rollupId}] batch ${index}: fraud proof built and checked in ${tProof} ms, challenge sent and included ${Date.now() - t0 - tProof} ms later`);
    } catch (e: any) {
      // another watcher got there first: the batch is already rejected
      if (/is rejected|already finalized|already rejected/i.test(String(e?.message))) {
        this.sent.add(key);
        const who = await this.whoChallenged(rollupId, index).catch(() => undefined);
        this.log(`[${rollupId}] batch ${index} was already rejected by ${who ?? "another challenger"}`);
        return who ? `rejected-by ${who}` : "rejected-by-another-watcher";
      }
      throw e;
    }
    this.sent.add(key);
    this.log(`[${rollupId}] CHALLENGED batch ${index}: ${explorerTx(r.transactionHash)}`);
    return r.transactionHash;
  }
}

/** Our own watchers' names by address (W1..W5), from the team key file when present. */
let teamNames: Map<string, string> | undefined;
async function teamWatcherName(address: string): Promise<string | undefined> {
  if (!teamNames) {
    // team watchers whose keys live on other machines (their key never comes here)
    teamNames = new Map([["qor1ratyegj6gxuvdaqjzh7f7x2ufs5f5rgmpu79vw", "Wicketgate 6"]]);
    for (const role of ["W1", "W2", "W3", "W4", "W5"]) {
      try {
        teamNames.set((await account(role)).cosmos, `Wicketgate ${role.slice(1)}`);
      } catch {}
    }
  }
  return teamNames.get(address);
}

/** Run `fn` over `items`, `size` at a time (reads made together share batched HTTP requests). */
async function inChunks<T>(items: T[], size: number, fn: (x: T) => Promise<void>) {
  for (let k = 0; k < items.length; k += size) await Promise.all(items.slice(k, k + size).map(fn));
}
