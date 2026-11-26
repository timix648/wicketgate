import { describe, expect, it } from "vitest";
import { createRdkRegistry, mapBatchView, submitBatchMsg } from "@qorechain/rdk";
import { TxBody, TxRaw } from "cosmjs-types/cosmos/tx/v1beta1/tx";
import { MsgExec } from "cosmjs-types/cosmos/authz/v1beta1/tx";
import { batchViewFromSubmission, submittedBatchesFromTx } from "../src/batch-msg.js";

const reg = createRdkRegistry() as any;
const bytes = (n: number, fill: number) => new Uint8Array(n).fill(fill);
const hx = (u: Uint8Array) => Buffer.from(u).toString("hex");

function txOf(anys: { typeUrl: string; value: Uint8Array }[]) {
  const bodyBytes = TxBody.encode(TxBody.fromPartial({ messages: anys })).finish();
  return Buffer.from(TxRaw.encode(TxRaw.fromPartial({ bodyBytes, authInfoBytes: new Uint8Array(), signatures: [] })).finish()).toString("base64");
}
const any = (eo: { typeUrl: string; value: unknown }) => ({ typeUrl: eo.typeUrl, value: reg.encode(eo) });

const input = {
  sequencer: "qor16087dpc985wvk6hlsl2x8p0kyumz394q0lvm6k", rollupId: "test-rollup", batchIndex: 37,
  stateRoot: bytes(32, 7), prevStateRoot: bytes(32, 6), txCount: 3, dataHash: bytes(32, 9), withdrawalsRoot: bytes(32, 5),
};
// the chain's REST record for the same batch (roots as hex), as the RDK reads it
const rest = (extra: Record<string, unknown> = {}) => mapBatchView({
  rollup_id: "test-rollup", batch_index: "37", tx_count: "3", status: "submitted",
  state_root: hx(input.stateRoot), prev_state_root: hx(input.prevStateRoot), data_hash: hx(input.dataHash),
  withdrawals_root: hx(input.withdrawalsRoot), inbox_start: "120", inbox_end: "123", ...extra,
});
const keyFields = (v: any) => ({ rollupId: v.rollupId, batchIndex: v.batchIndex, stateRoot: v.stateRoot, prevStateRoot: v.prevStateRoot, txCount: v.txCount, dataHash: v.dataHash, withdrawalsRoot: v.withdrawalsRoot, status: v.status, inboxStart: v.inboxStart, inboxEnd: v.inboxEnd });

describe("batches decoded from the submitting transaction", () => {
  it("match the chain's batch record field for field", () => {
    const [s] = submittedBatchesFromTx(txOf([any(submitBatchMsg(input))]));
    expect(s).toMatchObject({ rollupId: "test-rollup", batchIndex: 37, txCount: 3 });
    expect(keyFields(batchViewFromSubmission(s, 120))).toEqual(keyFields(rest()));
  });

  it("read an empty withdrawals root the way the chain's record does", () => {
    const [s] = submittedBatchesFromTx(txOf([any(submitBatchMsg({ ...input, withdrawalsRoot: undefined }))]));
    expect(batchViewFromSubmission(s, 120).withdrawalsRoot).toBe(rest({ withdrawals_root: "" }).withdrawalsRoot);
  });

  it("find a submission wrapped in authz MsgExec", () => {
    const inner = any(submitBatchMsg(input));
    const exec = { typeUrl: "/cosmos.authz.v1beta1.MsgExec", value: MsgExec.encode(MsgExec.fromPartial({ grantee: input.sequencer, msgs: [inner] })).finish() };
    const got = submittedBatchesFromTx(txOf([exec]));
    expect(got).toHaveLength(1);
    expect(keyFields(batchViewFromSubmission(got[0], 120))).toEqual(keyFields(rest()));
  });

  it("return nothing for other transactions and garbage, never throw", () => {
    expect(submittedBatchesFromTx(txOf([]))).toEqual([]);
    expect(submittedBatchesFromTx("not base64 at all")).toEqual([]);
    expect(submittedBatchesFromTx(Buffer.from([1, 2, 3]).toString("base64"))).toEqual([]);
  });
});
