"use client";

// Open an instant-exit lane for a rollup that has none: in your own name from QoreX (you become the
// lane's admin and earn its fees), or ask the team's lane desk to open one. Either way the desk first
// checks the rollup qualifies (every batch matching our re-execution, no fraud in the last day) and
// stakes two watchers in the new lane.
//
// Own lane, from QoreX: the desk plans the lane on LaneHub v2 and co-signs it as the second admin;
// this page checks the plan names you, has QoreX sign the lane's three settings (ML-DSA-87), and sends
// one transaction that opens and sets up the lane together (four cross-VM calls, all or nothing).
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { hexToBytes, type Address, type Hex } from "viem";
import { getQorexNative } from "@qorechain/qorex-types";
import { callsFromSignedPlan, checkSignedPlan, type SignedPlan } from "@wicketgate/core/lane-plan";
import { NET } from "../lib/config";
import { LANE_HUB_V2 } from "../lib/lanes";
import { useAllRollups } from "../lib/queries";
import { Hash } from "./ui";

type Step = "idle" | "preparing" | "signing" | "sending" | "confirming" | "done" | "failed";
// opening a lane used 10.75M gas on chain; QoreChain charges for the limit, so keep it near that
const LANE_GAS = 13_000_000;
const FEES = [{ bps: 10, label: "0.1%" }, { bps: 30, label: "0.3%" }, { bps: 50, label: "0.5%" }];
const toHex = (b64: string) => `0x${Array.from(atob(b64), (c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join("")}` as Hex;
const bytesHex = (a: unknown) => (typeof a === "string" ? a.replace(/^0x/, "") : Array.from(a instanceof Uint8Array ? a : Object.values(a as object) as number[]).map((b) => Number(b).toString(16).padStart(2, "0")).join(""));

export function RequestLane({ served }: { served: Set<string> }) {
  const all = useAllRollups();
  const candidates: string[] = all.rollups.map((r) => r.rollupId).filter((id: string) => !served.has(id)).sort();
  const [pick, setPick] = useState("");
  const [fee, setFee] = useState(30);
  // asking the desk to open it (the older path, still there for visitors without QoreX)
  const [ask, setAsk] = useState<{ id?: string; status?: string; step?: string | null; error?: string | null; pool?: string | null }>({});
  // opening it in my own name
  const [own, setOwn] = useState<{ step: Step; id?: string; signed?: number; error?: string; pool?: string; tx?: string; plan?: SignedPlan; note?: string; failedAt?: number }>({ step: "idle" });
  const who = useRef<{ evm: Address; qor: string } | undefined>(undefined);

  useEffect(() => {
    if (!ask.id || ask.status === "done" || ask.status === "failed") return;
    const t = setInterval(async () => {
      const r = await fetch(`/api/lane-request/${ask.id}`);
      if (r.ok) { const j = await r.json(); setAsk((s) => ({ ...s, ...j })); }
    }, 5000);
    return () => clearInterval(t);
  }, [ask.id, ask.status]);

  // follow an own-lane request: wait for the desk's plan, then (after the transaction) for the confirmation
  useEffect(() => {
    if (!own.id || !(own.step === "preparing" || own.step === "confirming")) return;
    const t = setInterval(async () => {
      const r = await fetch(`/api/lane-request/${own.id}`);
      if (!r.ok) return;
      const j = await r.json();
      if (j.status === "failed") setOwn((s) => ({ ...s, step: "failed", failedAt: STEPS.indexOf(s.step), error: j.error ?? "the lane desk refused" }));
      else if (own.step === "preparing" && j.status === "sign" && j.plan) setOwn((s) => (s.step === "preparing" ? { ...s, step: "signing", plan: j.plan, signed: 0 } : s));
      else if (own.step === "confirming" && j.status === "done") setOwn((s) => ({ ...s, step: "done", pool: j.pool ?? s.plan?.pool }));
      else if (own.step === "confirming" && j.step) setOwn((s) => ({ ...s, note: j.step }));
    }, 3000);
    return () => clearInterval(t);
  }, [own.id, own.step]);

  // once the plan is here: check it, then have QoreX sign the three settings and send the one transaction
  useEffect(() => {
    if (own.step !== "signing" || !own.plan || !who.current) return;
    let stop = false;
    (async () => {
      const n = getQorexNative()!;
      const plan = own.plan!;
      const bad = checkSignedPlan(plan, { evmChainId: NET.evmChainId, hub: LANE_HUB_V2.address, rollupId: pick, opener: who.current!.evm });
      if (bad) throw new Error(`The plan from the lane desk does not check out (${bad}); nothing was signed`);
      const sigs: Hex[] = [];
      for (const a of plan.actions) {
        const r: any = await n.signArbitrary(NET.chainId, who.current!.qor, hexToBytes(a.message));
        const pq = r?.pq?.signature;
        if (typeof pq !== "string") throw new Error("QoreX did not return a post-quantum signature; update QoreX to 0.4.6 or newer");
        sigs.push(toHex(pq));
        if (!stop) setOwn((s) => ({ ...s, signed: sigs.length }));
      }
      if (!stop) setOwn((s) => ({ ...s, step: "sending", plan: { ...plan, ...{ sigsA: sigs } } as any }));
    })().catch((e) => !stop && setOwn((s) => ({ ...s, step: "failed", failedAt: 2, error: friendly(e) })));
    return () => { stop = true; };
  }, [own.step, own.plan]);

  const send = async () => {
    const plan = own.plan as SignedPlan & { sigsA: Hex[] };
    setOwn((s) => ({ ...s, error: undefined }));
    try {
      const n = getQorexNative()!;
      // loaded only when someone opens a lane, so /lanes stays light for everyone else
      const { qorechainRegistry } = await import("@qorechain/sdk");
      const reg = qorechainRegistry();
      const messages = callsFromSignedPlan(plan, plan.sigsA).map((c) => {
        const any = reg.encodeAsAny({ typeUrl: "/qorechain.crossvm.v1.MsgCrossVMCall", value: {
          // the chain wants a source VM other than the target; it derives the real origin itself
          sender: who.current!.qor, sourceVm: "cosmwasm", targetVm: "evm", targetContract: c.to, payload: hexToBytes(c.data), funds: [], async: false,
        } });
        return { typeUrl: any.typeUrl, value: any.value };
      });
      const r = await n.signAndBroadcast({ chainId: NET.chainId, messages, gasLimit: LANE_GAS, memo: `Wicketgate: open my lane for ${pick}` });
      if (r.code !== 0) throw new Error(`The chain refused the transaction (code ${r.code})`);
      await fetch(`/api/lane-request/${own.id}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ txHash: r.txHash }) });
      setOwn((s) => ({ ...s, step: "confirming", tx: r.txHash, note: "your transaction is in: confirming the lane on chain" }));
    } catch (e) {
      // the transaction can simply be sent again while the plan is valid (30 minutes)
      setOwn((s) => ({ ...s, error: friendly(e) }));
    }
  };
  useEffect(() => { if (own.step === "sending" && !own.error && !own.tx) void send(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [own.step]);

  const openMine = async () => {
    setOwn({ step: "preparing" });
    try {
      const n = getQorexNative();
      if (!n) throw new Error("Open this page with QoreX installed (or in the QoreX app's browser) to open a lane in your own name");
      if (typeof (n as any).signArbitrary !== "function") throw new Error("This QoreX cannot sign messages for sites; update QoreX to 0.4.6 or newer");
      const key: any = await n.getKey(NET.chainId);
      who.current = { evm: `0x${bytesHex(key.address)}` as Address, qor: key.bech32Address };
      const r = await fetch("/api/lane-request", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ rollupId: pick, own: { opener: who.current.evm, openerQor: who.current.qor, feeBps: fee } }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
      setOwn({ step: "preparing", id: j.id });
    } catch (e) {
      setOwn({ step: "failed", failedAt: 1, error: friendly(e) });
    }
  };

  const askDesk = async () => {
    setAsk({ status: "asking" });
    const r = await fetch("/api/lane-request", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ rollupId: pick }) });
    const j = await r.json().catch(() => ({}));
    setAsk(r.ok ? { id: j.id, status: "queued" } : { status: "failed", error: j.error ?? `HTTP ${r.status}` });
  };

  const busy = own.step !== "idle" && own.step !== "done" && own.step !== "failed";
  const failedAt = own.failedAt ?? 1;
  const stage = (k: Step) => (own.step === "failed" ? (STEPS.indexOf(k) < failedAt ? "done" : STEPS.indexOf(k) === failedAt ? "bad" : "wait")
    : own.step === k ? "now" : STEPS.indexOf(own.step) > STEPS.indexOf(k) ? "done" : "wait");
  return (
    <div className="card">
      <h2 className="h3-size">Open a lane and earn its fees</h2>
      <p className="small muted" style={{ marginTop: 0 }}>
        A lane is a pool that pays people leaving one rollup. Open it in your own name from QoreX: you run it, you set its fee, and you earn what it pays out.
        Wicketgate co-signs any later change to its terms, so no single key can alter it, and stakes two watchers in it.
      </p>
      <div className="row">
        <select className="input" aria-label="Rollup" value={pick} disabled={busy} onChange={(e) => { setPick(e.target.value); setOwn({ step: "idle" }); }} style={{ flex: "1 1 240px" }}>
          <option value="">{candidates.length ? "Choose a rollup with no lane" : "Every rollup we watch already has a lane"}</option>
          {candidates.map((id) => <option key={id} value={id}>{id}</option>)}
        </select>
        <select className="input" aria-label="Your fee" value={fee} disabled={busy} onChange={(e) => setFee(Number(e.target.value))} style={{ flex: "0 0 auto" }}>
          {FEES.map((f) => <option key={f.bps} value={f.bps}>Fee {f.label}</option>)}
        </select>
        <button className="btn" disabled={!pick || busy} onClick={openMine}>Open it in my name</button>
      </div>
      {own.step === "idle" && pick && (
        <p className="small muted" style={{ marginBottom: 0 }}>
          QoreX will ask for 3 quick signatures (the lane's settings) and then 1 transaction (which opens it; network fee about 2 QOR).{" "}
          No QoreX? <button className="text-link" style={{ background: "none", border: 0, padding: 0, cursor: "pointer" }} onClick={askDesk} disabled={!pick || ask.status === "queued" || ask.status === "working"}>Ask Wicketgate to open it instead</button>.
        </p>
      )}
      {own.step !== "idle" && (
        <ol className="timeline" style={{ marginTop: 12 }}>
          <li className={`step ${stage("preparing")}`}><span className="dot" aria-hidden="true" /><div><div className="step-title">Checking the rollup and preparing your lane</div></div></li>
          <li className={`step ${stage("signing")}`}><span className="dot" aria-hidden="true" /><div><div className="step-title">Approve 3 signatures in QoreX{own.step === "signing" ? ` (${own.signed ?? 0} of 3)` : ""}</div></div></li>
          <li className={`step ${stage("sending")}`}><span className="dot" aria-hidden="true" /><div><div className="step-title">Approve 1 transaction in QoreX: it opens and sets up your lane</div></div></li>
          <li className={`step ${stage("confirming")}`}><span className="dot" aria-hidden="true" /><div><div className="step-title">{own.step === "confirming" && own.note ? own.note[0].toUpperCase() + own.note.slice(1) : "Confirmed on chain, two watchers staked"}</div></div></li>
        </ol>
      )}
      {own.step === "sending" && own.error && (
        <div className="row" style={{ marginTop: 8 }}>
          <span className="small" style={{ color: "var(--bad)" }}>{own.error}</span>
          <button className="btn" onClick={send}>Send the transaction again</button>
        </div>
      )}
      {own.step === "failed" && <p className="small" style={{ marginBottom: 0, color: "var(--bad)" }}>{own.error}</p>}
      {own.step === "done" && (
        <div role="status" aria-live="polite" style={{ marginTop: 14 }}>
          <p style={{ margin: "0 0 10px" }}><strong>Your lane is open.</strong> It is yours: you set its fee and earn what it pays out.</p>
          <dl className="kv small">
            <dt>Rollup</dt><dd className="mono">{pick}</dd>
            <dt>Your lane</dt><dd>{own.pool ? <Hash value={own.pool} /> : "…"}</dd>
            <dt>Your fee</dt><dd>{(fee / 100).toFixed(1)}% of each exit it pays</dd>
            <dt>Opened in</dt><dd>{own.tx ? <Hash value={own.tx} tx /> : "…"}</dd>
            <dt>Owner</dt><dd>You (<span className="mono">{who.current ? `${who.current.evm.slice(0, 8)}…${who.current.evm.slice(-4)}` : ""}</span>), from QoreX</dd>
            <dt>Changing its terms</dt><dd>Needs your ML-DSA-87 signature and Wicketgate&apos;s, so no single key can do it</dd>
            <dt>Watchers</dt><dd>Two Wicketgate watchers are joining it now (a few minutes); its exits are confirmed once they have</dd>
          </dl>
          <div className="row" style={{ marginTop: 12 }}>
            <Link className="btn" href={`/wallet?pool=${own.pool ?? ""}#earn`}>Add liquidity to your lane</Link>
            <span className="small muted">A lane pays exits from the liquidity in it: the more it holds, the more it can pay and earn.</span>
          </div>
        </div>
      )}
      {ask.status && ask.status !== "asking" && (
        <p className="small" style={{ marginBottom: 0, color: ask.status === "failed" ? "var(--bad)" : undefined }}>
          {ask.status === "queued" && "Asked: the lane desk checks the rollup within a minute."}
          {ask.status === "working" && <>Working: {ask.step}</>}
          {ask.status === "done" && <>Lane open{ask.pool ? <> at <span className="mono">{ask.pool.slice(0, 10)}…</span></> : null}. {ask.step}</>}
          {ask.status === "failed" && ask.error}
        </p>
      )}
    </div>
  );
}

const STEPS: Step[] = ["idle", "preparing", "signing", "sending", "confirming", "done"];

function friendly(e: unknown): string {
  const m = String((e as any)?.message ?? e);
  if (/reject|denied|cancel/i.test(m)) return "You declined in QoreX; nothing was opened. Press the button again when ready.";
  if (/already registered|already has this exact public key/i.test(m)) return "QoreX hiccuped (it tried to register your key again); nothing was charged. Send the transaction again.";
  if (/cannot show|not among the messages|unsupported/i.test(m)) return "This QoreX cannot send this kind of transaction yet; update QoreX to 0.4.6 or newer.";
  return m.slice(0, 220);
}
