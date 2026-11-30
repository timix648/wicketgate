// Account state from the inbox: every account's balance and nonce on the wallet's rollups, replayed
// entry by entry from each rollup's inbox on QoreChain, and written to the app's Redis the moment it
// changes. A based rollup's inbox fixes what each entry does as soon as its block is final, so a
// deposit or payment is known within seconds; the next batch must commit to exactly this state, or
// be challenged. The wallet reads it through /api/account instead of waiting for a batch, the
// watchers' re-execution and the published feed (which together took up to 15 minutes).
//
// It wakes on the chain's websocket (a post or deposit on a followed rollup), so it reads the chain's
// REST API only when something happened, plus one safety read a minute per rollup.
//
// Usage: npx tsx src/account-state.ts [rollup,rollup,...]   (needs UPSTASH_REDIS_REST_URL / _TOKEN)
import { InboxFollower } from "@wicketgate/core/preconf";
import { onInboxActivity } from "@wicketgate/core/inbox-ws";

const ROLLUPS = (process.argv[2] ?? process.env.WICKETGATE_ACCOUNT_ROLLUPS ?? "wicketgate-pay,vigil-pay-1,vigil-1,rdk-v328-e2e-mwd5v89d,skyproof-1,ledgerpump,sdiqt-1").split(",").filter(Boolean);
const MAX_INBOX = 5_000; // bigger inboxes cost too much memory to replay here; the wallet falls back to the feed
const URL_ = process.env.UPSTASH_REDIS_REST_URL ?? process.env.KV_REST_API_URL;
const TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN ?? process.env.KV_REST_API_TOKEN;
if (!URL_ || !TOKEN) throw new Error("UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN are required");
const TTL = 60 * 60 * 24 * 30;
const log = (m: string) => console.log(`${new Date().toISOString()} [account-state] ${m}`);
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

let commands = 0;
async function pipeline(cmds: (string | number)[][]) {
  if (!cmds.length) return;
  commands += cmds.length;
  const r = await fetch(`${URL_}/pipeline`, { method: "POST", headers: { authorization: `Bearer ${TOKEN}` }, body: JSON.stringify(cmds), signal: AbortSignal.timeout(15_000) });
  if (!r.ok) throw new Error(`Redis answered ${r.status}`);
}

interface Followed { f: InboxFollower; last: Map<string, string>; busy?: Promise<void>; again: boolean; height: number }
const followed = new Map<string, Followed>();

/** Replay what is new and write the accounts that changed, plus the rollup's head. */
async function refresh(rollupId: string, fromWs = false) {
  const s = followed.get(rollupId)!;
  if (s.busy) { s.again = true; return s.busy; }
  s.busy = (async () => {
    do {
      s.again = false;
      const before = s.f.seq;
      // entries already applied from the websocket need no chain read
      let head: number;
      if (fromWs) head = s.f.seq;
      else {
        try { head = await s.f.catchUp(); }
        catch (e: any) {
          // the chain's entries do not follow on from ours (a deposit applied from the websocket was
          // wrong): replay this rollup from its first entry
          if (!/accumulator|does not match|read \d+ entries/.test(String(e?.message ?? e))) throw e;
          log(`${rollupId}: replaying from the start (${String(e?.message ?? e).slice(0, 80)})`);
          s.f = new InboxFollower(rollupId); s.last.clear();
          head = await s.f.catchUp();
        }
      }
      fromWs = false;
      // the height of the newest replayed entry: a deposit at or below it is counted
      if (s.f.lastHeight) s.height = s.f.lastHeight;
      const cmds: (string | number)[][] = [];
      const at = Date.now();
      for (const a of s.f.accounts()) {
        const id = hex(a.id), v = `${a.balance}:${a.nonce}`;
        if (s.last.get(id) === v) continue;
        s.last.set(id, v);
        cmds.push(["SET", `wg:acct:${rollupId}:${id}`, JSON.stringify({ balance: a.balance.toString(), nonce: a.nonce.toString(), seq: head, at }), "EX", TTL]);
      }
      if (cmds.length || head !== before) cmds.push(["SET", `wg:acct-head:${rollupId}`, JSON.stringify({ seq: head, height: s.height, at }), "EX", TTL]);
      await pipeline(cmds);
      if (cmds.length > 1) log(`${rollupId}: inbox ${before} -> ${head}, ${cmds.length - 1} account${cmds.length === 2 ? "" : "s"} updated`);
    } while (s.again);
  })().finally(() => { s.busy = undefined; });
  return s.busy;
}

async function start() {
  for (const id of ROLLUPS) {
    const f = new InboxFollower(id);
    try {
      const head = await f.head();
      if (head > MAX_INBOX) { log(`${id}: inbox has ${head} entries (over ${MAX_INBOX}); not followed here, the wallet uses the feed`); continue; }
      followed.set(id, { f, last: new Map(), again: false, height: 0 });
      await refresh(id);
      log(`${id}: replayed ${f.seq} inbox entries`);
    } catch (e: any) {
      log(`${id}: could not start (${e?.message ?? e}); retrying in a minute`);
      setTimeout(() => ROLLUPS.includes(id) && !followed.has(id) && start1(id), 60_000);
    }
  }
}
async function start1(id: string) {
  const f = new InboxFollower(id);
  try { followed.set(id, { f, last: new Map(), again: false, height: 0 }); await refresh(id); log(`${id}: replayed ${f.seq} inbox entries`); }
  catch (e: any) { followed.delete(id); log(`${id}: could not start (${e?.message ?? e})`); }
}

onInboxActivity((ids, entries) => {
  for (const id of ids) {
    const s = followed.get(id);
    if (!s) continue;
    // apply the websocket's entries if they check out against the chain's accumulator; else read the chain
    const ok = !s.busy && s.f.ingest(entries, { depositsWithoutAcc: true });
    refresh(id, ok).catch((e) => log(`${id}: ${e?.message ?? e}`));
  }
}, log);
await start();
// a safety read in case the websocket missed something
setInterval(() => { for (const id of followed.keys()) refresh(id).catch((e) => log(`${id}: ${e?.message ?? e}`)); }, 60_000);
setInterval(() => { log(`${commands} Redis commands in the last 10 minutes`); commands = 0; }, 600_000);
