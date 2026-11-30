// Who to ask for a pre-confirmation: the team's own pre-confirmers (WICKETGATE_PRECONF_SIGNERS) and
// every signer with a bond in PreconfPool that published an endpoint on SignerBoard. Anyone can join
// (scripts/preconf-join.ts); the pool checks each signer's ML-DSA-87 signature and bond on payout, so
// asking a stranger risks nothing but a refusal.
import { readFileSync } from "node:fs";
import type { Address } from "viem";
import { DEPLOYMENTS_FILE } from "./env.js";
import { artifact, publicClient } from "./evm.js";

export interface SignerAnswer { url: string; code: number; body: any }

let cache: { at: number; urls: string[] } | undefined;

export async function signerUrls(): Promise<string[]> {
  if (cache && Date.now() - cache.at < 5 * 60_000) return cache.urls;
  const ours = (process.env.WICKETGATE_PRECONF_SIGNERS ?? "http://127.0.0.1:8791,http://127.0.0.1:8792,http://127.0.0.1:8793").split(",").filter(Boolean);
  const urls = new Set(ours);
  try {
    const dep = JSON.parse(readFileSync(new URL("preconf.json", DEPLOYMENTS_FILE), "utf8"));
    if (dep.signerBoard) {
      const [, endpoint, bond] = (await publicClient.readContract({ address: dep.signerBoard as Address, abi: artifact("SignerBoard").abi, functionName: "list" })) as [Address[], string[], bigint[]];
      endpoint.forEach((e, i) => { if (e && bond[i] > 0n) urls.add(e.replace(/\/$/, "")); });
    }
  } catch {
    // no board here, or the chain is slow: the team's own signers alone
  }
  cache = { at: Date.now(), urls: [...urls] };
  return cache.urls;
}

/**
 * Ask every known pre-confirmer at once and keep the first `need` that vouch, each a different signer.
 * Returns the answers too, so a caller can tell "not in the inbox yet" (404, ask again) from a refusal.
 */
/** Signers that failed to answer recently, skipped for a few minutes so one dead listing slows nobody. */
const downUntil = new Map<string, number>();

export async function collectSignatures(body: string, need = 2): Promise<{ sigs: any[]; answers: SignerAnswer[] }> {
  const all = await signerUrls();
  // skip a listed signer that failed recently, but never skip everyone: asking costs little
  const up = all.filter((u) => (downUntil.get(u) ?? 0) < Date.now());
  const urls = up.length >= need ? up : all;
  const answers: SignerAnswer[] = [];
  const seen = new Set<string>(), sigs: any[] = [];
  await new Promise<void>((resolve) => {
    let left = urls.length;
    if (!left) return resolve();
    for (const url of urls) {
      fetch(`${url}/sign`, { method: "POST", headers: { "content-type": "application/json" }, body, signal: AbortSignal.timeout(20_000) })
        .then(async (r) => ({ url, code: r.status, body: await r.json().catch(() => ({})) }), (e) => {
          // a team signer on this machine that is slow (catching up) is not down; a remote one is skipped for a minute
          if (!/^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(url)) downUntil.set(url, Date.now() + 60_000);
          return { url, code: 0, body: { error: String(e?.message ?? e) } };
        })
        .then((a) => {
          answers.push(a);
          const who = String(a.body?.signer ?? "").toLowerCase();
          if (a.code === 200 && who && !seen.has(who) && sigs.length < need) { seen.add(who); sigs.push(a.body); }
          // done as soon as enough have vouched, or when everyone has answered
          if (sigs.length >= need || --left === 0) resolve();
        });
    }
  });
  return { sigs, answers };
}
