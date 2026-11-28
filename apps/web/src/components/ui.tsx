"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import type { BatchState } from "../lib/feed";
import { watcherName } from "../lib/config";
import { explorerTx, short } from "../lib/format";
import { CheckIcon, ChevronIcon, CopyIcon, VerifiedIcon } from "./icons";

/**
 * Where a figure comes from. `href` opens the data file, page or transaction behind it; a figure
 * read live from a contract has no file, so its `label` names the exact call instead.
 */
export interface Source {
  label: string;
  href?: string;
}

export function SourceLine({ source }: { source: Source }) {
  const internal = source.href?.startsWith("/");
  return (
    <div className="source">
      {source.href ? (
        internal ? (
          <Link href={source.href}>{source.label}</Link>
        ) : (
          <a href={source.href} target="_blank" rel="noreferrer">{source.label} ↗</a>
        )
      ) : (
        <span title="Read from the contract when the page loaded">{source.label}</span>
      )}
    </div>
  );
}

export function Stat({ label, value, unit, sub, source }: { label: string; value: ReactNode; unit?: string; sub?: ReactNode; source?: Source }) {
  return (
    <div className="card stat">
      <div className="label">{label}</div>
      <div className="value">
        {value}
        {unit && <small>{unit}</small>}
      </div>
      {sub && <div className="sub">{sub}</div>}
      {source && <SourceLine source={source} />}
    </div>
  );
}

export function Pill({ tone, children, title }: { tone: "ok" | "warn" | "bad" | "info" | "muted"; children: ReactNode; title?: string }) {
  return (
    <span className={`pill ${tone}`} title={title}>
      {children}
    </span>
  );
}

const STATE_LABEL: Record<BatchState, [string, "ok" | "warn" | "bad" | "info"]> = {
  match: ["Verified", "ok"],
  confirmed: ["Confirmed by watchers", "info"],
  pending: ["In challenge window", "warn"],
  contested: ["Contested", "bad"],
  mismatch: ["Mismatch", "bad"],
  caught: ["Caught, rejected", "ok"],
};

export function BatchPill({ state }: { state: BatchState }) {
  const [label, tone] = STATE_LABEL[state];
  // the common case reads like a verified badge: a green seal and one word, no box
  if (state === "match") return <span className="verified" title="Re-executed to exactly what was submitted, and final"><VerifiedIcon />{label}</span>;
  return <Pill tone={tone}>{label}</Pill>;
}

export function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      className={`copy${done ? " is-done" : ""}`}
      title={done ? "Copied" : "Copy"}
      aria-label={done ? "Copied" : "Copy to clipboard"}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        navigator.clipboard?.writeText(text).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1200);
        });
      }}
    >
      {done ? <CheckIcon width={14} height={14} /> : <CopyIcon width={14} height={14} />}
    </button>
  );
}

/** A hash or address, shortened, with copy; native tx hashes link to the explorer. */
export function Hash({ value, full, tx }: { value: string; full?: boolean; tx?: boolean }) {
  const href = tx ? explorerTx(value) : undefined;
  const text = full ? value : short(value, 8, 6);
  return (
    <span className="hash" title={value}>
      {href ? (
        <a href={href} target="_blank" rel="noreferrer" title="Opens on explore.qore.network (switch it to Testnet once)">
          {text}
        </a>
      ) : (
        text
      )}
      <CopyButton text={value} />
    </span>
  );
}

export function WatcherRef({ address }: { address: string }) {
  const name = watcherName(address);
  return (
    <span className="row" style={{ gap: 6, display: "inline-flex" }}>
      {name && <strong>{name}</strong>}
      <Link href={`/watchers#${address.toLowerCase()}`} className="hash">
        {short(address, 6, 4)}
      </Link>
    </span>
  );
}

export function Loading({ lines = 3 }: { lines?: number }) {
  return (
    <div className="card" aria-busy="true">
      {Array.from({ length: lines }, (_, i) => (
        <div key={i} className="skeleton" style={{ width: `${90 - i * 15}%`, marginBottom: 10 }} />
      ))}
    </div>
  );
}

export function ErrorBox({ error }: { error: unknown }) {
  const msg = error instanceof Error ? error.message : String(error);
  return <div className="card error-box">Could not load: {msg}</div>;
}

/** The long explanation, folded away: the page leads with one short line and keeps the detail one click off. */
export function More({ label = "More detail", children }: { label?: string; children: ReactNode }) {
  return (
    <details className="more">
      <summary><ChevronIcon width={14} height={14} className="more-chevron" />{label}</summary>
      <div className="more-body">{children}</div>
    </details>
  );
}
