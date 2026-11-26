// Inbox entries straight from the chain's websocket, so a watcher's hot path needs no REST read
// (and no rate limit can delay it in a fraud race). Each Tx event carries the transaction's raw
// bytes and its events: an rdk_data_posted event names the rollup, the inbox sequence, the sha256
// of the posted bytes and the chain's inbox accumulator after it; the bytes themselves are found
// anywhere inside the transaction by that hash (so a post wrapped in authz MsgExec is found too).
// Deposits are rebuilt from their event, as the independent reader does. Nothing here is trusted
// on its own: the watcher recomputes the accumulator over the entries and uses them only if it
// equals the chain's inbox_acc; otherwise it reads the chain as before.
import { encodeQledgerDeposit, hexToBytes, QLEDGER_DEPOSIT_POSTER_PREFIX, type QledgerEntry } from "@qorechain/rdk";
import { payloadCandidates } from "./independent-entries.js";

export interface WsInboxEntry {
  rollupId: string;
  seq: number;
  entry: QledgerEntry;
  /** The chain's inbox accumulator after this entry (hex), when the event carries it. */
  inboxAcc?: string;
}

const norm = (h: string) => String(h ?? "").replace(/^0x/i, "").toLowerCase();

/** Entries posted or deposited by one transaction, from a websocket Tx result. Never throws. */
export function inboxEntriesFromWs(result: any): WsInboxEntry[] {
  try {
    const ev: Record<string, string[]> = result?.events ?? {};
    const txr = result?.data?.value?.TxResult;
    if (!txr || Number(txr.result?.code ?? 0) !== 0) return [];
    const height = BigInt(String(txr.height ?? "0"));
    const out: WsInboxEntry[] = [];
    const posted = ev["rdk_data_posted.rollup_id"] ?? [];
    if (posted.length && typeof txr.tx === "string") {
      const candidates = payloadCandidates(txr.tx);
      posted.forEach((rollupId, k) => {
        const seq = Number(ev["rdk_data_posted.sequence"]?.[k]);
        const payload = candidates.get(norm(ev["rdk_data_posted.data_hash"]?.[k] ?? ""));
        if (!Number.isInteger(seq) || !payload) return;
        out.push({ rollupId, seq, entry: { height, poster: ev["rdk_data_posted.poster"]?.[k] ?? "", payload: Uint8Array.from(payload) } as QledgerEntry, inboxAcc: ev["rdk_data_posted.inbox_acc"]?.[k] });
      });
    }
    const deposits = ev["rdk_rollup_deposit.rollup_id"] ?? [];
    deposits.forEach((rollupId, k) => {
      const seq = Number(ev["rdk_rollup_deposit.sequence"]?.[k]);
      const account = ev["rdk_rollup_deposit.account"]?.[k];
      const amount = (ev["rdk_rollup_deposit.amount"]?.[k] ?? "").replace(/uqor$/, "");
      const depositor = ev["rdk_rollup_deposit.depositor"]?.[k];
      if (!Number.isInteger(seq) || !account || !/^\d+$/.test(amount) || !depositor) return;
      out.push({
        rollupId, seq,
        entry: { height, poster: QLEDGER_DEPOSIT_POSTER_PREFIX + depositor, payload: encodeQledgerDeposit(hexToBytes(account), BigInt(amount)) } as QledgerEntry,
        inboxAcc: ev["rdk_rollup_deposit.inbox_acc"]?.[k],
      });
    });
    return out;
  } catch {
    return [];
  }
}
