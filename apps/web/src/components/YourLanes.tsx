"use client";

// Your lanes: the lanes the visitor opened (or co-runs as an admin), from the same live rows the
// lanes table uses. QoreX gives the address; nothing is signed or sent to find them.
import Link from "next/link";
import { useEffect, useState } from "react";
import type { Address } from "viem";
import { getQorexNative } from "@qorechain/qorex-types";
import { NET } from "../lib/config";
import type { LaneRow } from "../lib/lanes";
import { Hash } from "./ui";

const KEY = "wg-lane-owner";
const qor = (wei: bigint) => (Number(wei) / 1e18).toLocaleString("en-US", { maximumFractionDigits: 4 });
const hexOf = (a: unknown) => (typeof a === "string" ? a.replace(/^0x/, "") : Array.from(a instanceof Uint8Array ? a : Object.values(a as object) as number[]).map((b) => Number(b).toString(16).padStart(2, "0")).join(""));

export function YourLanes({ rows, loading }: { rows: LaneRow[]; loading: boolean }) {
  const [me, setMe] = useState<Address>();
  const [error, setError] = useState<string>();
  // remembered for this tab only, so the list survives a refresh without asking QoreX again
  useEffect(() => {
    const load = () => { const s = sessionStorage.getItem(KEY); if (s && /^0x[0-9a-fA-F]{40}$/.test(s)) setMe(s as Address); };
    load();
    window.addEventListener("wg-lane-owner", load); // the opener just used "Open it in my name" on this page
    return () => window.removeEventListener("wg-lane-owner", load);
  }, []);

  const find = async () => {
    setError(undefined);
    try {
      const n = getQorexNative();
      if (!n) throw new Error("Open this page with QoreX installed to see the lanes you run");
      const key: any = await n.getKey(NET.chainId);
      const a = `0x${hexOf(key.address)}` as Address;
      sessionStorage.setItem(KEY, a);
      setMe(a);
    } catch (e) {
      setError(String((e as any)?.message ?? e).slice(0, 200));
    }
  };

  const mine = me ? rows.filter((r) => [r.opener, r.adminA, r.adminB].some((x) => String(x).toLowerCase() === me.toLowerCase())) : [];
  return (
    <div className="card">
      <div className="row" style={{ justifyContent: "space-between", alignItems: "baseline" }}>
        <h2 className="h3-size" style={{ margin: 0 }}>Your lanes</h2>
        {me ? <span className="small muted">as <span className="mono">{me.slice(0, 8)}…{me.slice(-4)}</span></span> : <button className="btn ghost" onClick={find}>Show the lanes I run</button>}
      </div>
      {!me && !error && <p className="small muted" style={{ marginBottom: 0 }}>Connect QoreX to list the lanes you opened, with what each holds and has earned. Nothing is signed.</p>}
      {error && <p className="small" style={{ marginBottom: 0, color: "var(--bad)" }}>{error}</p>}
      {me && loading && <p className="small muted" style={{ marginBottom: 0 }}>Reading the lanes from the chain…</p>}
      {me && !loading && mine.length === 0 && <p className="small muted" style={{ marginBottom: 0 }}>You do not run a lane yet. Open one above: three signatures and one transaction.</p>}
      {me && mine.length > 0 && (
        <div className="table-wrap" style={{ marginTop: 10 }}>
          <table>
            <thead>
              <tr><th>Rollup</th><th>Lane</th><th className="num">Your fee</th><th className="num">Liquidity</th><th className="num">Exits paid</th><th className="num">Earned by its liquidity</th><th>State</th><th /></tr>
            </thead>
            <tbody>
              {mine.map((r) => (
                <tr key={r.pool}>
                  <td className="mono">{r.rollupId}</td>
                  <td><Hash value={r.pool} /></td>
                  <td className="num">{(r.feeBps / 100).toFixed(1)}%</td>
                  <td className="num">{qor(r.liquidityWei)} QOR</td>
                  <td className="num">{r.exits}</td>
                  <td className="num">{qor(r.lpFeesWei)} QOR</td>
                  <td>{r.enabled ? (r.confirmations > 0 || r.exits > 0 ? "paying exits" : "open, waiting for watchers' first confirmation") : "paused"}</td>
                  <td><Link className="text-link" href={`/wallet?pool=${r.pool}#earn`}>Add liquidity</Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
