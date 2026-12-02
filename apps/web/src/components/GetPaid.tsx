"use client";

// Get paid with a link. The receiver picks an amount (and a note); the page builds a link to this
// wallet that names their QoreX address. Whoever opens it sees who is asking and how much, checks it,
// and pays with one QoreX approval: a plain transfer straight to the receiver's QoreX wallet. (QoreX's
// own pay links carry a signature from the asker that QoreX does not let a website make, so this is a
// Wicketgate link; QoreX links can still be paid in the wallet as before.)
import { useEffect, useState } from "react";
import { getQorexNative } from "@qorechain/qorex-types";
import { qorechainRegistry } from "@qorechain/sdk";
import { NET } from "../lib/config";
import { qorFromUqor } from "../lib/format";
import { ensureQorexCovers, parseQor, plainChainError } from "../lib/wallet/actions";
import { Hash } from "./ui";

const ADDR = /^qor1[02-9ac-hj-np-z]{38,58}$/;

/** The receiver's side: build a request link for their QoreX address. */
export function GetPaid({ native }: { native?: string }) {
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [copied, setCopied] = useState(false);
  const uqor = parseQor(amount);
  if (!native) return <p className="small muted" style={{ margin: 0 }}>Connect QoreX above to make a payment link for your wallet.</p>;
  const link = uqor && uqor > 0n
    ? `${typeof window !== "undefined" ? window.location.origin : ""}/wallet?pay=${native}&amt=${uqor}${note.trim() ? `&n=${encodeURIComponent(note.trim().slice(0, 80))}` : ""}`
    : undefined;
  return (
    <div className="grid" style={{ gap: 10 }}>
      <p className="small muted" style={{ margin: 0 }}>Ask someone to pay you. Share the link; they open it, check it, and pay with one QoreX approval. The money goes straight to your QoreX wallet.</p>
      <div className="row">
        <input className="input" inputMode="decimal" placeholder="Amount in QOR" aria-label="Amount to ask for, in QOR" value={amount} onChange={(e) => { setAmount(e.target.value); setCopied(false); }} style={{ flex: "0 1 160px" }} />
        <input className="input" placeholder="What it is for (optional)" aria-label="Note" value={note} maxLength={80} onChange={(e) => { setNote(e.target.value); setCopied(false); }} style={{ flex: "1 1 220px" }} />
      </div>
      {link && (
        <div className="grid" style={{ gap: 6 }}>
          <code className="small" style={{ overflowWrap: "anywhere" }}>{link}</code>
          <div className="row">
            <button className="btn" onClick={() => navigator.clipboard.writeText(link).then(() => setCopied(true))}>{copied ? "Link copied" : "Copy payment link"}</button>
            <span className="small muted">Asks for {qorFromUqor(uqor!.toString())} QOR, paid to <span className="mono">{native.slice(0, 10)}…{native.slice(-6)}</span></span>
          </div>
        </div>
      )}
    </div>
  );
}

/** The payer's side: shown when the wallet is opened from a payment link. */
export function PayRequestBanner({ native }: { native?: string }) {
  const [req, setReq] = useState<{ to: string; uqor: bigint; note?: string }>();
  const [state, setState] = useState<{ busy?: boolean; tx?: string; error?: string }>({});
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    const to = p.get("pay") ?? "", amt = p.get("amt") ?? "";
    if (ADDR.test(to) && /^[1-9][0-9]{0,15}$/.test(amt)) setReq({ to, uqor: BigInt(amt), note: p.get("n") ?? undefined });
  }, []);
  if (!req) return null;
  const pay = async () => {
    setState({ busy: true });
    try {
      const n = getQorexNative();
      if (!n || !native) throw new Error("Connect QoreX below first, then press Pay");
      if (native === req.to) throw new Error("This is your own payment link");
      const msg = qorechainRegistry().encodeAsAny({ typeUrl: "/cosmos.bank.v1beta1.MsgSend", value: { fromAddress: native, toAddress: req.to, amount: [{ denom: "uqor", amount: req.uqor.toString() }] } });
      await ensureQorexCovers(native, req.uqor, "this payment");
      const r = await n.signAndBroadcast({ chainId: NET.chainId, messages: [{ typeUrl: msg.typeUrl, value: msg.value }], memo: `wicketgate payment${req.note ? `: ${req.note}` : ""}`.slice(0, 120) }).catch((e) => { throw plainChainError(e); });
      if (r.code !== 0) throw new Error(`The chain refused the payment (code ${r.code})`);
      setState({ tx: r.txHash });
    } catch (e) {
      setState({ error: e instanceof Error ? e.message : String(e) });
    }
  };
  return (
    <div className="banner" role="region" aria-label="Payment request">
      <div className="grid" style={{ gap: 8 }}>
        <div><strong>{qorFromUqor(req.uqor.toString())} QOR</strong> requested by <span className="mono">{req.to}</span>{req.note ? <> for &ldquo;{req.note}&rdquo;</> : null}.</div>
        <div className="small muted">Check the address with the person who sent you this link before paying. Paying is one QoreX approval; the money goes straight to their QoreX wallet.</div>
        {state.tx ? <div className="small">Paid: <Hash value={state.tx} tx /></div> : (
          <div className="row">
            <button className="btn" disabled={state.busy} onClick={pay}>{state.busy ? "Waiting for QoreX…" : `Pay ${qorFromUqor(req.uqor.toString())} QOR with QoreX`}</button>
            {state.error && <span className="small" style={{ color: "var(--bad)" }}>{state.error}</span>}
          </div>
        )}
      </div>
    </div>
  );
}
