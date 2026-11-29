// /api/chain/...: a narrow relay to the chain's REST API, which sends no CORS headers. It serves the
// wallet's deposit key (lib/wallet/deposit.ts): account, balance and PQC-key reads, the two lookups
// the SDK makes to pick the hybrid signing format, a transaction's status, and simulate and broadcast
// of transactions the browser has already signed. Nothing else passes, and it is rate-limited.
import { NET } from "../../../../lib/config";
import { getStore } from "../../../../lib/server/store";
import { NextResponse } from "next/server";
import { fail, guarded } from "../../../../lib/server/http";

export const dynamic = "force-dynamic";

const ADDR = "qor1[02-9ac-hj-np-z]{38,58}";
const GETS = [
  new RegExp(`^cosmos/auth/v1beta1/accounts/${ADDR}$`),
  new RegExp(`^cosmos/bank/v1beta1/balances/${ADDR}$`),
  new RegExp(`^qorechain/pqc/v1/account/${ADDR}$`),
  /^cosmos\/tx\/v1beta1\/txs\/[0-9A-Fa-f]{64}$/,
  /^qorechain\/pqc\/v1\/protocol_features$/,
  /^cosmos\/upgrade\/v1beta1\/applied_plan\/v[0-9.]{1,12}$/,
];
const POSTS = new Set(["cosmos/tx/v1beta1/simulate", "cosmos/tx/v1beta1/txs"]);

async function relay(req: Request, path: string[], method: "GET" | "POST") {
  const p = path.join("/");
  if (method === "GET" ? !GETS.some((r) => r.test(p)) : !POSTS.has(p)) return fail(404, "This path is not relayed");
  const ip = (req.headers.get("x-forwarded-for") ?? "local").split(",")[0].trim();
  // without the store (local development) there is no limit to keep; the chain's own still applies
  let hits = 0;
  try {
    hits = await getStore().hit(`chain-ip:${ip}`, 60);
  } catch {}
  if (hits > 90) return fail(429, "Too many chain requests from this visitor; wait a minute");
  let body: string | undefined;
  if (method === "POST") {
    body = await req.text();
    if (body.length > 96 * 1024) return fail(413, "Transaction too large");
  }
  let res: Response | undefined;
  for (let i = 0; i < 3; i++) {
    res = await fetch(`${NET.rest}/${p}`, { method, cache: "no-store", ...(body ? { body, headers: { "content-type": "application/json" } } : {}) }).catch(() => undefined);
    if (res && res.status !== 429 && res.status < 500) break;
    await new Promise((r) => setTimeout(r, 700 * (i + 1)));
  }
  if (!res) return fail(502, "The chain did not answer");
  return new NextResponse(await res.text(), { status: res.status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
}

export async function GET(req: Request, { params }: { params: Promise<{ path: string[] }> }) {
  return guarded(async () => relay(req, (await params).path, "GET"));
}

export async function POST(req: Request, { params }: { params: Promise<{ path: string[] }> }) {
  return guarded(async () => relay(req, (await params).path, "POST"));
}
