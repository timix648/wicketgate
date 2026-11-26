// Rollup posts made by an x/group proposal that is executed later. The chain runs a group proposal's
// messages when it is executed (cosmos.group.v1.MsgExec, or a MsgVote that executes it), so the
// rdk_data_posted event sits in that later transaction while the posted bytes sit in the transaction
// that submitted the proposal. A reader that looks for the bytes only in the event's transaction is
// blind to such a post, and so to the batch that consumes it: the same class of blind spot as the
// authz-wrapped post behind wicketgate-pay batch 12 (19 Nov 2026). QoreChain's RDK 0.9.1 handles it
// by reading the submitting transaction back; this does the same for Wicketgate's two readers.
// Whatever is found is still only accepted if it matches the hash the chain committed to and the
// chain's inbox accumulator.

const GROUP_EXEC = "/cosmos.group.v1.MsgExec";
const GROUP_VOTE = "/cosmos.group.v1.MsgVote";
const EXEC_EVENT = "cosmos.group.v1.EventExec";
const SUBMIT_EVENT = "cosmos.group.v1.EventSubmitProposal";

const unquote = (v: unknown) => String(v ?? "").replace(/^"+|"+$/g, "");

/** The ids of group proposals a transaction executes (by MsgExec or MsgVote, or by its EventExec). */
export function executedProposalIds(tx: any): string[] {
  const ids = new Set<string>();
  for (const m of tx?.tx?.body?.messages ?? []) {
    if ((m?.["@type"] === GROUP_EXEC || m?.["@type"] === GROUP_VOTE) && m.proposal_id != null) ids.add(unquote(m.proposal_id));
  }
  for (const ev of tx?.events ?? []) {
    if (ev?.type !== EXEC_EVENT) continue;
    for (const a of ev.attributes ?? []) if (a?.key === "proposal_id") ids.add(unquote(a.value));
  }
  return [...ids].filter((x) => /^\d+$/.test(x));
}

/** The transaction that submitted group proposal `id`, found by its EventSubmitProposal. */
export async function proposalSubmitTx(search: (query: string) => Promise<any[]>, id: string): Promise<any | undefined> {
  // the SDK writes typed-event attributes JSON-encoded ("\"5\""); accept the bare form too
  for (const q of [`${SUBMIT_EVENT}.proposal_id='"${id}"'`, `${SUBMIT_EVENT}.proposal_id='${id}'`]) {
    const found = await search(q).catch(() => [] as any[]);
    if (Array.isArray(found) && found.length) return found[0];
  }
  return undefined;
}
