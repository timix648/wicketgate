// A Wicketgate pre-confirmer. It replays a rollup's inbox on its own, and when asked to vouch for a
// withdrawal to a PreconfPool exit address, signs the terms with its ML-DSA-87 key only if the
// inbox entry that makes exactly that withdrawal is already on the chain. Its bond in the pool pays
// for a wrong signature, so it trusts no one: not the caller, not the operator, not the batches.
// Two run on this server under separate keys, each with its own replay.
//   POST /sign { rollupId, beneficiary, salt, amountUqor, deadline } -> { signer, inboxIndex, signature }
//   GET  /health -> { signer, rollups: { id: inboxHead } }
// Usage: npx tsx src/preconf-signer.ts --as PRECONF_1 --port 8791 [--rollup wicketgate-pay,...]
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { getAddress, isAddress, type Address, type Hex } from "viem";
import { account } from "@wicketgate/core/env";
import { artifact, pqSign, publicClient } from "@wicketgate/core/evm";
import { InboxFollower, preconfMessage, rollupKeyOf } from "@wicketgate/core/preconf";

const arg = (k: string, d?: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const ROLE = arg("as")!;
const PORT = Number(arg("port", "8791"));
const ROLLUPS = arg("rollup", "wicketgate-pay")!.split(",");
const DEP = JSON.parse(readFileSync(new URL("../../../deployments/preconf.json", import.meta.url), "utf8"));
const POOL = getAddress(DEP.pool) as Address;
const PP = artifact("PreconfPool").abi;
const MIN_DEADLINE = 3600, MAX_DEADLINE = 6 * 3600;
const log = (m: string) => console.log(`${new Date().toISOString()} [${ROLE}] ${m}`);

async function main() {
  if (!ROLE) throw new Error("usage: preconf-signer.ts --as PRECONF_1 --port 8791");
  const me = await account(ROLE);
  const followers = new Map(ROLLUPS.map((r) => [r, new InboxFollower(r)]));
  const maxPayoutWei = (await publicClient.readContract({ address: POOL, abi: PP, functionName: "maxPayoutWei" })) as bigint;
  for (const f of followers.values()) log(`${f.rollupId}: replayed inbox to ${await f.catchUp()} (${f.withdrawals.length} withdrawals)`);
  // keep the replay warm, so a request needs at most the newest entries
  setInterval(() => { for (const f of followers.values()) f.catchUp().catch((e) => log(`${f.rollupId}: ${e?.message ?? e}`)); }, 5000);
  const exitCache = new Map<string, Address>();

  async function sign(body: any) {
    const { rollupId, beneficiary, salt } = body ?? {};
    const f = followers.get(rollupId);
    if (!f) return { code: 400, out: { error: `this pre-confirmer does not follow ${rollupId}` } };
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
    if (!w) { await f.catchUp(); w = f.find(exitAddr, amountUqor); }
    if (!w) return { code: 404, out: { error: "no inbox entry withdraws that amount to that exit address yet", inboxHead: f.seq } };
    const terms = { rollupKey: rollupKeyOf(rollupId), inboxIndex: BigInt(w.inboxIndex), beneficiary: getAddress(beneficiary), amountUqor, salt: salt as Hex, deadline };
    const signature = pqSign(me, preconfMessage(POOL, terms));
    log(`${rollupId}: vouched for inbox ${w.inboxIndex} (${Number(amountUqor) / 1e6} QOR to ${exitAddr}, posted at height ${w.height})`);
    return { code: 200, out: { signer: me.evm, inboxIndex: w.inboxIndex, height: w.height, signature } };
  }

  createServer(async (req, res) => {
    const send = (code: number, out: unknown) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(out)); };
    try {
      if (req.method === "GET" && req.url === "/health") return send(200, { signer: me.evm, pool: POOL, rollups: Object.fromEntries([...followers].map(([r, f]) => [r, f.seq])) });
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
  }).listen(PORT, "127.0.0.1", () => log(`listening on 127.0.0.1:${PORT} for ${POOL}`));
}
main().catch((e) => { console.error(e?.message ?? e); process.exit(1); });
