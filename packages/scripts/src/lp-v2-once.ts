// Test helper (lane-qorex branch, until the operator change is merged): finishes "Earn fees" requests
// for lanes opened from QoreX (LaneHub v2), which only LiquidityBox v2 serves. The live operator still
// handles every other pool. Same steps as the operator's liquidity(): once the user's QoreX transfer is
// in their slot, call fundFor / withdrawFor (anyone may; funds only ever go to the user), then report.
//   npx tsx src/lp-v2-once.ts [minutes, default 15]
import { readFileSync } from "node:fs";
import type { Address } from "viem";
import { account } from "@wicketgate/core/env";
import { artifact, closeWindow, openWindow, publicClient, walletFor, windowBudget, withAccountLock } from "@wicketgate/core/evm";

const ROOT = new URL("../../../", import.meta.url);
const j = (f: string) => JSON.parse(readFileSync(new URL(`deployments/${f}`, ROOT), "utf8"));
const BOX1 = j("liquiditybox.json").box as Address, BOX2 = j("liquiditybox-v2.json").box as Address;
const RELAY = process.env.WICKETGATE_RELAY_URL!, TOKEN = process.env.WICKETGATE_RELAY_TOKEN!;
const H = { "content-type": "application/json", authorization: `Bearer ${TOKEN}` };
const abi = artifact("LiquidityBox").abi;
const log = (m: string) => console.log(`${new Date().toISOString()} [lp-v2] ${m}`);
const until = Date.now() + Number(process.argv[2] ?? 15) * 60_000;
const me: any = await account("ADMIN_B");

while (Date.now() < until) {
  const q = (await (await fetch(`${RELAY}/queues?rollupIds=&lp=1`, { headers: H })).json()) as { lp?: any[] };
  for (const it of q.lp ?? []) {
    const v1 = (await publicClient.readContract({ address: BOX1, abi, functionName: "isPool", args: [it.pool] })) as boolean;
    if (v1) continue; // the live operator's
    const v2 = (await publicClient.readContract({ address: BOX2, abi, functionName: "isPool", args: [it.pool] })) as boolean;
    if (!v2) continue;
    const fn = it.action === "fund" ? "fundFor" : "withdrawFor";
    const slot = (await publicClient.readContract({ address: BOX2, abi, functionName: it.action === "fund" ? "depositSlot" : "withdrawSlot", args: [it.user, it.pool, it.tag] })) as Address;
    if ((await publicClient.getBalance({ address: slot })) === 0n) { log(`${it.id}: waiting for the transfer to ${slot}`); continue; }
    try {
      await publicClient.simulateContract({ address: BOX2, abi, functionName: fn, args: [it.user, it.pool, it.tag], account: me.evm } as any);
      const hash = await withAccountLock(me, async () => {
        await openWindow(me, { blocks: 300, maxTxs: 1, maxValueUqor: await windowBudget(1, 900_000n), allowedTargets: [BOX2] });
        try {
          const h = await walletFor(me).writeContract({ address: BOX2, abi, functionName: fn, args: [it.user, it.pool, it.tag], gas: 900_000n } as any);
          const rc = await publicClient.waitForTransactionReceipt({ hash: h });
          if (rc.status !== "success") throw new Error(`${fn} reverted ${h}`);
          return h;
        } finally { await closeWindow(me); }
      });
      await fetch(`${RELAY}/lp/done`, { method: "POST", headers: H, body: JSON.stringify({ id: it.id, status: "done", txHash: hash }) });
      log(`${it.id}: ${fn} for ${it.user} on ${it.pool}: ${hash}`);
    } catch (e: any) {
      log(`${it.id}: ${String(e?.shortMessage ?? e?.message ?? e).slice(0, 200)}`);
    }
  }
  await new Promise((r) => setTimeout(r, 8000));
}
