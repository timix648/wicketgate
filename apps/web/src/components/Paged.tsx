"use client";

// Pages for a long table, the way block explorers do it: rows per page, first / previous / numbered
// pages / next / last, and a box to jump to a page. Lists of 10 rows or fewer show no controls.
import { useEffect, useState, type ReactNode } from "react";

const SIZES = [10, 20, 50, 100];

/** Page numbers to show: the first, the last, and two either side of the current one, with gaps. */
function numbers(current: number, last: number): (number | "gap")[] {
  const keep = new Set([1, last, current - 2, current - 1, current, current + 1, current + 2].filter((n) => n >= 1 && n <= last));
  const sorted = [...keep].sort((a, b) => a - b);
  const out: (number | "gap")[] = [];
  sorted.forEach((n, i) => {
    if (i && n - sorted[i - 1] > 1) out.push("gap");
    out.push(n);
  });
  return out;
}

export function Paged<T>({ items, initial = 20, label = "rows", children }: { items: T[]; initial?: number; label?: string; children: (page: T[], offset: number) => ReactNode }) {
  const [size, setSize] = useState(initial);
  const [page, setPage] = useState(1);
  const [jump, setJump] = useState("");
  const last = Math.max(1, Math.ceil(items.length / size));
  const current = Math.min(page, last);
  useEffect(() => { if (page > last) setPage(last); }, [page, last]);
  const from = (current - 1) * size;
  const slice = items.slice(from, from + size);
  if (items.length <= SIZES[0]) return <>{children(items, 0)}</>;

  const go = (n: number) => setPage(Math.min(last, Math.max(1, n)));
  const submit = () => {
    const n = Number(jump);
    if (Number.isInteger(n) && n >= 1) go(n);
    setJump("");
  };
  return (
    <>
      {children(slice, from)}
      <nav className="pager" aria-label={`Pages of ${label}`}>
        <label className="pager-size">
          <span>Show</span>
          <select value={size} onChange={(e) => { setSize(Number(e.target.value)); setPage(1); }} aria-label={`${label} per page`}>
            {SIZES.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </label>
        <span className="pager-count">
          {from + 1} to {Math.min(from + size, items.length)} of {items.length.toLocaleString("en-US")}
        </span>
        <span className="pager-pages">
          <button type="button" onClick={() => go(1)} disabled={current === 1} aria-label="First page">First</button>
          <button type="button" onClick={() => go(current - 1)} disabled={current === 1} aria-label="Previous page">&lsaquo;</button>
          {numbers(current, last).map((n, i) =>
            n === "gap" ? <span key={`g${i}`} className="pager-gap" aria-hidden="true">&hellip;</span>
            : <button type="button" key={n} onClick={() => go(n)} aria-current={n === current ? "page" : undefined} className={n === current ? "is-current" : undefined}>{n}</button>,
          )}
          <button type="button" onClick={() => go(current + 1)} disabled={current === last} aria-label="Next page">&rsaquo;</button>
          <button type="button" onClick={() => go(last)} disabled={current === last} aria-label="Last page">Last</button>
        </span>
        <form className="pager-jump" onSubmit={(e) => { e.preventDefault(); submit(); }}>
          <label>
            <span>Page</span>
            <input inputMode="numeric" value={jump} onChange={(e) => setJump(e.target.value.replace(/[^0-9]/g, ""))} placeholder={String(current)} aria-label={`Go to page, 1 to ${last}`} />
          </label>
          <span className="pager-of">of {last}</span>
          <button type="submit">Go</button>
        </form>
      </nav>
    </>
  );
}
