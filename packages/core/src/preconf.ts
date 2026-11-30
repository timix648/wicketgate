// Based pre-confirmations. A based rollup's state is a function of its inbox on the chain: once an
// entry is in a block, what it does is fixed, whatever batch later carries it. So a pre-confirmer
// can replay the inbox itself, see that entry N withdraws X to a pool's exit address, and sign
// that with its ML-DSA-87 key minutes before any batch exists. PreconfPool pays against two such
// signatures and is repaid when the batch finalises; if the withdrawal never arrives, the two
// signers' bonds repay it.
import {
  EMPTY_INBOX_ACC,
  QledgerLedger,
  RestClient,
  executeQledger,
  qledgerAccumulate,
  type QledgerWithdrawal,
  QLEDGER_DEPOSIT_POSTER_PREFIX,
} from "@qorechain/rdk";
import { encodeAbiParameters, getAddress, keccak256, toHex, type Address, type Hex } from "viem";
import { NET } from "./env.js";
import { recipientAddress } from "./exit-tree.js";
import { politeFetch } from "./polite.js";
import { fetchQledgerEntriesPruneSafe, robustRest } from "./robust-rest.js";

export const PRECONF_TYPEHASH = keccak256(toHex("wicketgate.preconf.v1"));

/** What two pre-confirmers sign; the same fields, in the same order, as PreconfPool.Terms. */
export interface PreconfTerms {
  rollupKey: Hex;
  inboxIndex: bigint;
  beneficiary: Address;
  amountUqor: bigint;
  salt: Hex;
  deadline: bigint;
}

export const rollupKeyOf = (rollupId: string) => keccak256(toHex(rollupId));

/** The exact bytes PreconfPool.preconfMessage returns, so a signer needs no chain read to sign. */
export function preconfMessage(pool: Address, t: PreconfTerms, chainId = BigInt(NET.evmChainId)): Hex {
  return encodeAbiParameters(
    [
      { type: "bytes32" }, { type: "uint256" }, { type: "address" }, { type: "bytes32" }, { type: "uint64" },
      { type: "address" }, { type: "uint256" }, { type: "bytes32" }, { type: "uint64" },
    ],
    [PRECONF_TYPEHASH, chainId, pool, t.rollupKey, t.inboxIndex, t.beneficiary, t.amountUqor, t.salt, t.deadline],
  );
}

/** A withdrawal that an inbox entry makes, found by replaying the inbox. */
export interface InboxWithdrawal {
  inboxIndex: number;
  height: number;
  recipientEvm: Address;
  amountUqor: bigint;
  /** As the batch commits it (global index, bech32 recipient), for the withdrawal proof. */
  raw: QledgerWithdrawal;
}

/**
 * Follows one rollup's inbox from its first entry and replays every entry in order, one at a time,
 * so each withdrawal is tied to the exact entry that made it. Needs no batch: this is the state
 * the next batch must commit to, or be challenged.
 */
export class InboxFollower {
  private rest = robustRest(new RestClient(NET.rest, { fetch: politeFetch as any }));
  private ledger = new QledgerLedger();
  private acc: Uint8Array | string = EMPTY_INBOX_ACC;
  /** Inbox entries replayed so far (entries are numbered from 1). */
  seq = 0;
  /** The block height of the newest replayed entry (a deposit at or below it is in the state). */
  lastHeight = 0;
  readonly withdrawals: InboxWithdrawal[] = [];
  /** The state root after each replayed entry, to compare with the batches when they come. */
  readonly rootAt = new Map<number, string>();
  /** Withdrawals to non-EVM recipients, kept only so a batch's full list can be rebuilt. */
  private others: { inboxIndex: number; raw: QledgerWithdrawal }[] = [];
  private catching?: Promise<number>;

  constructor(readonly rollupId: string) {}

  /** Replay up to the inbox head; returns the head. Concurrent callers share one read. */
  catchUp(): Promise<number> {
    if (!this.catching) {
      this.catchingSince = Date.now();
      this.catching = this.doCatchUp().finally(() => { this.catching = undefined; this.catchingSince = undefined; });
    }
    return this.catching;
  }

  /** When the chain read now in progress started (undefined when none is): a stuck read shows here. */
  catchingSince?: number;

  private async doCatchUp(): Promise<number> {
    const head = Number((await this.rest.getInbox(this.rollupId)).headSequence);
    while (this.seq < head) {
      const to = Math.min(head, this.seq + 200);
      const entries = await fetchQledgerEntriesPruneSafe(this.rest, {
        chainId: NET.chainId, rollupId: this.rollupId, from: this.seq, to, accFrom: this.acc,
      } as any);
      if (entries.length !== to - this.seq) throw new Error(`inbox ${this.seq + 1}..${to}: read ${entries.length} entries`);
      const env = { chainId: NET.chainId, rollupId: this.rollupId };
      for (let k = 0; k < entries.length; k++) {
        // replaying checks every entry's post-quantum signature: hand the event loop back every few
        // entries, so a signer replaying a long inbox still answers requests meanwhile
        if (k && k % 8 === 0) await new Promise((r) => setImmediate(r));
        const e: any = entries[k];
        const r = executeQledger(env, this.ledger, [e]);
        this.rootAt.set(this.seq + k + 1, toHex(r.stateRoot));
        if (Number(e.height) > this.lastHeight) this.lastHeight = Number(e.height);
        for (const w of r.withdrawals) {
          const evm = recipientAddress(w.recipient);
          if (evm) this.withdrawals.push({ inboxIndex: this.seq + k + 1, height: Number(e.height), recipientEvm: evm, amountUqor: w.amount, raw: w });
          else this.others.push({ inboxIndex: this.seq + k + 1, raw: w });
        }
      }
      this.acc = qledgerAccumulate({ chainId: NET.chainId, rollupId: this.rollupId, from: this.seq, accFrom: this.acc, entries } as any);
      this.seq = to;
    }
    for (const k of [...this.pendingWs.keys()]) if (k <= this.seq) this.pendingWs.delete(k);
    return head;
  }

  /** Entries seen on the websocket that are not replayed yet, by inbox sequence. */
  private pendingWs = new Map<number, { entry: any; inboxAcc?: string }>();

  /**
   * Replay entries delivered by the chain's websocket, with no REST read. Only the run of entries
   * that follows straight on from what is replayed is applied, and only if it reproduces the chain's
   * own inbox accumulator (carried by the last entry's event); returns false when there is a gap or a
   * mismatch, so the caller reads the chain instead (catchUp). Never throws.
   */
  ingest(items: { rollupId: string; seq: number; entry: any; inboxAcc?: string }[], opts: { depositsWithoutAcc?: boolean } = {}): boolean {
    try {
      for (const it of items) if (it.rollupId === this.rollupId && it.seq > this.seq) this.pendingWs.set(it.seq, { entry: it.entry, inboxAcc: it.inboxAcc });
      if (this.catching) return false; // a chain read is replaying right now: keep these for after it
      const run: { entry: any; inboxAcc?: string }[] = [];
      for (let n = this.seq + 1; this.pendingWs.has(n); n++) run.push(this.pendingWs.get(n)!);
      if (!run.length) return this.pendingWs.size === 0;
      // the accumulator must match at the end of the run (find the last entry that carries one)
      let upto = run.length;
      while (upto > 0 && !run[upto - 1].inboxAcc) upto--;
      // deposits carry no accumulator in their event. With depositsWithoutAcc (display only, never for
      // vouching) a run that ends in deposits is applied as the chain announced it; the next post's
      // accumulator then checks the whole chain of entries, and a mismatch makes the caller replay.
      const isDeposit = (r: { entry: any }) => typeof r.entry?.poster === "string" && r.entry.poster.startsWith(QLEDGER_DEPOSIT_POSTER_PREFIX);
      const trusted = opts.depositsWithoutAcc && run.slice(upto).every(isDeposit) ? run.length : upto;
      if (!trusted) return false;
      if (upto) {
        const checked = qledgerAccumulate({ chainId: NET.chainId, rollupId: this.rollupId, from: this.seq, accFrom: this.acc, entries: run.slice(0, upto).map((r) => r.entry) } as any);
        const want = String(run[upto - 1].inboxAcc).replace(/^0x/, "").toLowerCase();
        const got = (typeof checked === "string" ? checked : Buffer.from(checked as Uint8Array).toString("hex")).replace(/^0x/, "").toLowerCase();
        if (got !== want) return false;
      }
      upto = trusted;
      const entries = run.slice(0, upto).map((r) => r.entry);
      const acc = qledgerAccumulate({ chainId: NET.chainId, rollupId: this.rollupId, from: this.seq, accFrom: this.acc, entries } as any);
      const env = { chainId: NET.chainId, rollupId: this.rollupId };
      entries.forEach((e: any, k: number) => {
        const r = executeQledger(env, this.ledger, [e]);
        this.rootAt.set(this.seq + k + 1, toHex(r.stateRoot));
        if (Number(e.height) > this.lastHeight) this.lastHeight = Number(e.height);
        for (const w of r.withdrawals) {
          const evm = recipientAddress(w.recipient);
          if (evm) this.withdrawals.push({ inboxIndex: this.seq + k + 1, height: Number(e.height), recipientEvm: evm, amountUqor: w.amount, raw: w });
          else this.others.push({ inboxIndex: this.seq + k + 1, raw: w });
        }
      });
      for (let n = this.seq + 1; n <= this.seq + upto; n++) this.pendingWs.delete(n);
      this.acc = acc;
      this.seq += upto;
      return upto === run.length && this.pendingWs.size === 0;
    } catch {
      return false;
    }
  }

  /** The inbox head on the chain, without replaying. */
  async head(): Promise<number> {
    return Number((await this.rest.getInbox(this.rollupId)).headSequence);
  }

  /** Every account with a balance or a nonce, after the entries replayed so far. */
  accounts(): { id: Uint8Array; balance: bigint; nonce: bigint }[] {
    return this.ledger.accounts();
  }

  /** Every withdrawal a batch covering inbox (from, to] commits, in order, as its proof needs. */
  batchWithdrawals(from: number, to: number): QledgerWithdrawal[] {
    return [...this.withdrawals, ...this.others]
      .filter((w) => w.inboxIndex > from && w.inboxIndex <= to)
      .map((w) => w.raw)
      .sort((a, b) => (a.index < b.index ? -1 : a.index > b.index ? 1 : 0));
  }

  /** The inbox entry that withdraws exactly `amountUqor` to `exitAddr`, if the inbox has one. */
  find(exitAddr: Address, amountUqor: bigint): InboxWithdrawal | undefined {
    const a = getAddress(exitAddr);
    return this.withdrawals.find((w) => w.recipientEvm === a && w.amountUqor === amountUqor);
  }
}
