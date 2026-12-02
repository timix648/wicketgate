"use client";

// Earn fees: provide liquidity to Wicketgate's main pool or any lane, from QoreX, with plain transfers
// only (QoreX signs a transfer for a site, not yet an EVM call). The LiquidityBox contract moves each
// transfer into the pool for you and pays your whole position back to you when you ask. Asking needs a
// key derived from your Wicketgate backup, so nobody else can trigger it, and money only goes to you.
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { encodeAbiParameters, keccak256, type Abi, type Address, type Hex } from "viem";
import { bech32ToHex, hexToBech32 } from "@qorechain/rdk";
import { getQorexNative } from "@qorechain/qorex-types";
import { qorechainRegistry } from "@qorechain/sdk";
import boxAbiJson from "@wicketgate/core/abi/LiquidityBox.json";
import poolAbiJson from "@wicketgate/core/abi/ExitPool.json";
import boxDep from "../../../../deployments/liquiditybox.json";
import boxV2Dep from "../../../../deployments/liquiditybox-v2.json";
import { fetchQorexLanePools } from "../lib/lanes";
import laneIndex from "../../../../deployments/lanes/index.json";
import { client } from "../lib/chain";
import { CONTRACTS, NET } from "../lib/config";
import { qorFromWei } from "../lib/format";
import type { Unlocked } from "../lib/wallet/vault";
import { Hash } from "./ui";
import { ensureQorexCovers, isUnclearOutcome, plainChainError } from "../lib/wallet/actions";

const BOX = boxDep.box as Address;
// lanes opened from QoreX (LaneHub v2) are served by the v2 box; the main pool and v1 lanes stay with the v1 box
const BOX_V2 = boxV2Dep.box as Address;
const boxAbi = boxAbiJson as Abi, poolAbi = poolAbiJson as Abi;
/** A lane opened from QoreX names its opener, so two lanes on one rollup can be told apart. */
function laneLabel(rollupId: string, opener?: string) {
  return opener ? `Lane for ${rollupId} (${opener.slice(0, 6)}…${opener.slice(-4)}'s, opened from QoreX)` : `Lane for ${rollupId}`;
}
const POOLS: { pool: Address; label: string }[] = [
  { pool: CONTRACTS.pool, label: "Wicketgate main pool" },
  ...(laneIndex.lanes as { rollupId: string; pool: string; opener?: string }[]).map((l) => ({ pool: l.pool as Address, label: laneLabel(l.rollupId, l.opener) })),
];
const FOREIGN = "Your liquidity in this pool was added from another Wicketgate account (a different backup file), and only that account can add to it or take it out. Restore that backup on this page and try again. Nothing was sent.";
const WITHDRAW_ASK_UQOR = 10_000n; // 0.01 QOR, returned with the position

const enc32 = (v: Hex) => encodeAbiParameters([{ type: "bytes32" }], [v]);
const read = <T,>(address: Address, abi: Abi, functionName: string, args: unknown[] = []) => client.readContract({ address, abi, functionName, args }) as Promise<T>;

/** The per-pool secret for this round, from the backup seed: s, h = keccak(s), C = keccak(h). */
async function keysFor(depositSeed: Uint8Array, pool: Address, round: bigint) {
  const tag = new TextEncoder().encode(`wicketgate-lp-v1:${pool.toLowerCase()}:${round}:`);
  const s = `0x${[...new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array([...tag, ...depositSeed])))].map((b) => b.toString(16).padStart(2, "0")).join("")}` as Hex;
  const h = keccak256(enc32(s));
  return { h, C: keccak256(enc32(h)) };
}

async function qorexSend(from: string, to: Address, uqor: bigint, memo: string) {
  const n = getQorexNative();
  if (!n) throw new Error("QoreX is not installed in this browser");
  const msg = qorechainRegistry().encodeAsAny({ typeUrl: "/cosmos.bank.v1beta1.MsgSend", value: { fromAddress: from, toAddress: hexToBech32(to, "qor"), amount: [{ denom: "uqor", amount: uqor.toString() }] } });
  await ensureQorexCovers(from, uqor, memo.includes("withdraw") ? "a withdraw request" : "adding liquidity");
  const r = await n.signAndBroadcast({ chainId: NET.chainId, messages: [{ typeUrl: msg.typeUrl, value: msg.value }], memo }).catch((e) => { throw plainChainError(e); });
  if (r.code !== 0) throw new Error(`The chain refused the transfer (code ${r.code}, transaction ${r.txHash})`);
  return r.txHash;
}

export function ProvideLiquidity({ keys, native }: { keys: Unlocked; native?: string }) {
  const qorexLanes = useQuery({ queryKey: ["qorex-lanes"], queryFn: fetchQorexLanePools, staleTime: 60_000 });
  const v2 = new Set((qorexLanes.data ?? []).map((l) => l.pool.toLowerCase()));
  const pools = [...POOLS, ...(qorexLanes.data ?? []).filter((l) => !POOLS.some((p) => p.pool.toLowerCase() === l.pool.toLowerCase()))
    .map((l) => ({ pool: l.pool, label: laneLabel(l.rollupId, l.opener) }))];
  const [pool, setPool] = useState<Address>(() => {
    const want = typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("pool") : null;
    return (want && /^0x[0-9a-fA-F]{40}$/.test(want) ? want : POOLS[0].pool) as Address;
  });
  const BOX_OF = v2.has(pool.toLowerCase()) ? BOX_V2 : BOX;
  const [amount, setAmount] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: React.ReactNode }>();
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<string>();
  // you are your QoreX account: its native address, read as an EVM address, is where the money goes
  const user = native ? (`0x${bech32ToHex(native).replace(/^0x/, "")}` as Address) : undefined;

  const pos = useQuery({
    queryKey: ["lp-position", user, pool],
    enabled: !!user,
    refetchInterval: 20_000,
    queryFn: async () => {
      const [shares, round, assets, total, commit] = await Promise.all([
        read<bigint>(BOX_OF, boxAbi, "sharesOf", [user, pool]),
        read<bigint>(BOX_OF, boxAbi, "roundOf", [user, pool]),
        read<bigint>(pool, poolAbi, "totalAssets"),
        read<bigint>(pool, poolAbi, "totalShares"),
        read<Hex>(BOX_OF, boxAbi, "commitOf", [user, pool]),
      ]);
      // a position opened from another Wicketgate account (another backup file) has that account's secret
      const { C } = await keysFor(keys.depositSeed, pool, round);
      const foreign = /^0x0+$/.test(commit) ? false : commit.toLowerCase() !== C.toLowerCase();
      return { shares, round, foreign, valueWei: (shares * (assets + 1n)) / (total + 1_000_000n) };
    },
  });

  useEffect(() => {
    if (!pending) return;
    const t = setInterval(async () => {
      const r = await fetch(`/api/lp/${pending}`);
      if (!r.ok) return;
      const j = await r.json();
      if (j.status === "done") { setPending(undefined); setMsg({ ok: true, text: <>Done on chain: <Hash value={j.txHash} /></> }); pos.refetch(); }
      if (j.status === "failed") { setPending(undefined); setMsg({ ok: false, text: j.error }); }
    }, 4000);
    return () => clearInterval(t);
  }, [pending]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = async (action: "fund" | "withdraw") => {
    setBusy(true);
    setMsg(undefined);
    try {
      if (!native || !user) throw new Error("Connect QoreX first");
      const round = await read<bigint>(BOX_OF, boxAbi, "roundOf", [user, pool]);
      const { h, C } = await keysFor(keys.depositSeed, pool, round);
      // read on chain before any transfer: the box would refuse it, and the QOR would sit in a slot it cannot fund
      const commit = await read<Hex>(BOX_OF, boxAbi, "commitOf", [user, pool]);
      if (!/^0x0+$/.test(commit) && commit.toLowerCase() !== C.toLowerCase()) throw new Error(FOREIGN);
      let uqor: bigint, slot: Address, tag: Hex;
      if (action === "fund") {
        const q = Number(amount);
        if (!(q >= 1)) throw new Error("Add at least 1 QOR");
        uqor = BigInt(Math.round(q * 1e6));
        slot = await read<Address>(BOX_OF, boxAbi, "depositSlot", [user, pool, C]);
        tag = C;
      } else {
        if (!pos.data?.shares) throw new Error("You have nothing in this pool");
        uqor = WITHDRAW_ASK_UQOR;
        slot = await read<Address>(BOX_OF, boxAbi, "withdrawSlot", [user, pool, h]);
        tag = h;
      }
      setMsg({ ok: true, text: action === "fund" ? "QoreX will ask you to approve the transfer into the pool…" : "QoreX will ask you to approve a 0.01 QOR request (it comes back to you with everything else)…" });
      // The operator waits for a transfer to reach the slot (and gives up after 30 minutes if it never
      // does), so a request is registered whenever the transfer may have gone through.
      const register = async () => {
        const r = await fetch("/api/lp", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action, user, pool, tag }) }).catch(() => undefined);
        const j = r ? await r.json().catch(() => ({})) : {};
        if (r?.ok) setPending(j.id);
        return { r, j };
      };
      let tx: string;
      try {
        tx = await qorexSend(native, slot, uqor, action === "fund" ? "Wicketgate: add liquidity" : "Wicketgate: withdraw liquidity");
      } catch (e) {
        if (!isUnclearOutcome(e)) throw e;
        // QoreX lost contact before confirming: the transfer may or may not have been broadcast
        const { r } = await register();
        setMsg(r?.ok
          ? { ok: true, text: "QoreX lost contact with QoreChain before confirming. Your request is registered: if the transfer went through, it completes by itself within a few minutes; if not, nothing was sent and you can try again." }
          : { ok: false, text: "QoreX lost contact with QoreChain, and Wicketgate's server could not register the request either. Check QoreX's activity before trying again: if the transfer is there, don't send it again; tell the team with that transaction and they will finish it." });
        return;
      }
      // the transfer above has gone through: if the server cannot take the request now, say so plainly,
      // and never invite a second press (that would send the QOR again)
      const { r, j } = await register();
      if (!r?.ok) {
        if (!r || r.status >= 500) {
          setMsg({ ok: false, text: <>Your transfer went through (<Hash value={tx} tx />), but Wicketgate&apos;s server could not register it right now, so it is not {action === "fund" ? "in the pool" : "processed"} yet. Don&apos;t send it again: tell the team with this transaction and they will finish it.</> });
          return;
        }
        throw new Error((j as any).error ?? `HTTP ${r.status}`);
      }
      setMsg({ ok: true, text: <>Sent (<Hash value={tx} tx />). It is {action === "fund" ? "in the pool" : "back in your QoreX wallet"} within a minute.</> });
      setAmount("");
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid" style={{ gap: 12 }}>
      <p className="small muted" style={{ margin: 0 }}>
        Earn a share of the fees by putting QOR into a pool that pays people early. Take it all back whenever you like; it only ever goes back to your own QoreX wallet. Each step is one QoreX approval.
      </p>
      <div className="row">
        <label className="small muted" htmlFor="lp-pool">Pool</label>
        <select id="lp-pool" className="input" style={{ flex: "1 1 260px", width: "100%", minWidth: 0, maxWidth: "100%" }} value={pool} onChange={(e) => setPool(e.target.value as Address)}>
          {pools.map((p) => <option key={p.pool} value={p.pool}>{p.label}</option>)}
        </select>
      </div>
      <div className="small">
        Your position: <strong>{pos.data ? `${qorFromWei(pos.data.valueWei, 4)} QOR` : "…"}</strong>
        {pos.data?.foreign && <span className="muted">, added from another Wicketgate account (a different backup file): restore that backup to add to it or take it out</span>}
      </div>
      <div className="row">
        <input className="input" inputMode="decimal" placeholder="QOR to add" aria-label="QOR to add" value={amount} onChange={(e) => setAmount(e.target.value)} style={{ flex: "0 1 200px" }} />
        <button className="btn" disabled={busy || !!pending || !amount || !!pos.data?.foreign} onClick={() => run("fund")}>{busy ? "Working…" : "Add liquidity"}</button>
        <button className="btn ghost" disabled={busy || !!pending || !pos.data?.shares || !!pos.data?.foreign} onClick={() => run("withdraw")}>Withdraw everything</button>
      </div>
      {msg && <div className={`banner ${msg.ok ? "" : "bad"}`}><div className="small">{msg.text}</div></div>}
    </div>
  );
}
