// GET /api/account/<rollupId>/<accountId> -> { balance, nonce, seq, height, at } | { found: false, ... }
// A rollup account's balance and nonce after every inbox entry so far, replayed by the team's
// account-state service from the rollup's inbox on QoreChain. A based rollup's inbox fixes what each
// entry does once its block is final, so this is known seconds after a deposit or payment; the next
// batch must commit to exactly this state, or be challenged. 404 for a rollup not followed this way
// (the wallet then uses the watchers' feed).
import { NextResponse } from "next/server";
import { getStore } from "../../../../../lib/server/store";
import { fail, guarded, ROLLUP_ID } from "../../../../../lib/server/http";

export const dynamic = "force-dynamic";

type Acct = { balance: string; nonce: string; seq: number; at: number };
type Head = { seq: number; height: number; at: number };

export async function GET(_req: Request, { params }: { params: Promise<{ rollupId: string; accountId: string }> }) {
  return guarded(async () => {
    const { rollupId, accountId } = await params;
    const id = accountId.replace(/^0x/i, "").toLowerCase();
    if (!ROLLUP_ID.test(rollupId) || !/^[0-9a-f]{64}$/.test(id)) return fail(400, "A rollup id and a 32-byte account id in hex are required");
    const [acct, head] = await getStore().readMany<Acct | Head>([`wg:acct:${rollupId}:${id}`, `wg:acct-head:${rollupId}`]);
    if (!head) return fail(404, `${rollupId} is not followed from its inbox; use the watchers' feed`);
    const h = head as Head;
    const body = acct
      ? { found: true, balance: (acct as Acct).balance, nonce: (acct as Acct).nonce, seq: h.seq, height: h.height, at: h.at }
      : { found: false, balance: "0", nonce: "0", seq: h.seq, height: h.height, at: h.at };
    // a 2-second shared cache: many open wallets cost the store one read per account every 2 s at most
    return new NextResponse(JSON.stringify(body), { headers: { "content-type": "application/json", "cache-control": "public, s-maxage=2, stale-while-revalidate=2" } });
  });
}
