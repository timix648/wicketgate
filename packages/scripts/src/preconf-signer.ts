// A Wicketgate pre-confirmer. It replays a rollup's inbox on its own, and when asked to vouch for a
// withdrawal to a PreconfPool exit address, signs the terms with its ML-DSA-87 key only if the
// inbox entry that makes exactly that withdrawal is already on the chain. Its bond in the pool pays
// for a wrong signature, so it trusts no one: not the caller, not the operator, not the batches.
// Two run on this server under separate keys, each with its own replay.
//   POST /sign { rollupId, beneficiary, salt, amountUqor, deadline } -> { signer, inboxIndex, signature }
//   GET  /health -> { signer, rollups: { id: inboxHead } }
// It finds every qledger-v1 rollup itself, as the watchers do, and vouches only where a batch will
// come: rollups we batch ourselves, or rollups that are visibly live (core/preconf-policy.ts), with
// at most PER_ROLLUP_CAP_UQOR outstanding on any rollup we do not batch.
// Usage: npx tsx src/preconf-signer.ts --as PRECONF_1 --port 8791 [--rollup all|id,...] [--status-file path]
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { getAddress, isAddress, type Address, type Hex } from "viem";
import { account, NET } from "@wicketgate/core/env";
import { artifact, pqSign, publicClient } from "@wicketgate/core/evm";
import { InboxFollower, preconfMessage, rollupKeyOf } from "@wicketgate/core/preconf";
import { discoverRollups, ourSubmitterRollups, readiness, type Readiness } from "@wicketgate/core/preconf-policy";
import { onInboxActivity } from "@wicketgate/core/inbox-ws";
import { writeFileSync, renameSync } from "node:fs";

const arg = (k: string, d?: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const ROLE = arg("as")!;
const PORT = Number(arg("port", "8791"));
const ROLLUPS = arg("rollup", "all")!;
const STATUS_FILE = arg("status-file");
/** 127.0.0.1 by default; 0.0.0.0 for a pre-confirmer that others reach (put it behind https). */
const HOST = arg("host", "127.0.0.1")!;
/** Rollups with a longer inbox are not followed: a replay lives in memory, and this server is shared. */
const MAX_INBOX = Number(arg("max-inbox", "5000"));
/** What the signers may have outstanding, unbatched, on one rollup we do not batch ourselves. */
const PER_ROLLUP_CAP_UQOR = 4_000_000n;
/** Accounts whose submitter bonds mean "we batch this rollup": the team's operators. */
const OUR_SUBMITTERS = (process.env.WICKETGATE_OUR_SUBMITTERS ?? "qor16087dpc985wvk6hlsl2x8p0kyumz394q0lvm6k").split(",");
const DEP = JSON.parse(readFileSync(new URL("../../../deployments/preconf.json", import.meta.url), "utf8"));
const POOL = getAddress(DEP.pool) as Address;
const PP = artifact("PreconfPool").abi;
const MIN_DEADLINE = 3600, MAX_DEADLINE = 6 * 3600;
const log = (m: string) => console.log(`${new Date().toISOString()} [${ROLE}] ${m}`);

async function main() {
  if (!ROLE) throw new Error("usage: preconf-signer.ts --as PRECONF_1 --port 8791");
  const me = await account(ROLE);
  const followers = new Map<string, InboxFollower>();
  const follower = (id: string) => { let f = followers.get(id); if (!f) { f = new InboxFollower(id); followers.set(id, f); } return f; };
  const maxPayoutWei = (await publicClient.readContract({ address: POOL, abi: PP, functionName: "maxPayoutWei" })) as bigint;

  // which rollups exist, which we batch, and which are live enough to vouch for: refreshed every 2 min
  let known = new Map<string, number>(); // rollupId -> challenge window
  let ours = new Set<string>();
  const ready = new Map<string, Readiness>();
  const refresh = async () => {
    const all = (await discoverRollups()).filter((r) => ROLLUPS === "all" || ROLLUPS.split(",").includes(r.rollupId));
    const fresh = all.filter((r) => !known.has(r.rollupId)).map((r) => r.rollupId);
    known = new Map(all.map((r) => [r.rollupId, r.challengeWindowSec]));
    if (fresh.length) { ours = await ourSubmitterRollups([...known.keys()], OUR_SUBMITTERS); log(`following ${known.size} rollups (new: ${fresh.join(", ")}); we batch ${[...ours].join(", ") || "none"}`); }
    for (const [id, w] of known) {
      let r = await readiness(id, w, ours.has(id));
      if (r.ready) {
        const head = await fetch(`${NET.rest}/qorechain/rdk/v1/inbox/${encodeURIComponent(id)}`).then((x) => x.json()).then((j: any) => Number(j?.inbox?.head_sequence ?? j?.head_sequence ?? 0), () => 0);
        if (head > MAX_INBOX) r = { ...r, ready: false, reason: `inbox of ${head} entries is above this pre-confirmer's ${MAX_INBOX}-entry memory limit` };
      }
      ready.set(id, r);
    }
    if (STATUS_FILE) {
      const tmp = `${STATUS_FILE}.tmp`;
      writeFileSync(tmp, JSON.stringify({ updatedAt: new Date().toISOString(), pool: POOL, capPerRollupQor: Number(PER_ROLLUP_CAP_UQOR) / 1e6, rollups: Object.fromEntries([...ready].map(([id, r]) => [id, r])) }, null, 1));
      renameSync(tmp, STATUS_FILE);
    }
  };
  await refresh();
  // every 5 min: the readiness checks read several REST endpoints per rollup, and the public endpoint
  // limits each server's requests (every 2 min made the signers this server's busiest REST clients)
  setInterval(() => refresh().catch((e) => log(`refresh: ${e?.message ?? e}`)), 300_000);
  // replay the rollups we vouch for in the background, ours first (small and most used), while the
  // server already answers: a rollup still replaying answers 404 ("not in the inbox yet") meanwhile
  void (async () => {
    const order = [...ready.values()].filter((r) => r.ready).sort((a, b) => Number(b.ours) - Number(a.ours));
    for (const r of order) {
      const t0 = Date.now();
      await follower(r.rollupId).catchUp().then((h) => log(`${r.rollupId}: replayed inbox to ${h} in ${Math.round((Date.now() - t0) / 1000)} s (${r.reason})`), (e) => log(`${r.rollupId}: replay failed: ${e?.message ?? e}`));
    }
  })();
  // replay new entries when the chain's websocket says something was posted or deposited, instead of
  // asking every rollup's inbox head every 15 s; a vouch request catches up on its own anyway, and a
  // safety pass every 5 min covers anything the websocket missed
  onInboxActivity((ids, entries) => {
    for (const id of ids) {
      const f = followers.get(id);
      // apply the websocket's entries if they check out against the chain's accumulator; else read the chain
      if (!f) continue;
      const mine = entries.some((x) => x.rollupId === id);
      if (mine && f.ingest(entries)) continue;
      // not applied yet: most often a run of deposits, which carry no accumulator and are checked by
      // the next post's. Wait for that; read the chain only if nothing has filled the gap in 15 s.
      const target = Math.max(0, ...entries.filter((x) => x.rollupId === id).map((x) => x.seq));
      setTimeout(() => { if (f.seq < target) f.catchUp().catch((e) => log(`${id}: ${e?.message ?? e}`)); }, 15_000);
    }
  }, log);
  setInterval(() => { for (const f of followers.values()) f.catchUp().catch((e) => log(`${f.rollupId}: ${e?.message ?? e}`)); }, 300_000);
  /** Signed but possibly not yet settled, per rollup: inbox index -> amount and deadline. */
  const outstanding = new Map<string, Map<number, { uqor: bigint; deadline: bigint }>>();
  const exitCache = new Map<string, Address>();
  /** Vouches given recently (beneficiary:salt -> half the payout), until the pool's own lock shows them. */
  const recentVouches = new Map<string, { half: bigint; at: number }>();

  async function sign(body: any) {
    const { rollupId, beneficiary, salt } = body ?? {};
    if (typeof rollupId !== "string" || !known.has(rollupId)) return { code: 400, out: { error: `${rollupId} is not an active qledger-v1 rollup this pre-confirmer follows` } };
    const rd = ready.get(rollupId);
    if (!rd?.ready) return { code: 409, out: { error: `not vouching for ${rollupId}: ${rd?.reason ?? "not checked yet"}` } };
    const f = follower(rollupId);
    if (!isAddress(beneficiary) || !/^0x[0-9a-fA-F]{64}$/.test(String(salt))) return { code: 400, out: { error: "beneficiary or salt malformed" } };
    if (!/^[1-9][0-9]{0,30}$/.test(String(body.amountUqor)) || !/^[0-9]{1,12}$/.test(String(body.deadline))) return { code: 400, out: { error: "amountUqor or deadline malformed" } };
    const amountUqor = BigInt(body.amountUqor), deadline = BigInt(body.deadline);
    const now = BigInt(Math.floor(Date.now() / 1000));
    if (deadline < now + BigInt(MIN_DEADLINE) + 60n || deadline > now + BigInt(MAX_DEADLINE) - 60n) return { code: 400, out: { error: "deadline outside the pool's limits" } };
    if (amountUqor * 10n ** 12n > maxPayoutWei) return { code: 400, out: { error: "above the pool's cap" } };
    const k = `${beneficiary}:${salt}`.toLowerCase();
    let exitAddr = exitCache.get(k);
    if (!exitAddr) {
      exitAddr = (await publicClient.readContract({ address: POOL, abi: PP, functionName: "exitAddressFor", args: [beneficiary, salt] })) as Address;
      exitCache.set(k, exitAddr);
    }
    let w = f.find(exitAddr, amountUqor);
    // the websocket usually delivers the entry within a second or two: give it a moment before
    // reading the chain, whose rate limit would also hold up the websocket's entries
    for (let i = 0; !w && i < 8; i++) { await new Promise((r) => setTimeout(r, 500)); w = f.find(exitAddr, amountUqor); }
    if (!w) {
      // catch up, but never keep the caller waiting on a rate-limited chain read: say "ask again"
      const caught = await Promise.race([f.catchUp().then(() => true, () => false), new Promise<boolean>((r) => setTimeout(() => r(false), 6_000))]);
      w = f.find(exitAddr, amountUqor);
      if (!w && !caught) return { code: 503, out: { error: "still reading the rollup's inbox; ask again in a few seconds" } };
    }
    if (!w) return { code: 404, out: { error: "no inbox entry withdraws that amount to that exit address yet", inboxHead: f.seq } };
    if (!rd.ours) {
      const book = outstanding.get(rollupId) ?? new Map();
      outstanding.set(rollupId, book);
      for (const [i, o] of book) if (o.deadline < now) book.delete(i);
      const open = [...book].filter(([i]) => i !== w!.inboxIndex).reduce((a, [, o]) => a + o.uqor, 0n);
      if (open + amountUqor > PER_ROLLUP_CAP_UQOR) return { code: 409, out: { error: `${rollupId} already has ${Number(open) / 1e6} QOR vouched for and not yet settled; the cap for a rollup we do not batch is ${Number(PER_ROLLUP_CAP_UQOR) / 1e6} QOR` } };
      book.set(w!.inboxIndex, { uqor: amountUqor, deadline });
    }
    // Only vouch with bond to back it: each payout locks half its amount from each of its two signers.
    // Count what this signer vouched for in the last 5 minutes that the pool may not have locked yet,
    // so a burst of exits cannot be signed beyond the bond (the pool would refuse those payouts).
    const half = (amountUqor * 10n ** 12n) / 2n;
    const free = (await publicClient.readContract({ address: POOL, abi: PP, functionName: "freeBond", args: [me.evm] })) as bigint;
    for (const [key, r] of recentVouches) if (r.at < Date.now() - 5 * 60_000) recentVouches.delete(key);
    const pending = [...recentVouches.entries()].filter(([key]) => key !== k).reduce((a, [, r]) => a + r.half, 0n);
    if (free < pending + half) return { code: 409, out: { error: "this pre-confirmer's free bond is used up until earlier exits settle; ask the others" } };
    recentVouches.set(k, { half, at: Date.now() });
    const terms = { rollupKey: rollupKeyOf(rollupId), inboxIndex: BigInt(w.inboxIndex), beneficiary: getAddress(beneficiary), amountUqor, salt: salt as Hex, deadline };
    const signature = pqSign(me, preconfMessage(POOL, terms));
    log(`${rollupId}: vouched for inbox ${w.inboxIndex} (${Number(amountUqor) / 1e6} QOR to ${exitAddr}, posted at height ${w.height})`);
    return { code: 200, out: { signer: me.evm, inboxIndex: w.inboxIndex, height: w.height, signature } };
  }

  createServer(async (req, res) => {
    const send = (code: number, out: unknown) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(out)); };
    try {
      if (req.method === "GET" && req.url === "/health") return send(200, { signer: me.evm, pool: POOL, rollups: Object.fromEntries([...followers].map(([r, f]) => [r, f.seq])), vouchesFor: [...ready.values()].filter((r) => r.ready).map((r) => r.rollupId), catchingUpForS: Object.fromEntries([...followers].filter(([, f]) => f.catchingSince).map(([r, f]) => [r, Math.round((Date.now() - f.catchingSince!) / 1000)])) });
      if (req.method === "POST" && req.url === "/sign") {
        let raw = "";
        for await (const c of req) { raw += c; if (raw.length > 4096) return send(413, { error: "too large" }); }
        let body: unknown;
        try { body = JSON.parse(raw || "{}"); } catch { return send(400, { error: "the body is not JSON" }); }
        const r = await sign(body);
        return send(r.code, r.out);
      }
      send(404, { error: "not found" });
    } catch (e: any) {
      send(500, { error: String(e?.message ?? e).slice(0, 200) });
    }
  }).listen(PORT, HOST, () => log(`listening on ${HOST}:${PORT} for ${POOL}`));
}
main().catch((e) => { console.error(e?.message ?? e); process.exit(1); });
