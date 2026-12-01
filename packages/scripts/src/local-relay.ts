// Local relay: the app's operator API (/api/operator/*), served on this machine straight from the
// same Upstash Redis the app writes to, so the team's services never call the app over the internet.
// The app's host challenges a server that polls it, and when it does every service stalls at once;
// with this relay the services' traffic never reaches it. Visitors still use the app; the app writes
// their requests to Redis, and this relay hands them to the services.
//
// It also spends far fewer Redis commands than the app's routes: one KEYS call (shared by every
// service for a few seconds) says which queues hold anything, and only those are read.
//
// Usage: npx tsx src/local-relay.ts [--port 8790]
//   needs UPSTASH_REDIS_REST_URL, UPSTASH_REDIS_REST_TOKEN and WICKETGATE_RELAY_TOKEN (the bearer the
//   services already send). Then point the services at WICKETGATE_RELAY_URL=http://127.0.0.1:8790/api/operator
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

const PORT = Number(process.argv[process.argv.indexOf("--port") + 1]) || 8790;
const URL_ = process.env.UPSTASH_REDIS_REST_URL ?? process.env.KV_REST_API_URL;
const TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN ?? process.env.KV_REST_API_TOKEN;
const BEARER = process.env.WICKETGATE_RELAY_TOKEN;
if (!URL_ || !TOKEN || !BEARER) throw new Error("UPSTASH_REDIS_REST_URL, UPSTASH_REDIS_REST_TOKEN and WICKETGATE_RELAY_TOKEN are required");

const ROLLUP_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const TTL = 60 * 60 * 24 * 30;
type Kind = "relay" | "exit" | "alert" | "demo" | "drip" | "lp" | "lane" | "collect";
type Item = { id: string; rollupId: string; status: string; createdAt: number; updatedAt: number; [k: string]: unknown };
const itemKey = (k: Kind, id: string) => `wg:${k}:item:${id}`;
const pendingKey = (k: Kind, rollupId: string) => `wg:${k}:pending:${rollupId}`;
const log = (m: string) => console.log(`${new Date().toISOString()} [local-relay] ${m}`);

let commands = 0;
/** Several Redis commands in one HTTPS request. */
async function pipeline(cmds: (string | number)[][]): Promise<any[]> {
  if (!cmds.length) return [];
  commands += cmds.length;
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(`${URL_}/pipeline`, { method: "POST", headers: { authorization: `Bearer ${TOKEN}` }, body: JSON.stringify(cmds), signal: AbortSignal.timeout(15_000) });
      if (!r.ok) throw new Error(`Redis answered ${r.status}`);
      const out = (await r.json()) as { result?: unknown; error?: string }[];
      const bad = out.find((x) => x.error);
      if (bad) throw new Error(`Redis: ${bad.error}`);
      return out.map((x) => x.result);
    } catch (e) {
      if (i >= 2) throw e;
      await new Promise((res) => setTimeout(res, 800 * (i + 1)));
    }
  }
}
const parse = (v: unknown): Item | null => {
  if (v == null) return null;
  if (typeof v !== "string") return v as Item;
  try { return JSON.parse(v); } catch { return null; }
};

// which pending lists exist (Redis drops a sorted set when its last member goes), shared for a few seconds
let busy: { at: number; keys: Set<string> } | undefined;
let busyLoad: Promise<Set<string>> | undefined;
async function nonEmpty(): Promise<Set<string>> {
  if (busy && Date.now() - busy.at < 4_000) return busy.keys;
  busyLoad ??= pipeline([["KEYS", "wg:*:pending:*"]])
    .then(([keys]) => { busy = { at: Date.now(), keys: new Set(keys as string[]) }; return busy.keys; })
    .finally(() => { busyLoad = undefined; });
  return busyLoad;
}
const invalidate = () => { busy = undefined; };

async function pending(kind: Kind, rollupId: string, limit: number): Promise<Item[]> {
  if (!(await nonEmpty()).has(pendingKey(kind, rollupId))) return [];
  const [ids] = await pipeline([["ZRANGE", pendingKey(kind, rollupId), 0, limit - 1]]);
  if (!(ids as string[]).length) return [];
  const [vals] = await pipeline([["MGET", ...(ids as string[]).map((id) => itemKey(kind, id))]]);
  return (vals as unknown[]).map(parse).filter((i): i is Item => !!i && i.status === "queued");
}
const get = async (kind: Kind, id: string) => parse((await pipeline([["GET", itemKey(kind, id)]]))[0]);
async function put(item: Item, kind: Kind, unqueue = false) {
  const cmds: (string | number)[][] = [["SET", itemKey(kind, item.id), JSON.stringify(item), "EX", TTL]];
  if (item.status === "queued") cmds.push(["ZADD", pendingKey(kind, item.rollupId), item.createdAt, item.id]);
  if (unqueue) cmds.push(["ZREM", pendingKey(kind, item.rollupId), item.id]);
  await pipeline(cmds);
  invalidate();
}

// alerts are standing subscriptions, not work: read them at most once a minute per rollup
const alertCache = new Map<string, { at: number; v: unknown }>();

type Res = { status: number; body: unknown };
const ok = (body: unknown): Res => ({ status: 200, body });
const no = (status: number, error: string): Res => ({ status, body: { error } });
const str = (v: unknown) => typeof v === "string";

async function route(method: string, path: string, q: URLSearchParams, body: any): Promise<Res> {
  if (method === "GET") {
    switch (path) {
      case "/queues": {
        const ids = (q.get("rollupIds") ?? "").split(",").filter(Boolean);
        if (!ids.length || ids.length > 64 || !ids.every((id) => ROLLUP_ID.test(id))) return no(400, "rollupIds: 1 to 64 rollup ids, comma separated");
        const relay: Record<string, unknown[]> = {}, exits: Record<string, unknown[]> = {};
        for (const id of ids) {
          const r = await pending("relay", id, 100), e = await pending("exit", id, 100);
          if (r.length) relay[id] = r.map(({ id: i, rollupId, tx }) => ({ id: i, rollupId, tx }));
          if (e.length) exits[id] = e.map(({ id: i, rollupId, sealed }) => ({ id: i, rollupId, sealed }));
        }
        const lp = q.get("lp") ? (await pending("lp", "lp", 50)).map(({ id, action, user, pool, tag, createdAt }) => ({ id, action, user, pool, tag, createdAt })) : [];
        return ok({ relay, exits, lp });
      }
      case "/pending": case "/exits/pending": {
        const rollupId = q.get("rollupId") ?? "";
        if (!ROLLUP_ID.test(rollupId)) return no(400, "rollupId is required");
        return path === "/pending"
          ? ok((await pending("relay", rollupId, 100)).map(({ id, rollupId, tx }) => ({ id, rollupId, tx })))
          : ok((await pending("exit", rollupId, 100)).map(({ id, rollupId, sealed }) => ({ id, rollupId, sealed })));
      }
      case "/demo/pending": return ok((await pending("demo", "wicketgate-pay", 10)).map((x) => ({ id: x.id, createdAt: x.createdAt })));
      case "/drip/pending": return ok((await pending("drip", "wicketgate-pay", 10)).map((x) => ({ id: x.id, accountId: x.accountId })));
      case "/lane-request/pending": return ok((await pending("lane", "lane", 10)).map((x) => ({ id: x.id, rollupId: x.target, ...(x.own ? { own: x.own, phase: x.phase ?? "plan", openTx: x.openTx, ...(x.phase === "opened" ? { plan: x.plan } : {}) } : {}) })));
      case "/collect/pending": return ok(await pending("collect", "collect", 100));
      case "/alerts": {
        const rollupId = q.get("rollupId") ?? "";
        if (!ROLLUP_ID.test(rollupId)) return no(400, "rollupId is required");
        const c = alertCache.get(rollupId);
        if (c && Date.now() - c.at < 60_000) return ok(c.v);
        const v = (await pending("alert", rollupId, 500)).map((s) => ({ id: s.id, url: s.url, ...(s.sealTo ? { sealTo: s.sealTo } : {}) }));
        alertCache.set(rollupId, { at: Date.now(), v });
        return ok(v);
      }
    }
    return no(404, "Not an operator route");
  }
  if (method !== "POST") return no(405, "GET or POST");
  if (!body || typeof body !== "object") return no(400, "A JSON body is required");
  const { id, status, txHash, error, exitAddr, steps, step, pool, plan } = body;
  if (!str(id)) return no(400, "id is required");
  const now = Date.now();
  const err = str(error) ? { error: (error as string).slice(0, 300) } : {};
  switch (path) {
    case "/collect/add": {
      // an exit the operator could not pay instantly but whose withdrawal is still the owner's
      const { rollupId, pool, beneficiary, salt, amountUqor, kind } = body;
      if (!ROLLUP_ID.test(String(rollupId)) || ![pool, beneficiary].every((x) => /^0x[0-9a-fA-F]{40}$/.test(String(x))) || !/^0x[0-9a-fA-F]{64}$/.test(String(salt)) || !/^[1-9][0-9]*$/.test(String(amountUqor)) || !["preconf", "pool"].includes(kind)) return no(400, "rollupId, pool, beneficiary, salt, amountUqor and kind (preconf or pool) are required");
      if (await get("collect", id)) return ok({ ok: true, duplicate: true });
      await put({ id, rollupId: "collect", target: rollupId, pool, beneficiary, salt, amountUqor, kind, status: "queued", createdAt: now, updatedAt: now }, "collect");
      const ex = await get("exit", id);
      if (ex) await put({ ...ex, collect: { status: "waiting", note: "collected to you once its batch is final", at: now } } as Item, "exit");
      return ok({ ok: true });
    }
    case "/collect/done": {
      // status: waiting (with a note), collected (with txHash) or failed (with error)
      if (!["waiting", "collected", "failed"].includes(status)) return no(400, "status: waiting, collected or failed");
      const job = await get("collect", id);
      if (!job) return no(404, "No such collection");
      const note = str(body.note) ? (body.note as string).slice(0, 200) : undefined;
      await put({ ...job, status: status === "waiting" ? "queued" : status, updatedAt: now, ...(str(txHash) ? { txHash } : {}), ...err, ...(note ? { note } : {}) }, "collect", status !== "waiting");
      const ex = await get("exit", id);
      if (ex) await put({ ...ex, collect: { status, ...(str(txHash) ? { txHash } : {}), ...(note || str(error) ? { note: note ?? (error as string).slice(0, 200) } : {}), at: now } } as Item, "exit");
      return ok({ ok: true });
    }
    case "/done": case "/exits/done": {
      const kind: Kind = path === "/done" ? "relay" : "exit";
      let outcome: Record<string, unknown>;
      if (kind === "relay") {
        if (!str(txHash) && !str(error)) return no(400, "Send txHash when posted or error when refused");
        outcome = str(txHash) ? { status: "posted", txHash } : { status: "failed", error: String(error).slice(0, 500) };
      } else {
        if (status !== "paid" && status !== "failed") return no(400, "status must be paid or failed");
        if (status === "paid" && !str(txHash)) return no(400, "A paid exit needs its txHash");
        if (status === "failed" && !str(error)) return no(400, "A failed exit needs a plain error");
        outcome = { status, ...(str(txHash) ? { txHash } : {}), ...(str(error) ? { error: (error as string).slice(0, 500) } : {}), ...(str(exitAddr) && /^0x[0-9a-fA-F]{40}$/.test(exitAddr) ? { exitAddr } : {}) };
      }
      const item = await get(kind, id);
      if (!item) return no(404, "No such item");
      if (item.status !== "queued") return no(409, `Item is already ${item.status}`);
      await put({ ...item, ...outcome, updatedAt: now } as Item, kind, true);
      return ok({ ok: true });
    }
    case "/demo/update": {
      if (!["running", "paid", "failed"].includes(status)) return no(400, "id and a status (running, paid, failed) are required");
      const item = await get("demo", id);
      if (!item) return no(404, "No such demo");
      await put({ ...item, status, updatedAt: now, steps: { ...(item.steps as object), ...(steps ?? {}) }, ...err }, "demo", true);
      return ok({ ok: true });
    }
    case "/drip/done": case "/lp/done": case "/lane-request/done": {
      const kind: Kind = path === "/drip/done" ? "drip" : path === "/lp/done" ? "lp" : "lane";
      const allowed = kind === "drip" ? ["done", "failed"] : kind === "lp" ? ["done", "failed", "queued"] : ["working", "done", "failed", "sign"];
      if (!allowed.includes(status)) return no(400, "id and status are required");
      const item = await get(kind, id);
      if (!item) return no(404, "No such request");
      const extra = kind === "lane"
        ? { ...(str(step) ? { step: (step as string).slice(0, 200) } : {}), ...(str(pool) && /^0x[0-9a-fA-F]{40}$/.test(pool) ? { pool } : {}),
            // an own-lane request: the signed plan the opener's wallet completes (co-admin signatures included)
            ...(status === "sign" && plan && typeof plan === "object" && JSON.stringify(plan).length < 400_000 ? { plan } : {}) }
        : str(txHash) ? { txHash } : {};
      const keep = kind === "lp" ? status === "queued" : kind === "lane" ? status === "working" : false;
      await put({ ...item, status, updatedAt: now, ...extra, ...err }, kind, !keep);
      return ok({ ok: true });
    }
  }
  return no(404, "Not an operator route");
}

function send(res: ServerResponse, r: Res) {
  res.writeHead(r.status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(r.body));
}

async function readBody(req: IncomingMessage, limit = 16_384): Promise<any> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) { size += c.length; if (size > limit) throw new Error("too large"); chunks.push(c); }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : undefined;
}

createServer(async (req, res) => {
  try {
    if (req.headers.authorization !== `Bearer ${BEARER}`) return send(res, no(401, "Operator token required"));
    const u = new URL(req.url ?? "/", "http://local");
    const path = u.pathname.replace(/^\/api\/operator/, "").replace(/\/$/, "") || "/";
    // a signed lane plan carries the lane contracts' code (about 100 kB): only that route takes more
    const big = (req.url ?? "").includes("/lane-request/done");
    const body = req.method === "POST" ? await readBody(req, big ? 512_000 : 16_384).catch(() => null) : undefined;
    send(res, await route(req.method ?? "GET", path, u.searchParams, body));
  } catch (e: any) {
    log(`error: ${e?.message ?? e}`);
    send(res, no(503, "The queue store did not answer; try again shortly"));
  }
}).listen(PORT, "127.0.0.1", () => log(`serving the operator API on http://127.0.0.1:${PORT}/api/operator from Redis`));

// one line every 10 minutes, so the Redis allowance can be watched
setInterval(() => { log(`${commands} Redis commands in the last 10 minutes`); commands = 0; }, 600_000);
