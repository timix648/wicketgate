// Batches read straight from the transaction that submitted them. The chain's websocket delivers each
// transaction's raw bytes with its events, and a MsgSubmitBatch carries everything a watcher needs to
// re-check the batch: index, state root, previous state root, entry count, data hash and withdrawals
// root. Decoding it saves the watcher's one remaining read when a batch lands. The result has the same
// shape as the chain's own batch record (REST JSON), so it goes through the RDK's
// mapBatchView exactly like a fetched batch. The chain serves batch roots as hex strings.
import { createRdkRegistry, mapBatchView, type BatchView } from "@qorechain/rdk";
import { TxBody, TxRaw } from "cosmjs-types/cosmos/tx/v1beta1/tx";
import { MsgExec } from "cosmjs-types/cosmos/authz/v1beta1/tx";

export const SUBMIT_BATCH_TYPE = "/qorechain.rdk.v1.MsgSubmitBatch";
const EXEC_TYPE = "/cosmos.authz.v1beta1.MsgExec";

export interface SubmittedBatch {
  rollupId: string;
  batchIndex: number;
  txCount: number;
  /** REST-shaped fields (hex bytes, as the chain serves them), for mapBatchView once the inbox range is known */
  raw: Record<string, unknown>;
}

let registry: any;
const hexOf = (v: unknown) => (v instanceof Uint8Array && v.length ? Buffer.from(v).toString("hex") : "");

function* messages(anys: { typeUrl: string; value: Uint8Array }[], depth = 0): Generator<{ typeUrl: string; value: Uint8Array }> {
  for (const m of anys) {
    if (m.typeUrl === EXEC_TYPE && depth < 3) yield* messages(MsgExec.decode(m.value).msgs as any, depth + 1);
    else yield m;
  }
}

/** Every MsgSubmitBatch in a transaction (base64 TxRaw), including ones inside authz MsgExec. Never throws. */
export function submittedBatchesFromTx(txBase64: string): SubmittedBatch[] {
  try {
    registry ??= createRdkRegistry();
    const body = TxBody.decode(TxRaw.decode(Buffer.from(txBase64, "base64")).bodyBytes);
    const out: SubmittedBatch[] = [];
    for (const m of messages(body.messages as any)) {
      if (m.typeUrl !== SUBMIT_BATCH_TYPE) continue;
      const d = registry.decode(m);
      const rollupId = String(d.rollupId ?? d.rollup_id ?? "");
      const batchIndex = Number(d.batchIndex ?? d.batch_index);
      const txCount = Number(d.txCount ?? d.tx_count);
      if (!rollupId || !Number.isInteger(batchIndex) || !Number.isInteger(txCount)) continue;
      out.push({
        rollupId, batchIndex, txCount,
        raw: {
          rollup_id: rollupId, batch_index: String(batchIndex), tx_count: String(txCount),
          state_root: hexOf(d.stateRoot ?? d.state_root), prev_state_root: hexOf(d.prevStateRoot ?? d.prev_state_root),
          data_hash: hexOf(d.dataHash ?? d.data_hash), withdrawals_root: hexOf(d.withdrawalsRoot ?? d.withdrawals_root),
          status: "submitted",
        },
      });
    }
    return out;
  } catch {
    return [];
  }
}

/** The batch record for a decoded submission whose inbox range starts where the previous batch ended. */
export function batchViewFromSubmission(s: SubmittedBatch, inboxStart: number): BatchView & { inboxStart: number; inboxEnd: number } {
  return mapBatchView({ ...s.raw, inbox_start: String(inboxStart), inbox_end: String(inboxStart + s.txCount) }) as any;
}
