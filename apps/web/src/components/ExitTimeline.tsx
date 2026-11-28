"use client";
// One exit as a timeline: the batch landing, each watcher signature, the payment, the repayment. The rail
// fills as the reader scrolls and each step lights when the fill reaches it (and un-lights on the way
// back up). With reduced motion everything is lit from the start.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { watcherName } from "../lib/config";
import { dateTime, qorFromWei, short } from "../lib/format";
import { offset, type ExitTrace } from "../lib/trace";
import { Hash } from "./ui";

interface Step { at: string; title: ReactNode; body?: ReactNode; tx?: string; height?: bigint | number; big?: boolean }

const who = (a: string) => watcherName(a) ?? short(a, 6, 4);
const utc = (t: number) => new Date(t * 1000).toISOString().slice(11, 19);

function steps(t: ExitTrace, compact: boolean): Step[] {
  const out: Step[] = [];
  const s = t.batch.submission;
  out.push({
    at: utc(t.start),
    title: "The batch lands on QoreChain",
    body: <>{t.rollupId} batch {t.batch.index}{s?.pqVerified ? ", signed by the rollup with ML-DSA-87" : ""}.</>,
    tx: s?.tx,
    height: s?.height,
  });
  const confirmAt = t.signers.findIndex((x) => x.confirms);
  t.signers.forEach((x, i) => {
    if (compact && confirmAt >= 0 && i > confirmAt) return;
    out.push({
      at: offset(t.start, x.time),
      title:
        x.confirms ? <>{who(x.watcher)} signs. {i + 1} signatures, so the pool may pay</>
        : i === 0 ? <>{who(x.watcher)} re-runs it and signs</>
        : confirmAt >= 0 && i > confirmAt ? <>{who(x.watcher)} signs too</>
        : <>{who(x.watcher)} re-runs it and signs</>,
      body: i === 0 ? "Same result from chain data alone, signed with a post-quantum key." : x.confirms ? "The pool contract checks every ML-DSA-87 signature itself." : undefined,
      tx: x.tx,
      height: x.block,
    });
  });
  const locked = t.locks.reduce((a, l) => a + l.amountWei, 0n);
  out.push({
    at: offset(t.start, t.exit.time),
    big: true,
    title: <><b>{qorFromWei(t.exit.amountWei, 3)} QOR</b> lands in the user&apos;s wallet</>,
    body: locked > 0n ? <>Paid by the pool, with {qorFromWei(locked, 2)} QOR of the watchers&apos; stake locked behind it.</> : "Paid by the pool.",
    tx: t.exit.tx,
    height: t.exit.block,
  });
  if (t.exit.status === "settled" || t.exit.status === "recovered")
    out.push({ at: offset(t.start, t.exit.closedTime), title: "The chain repays the pool", body: "The challenge window closed and the withdrawal settled the normal way. The money went to the pool, which had already paid the user.", tx: t.exit.closedTx, height: t.exit.closedBlock });
  else if (t.exit.status === "open")
    out.push({ at: "next", title: "The chain repays the pool", body: <>Once the challenge window closes, by {dateTime(Number(t.exit.dueBy) * 1000)} at the latest.</> });
  return out;
}

export function ExitTimeline({ trace, compact = false }: { trace: ExitTrace; compact?: boolean }) {
  const list = steps(trace, compact);
  const box = useRef<HTMLOListElement>(null);
  const [fill, setFill] = useState<number | "all">(0);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return setFill("all");
    let raf = 0;
    const update = () => {
      raf = 0;
      const r = el.getBoundingClientRect();
      setFill(Math.max(0, Math.min(r.height, window.innerHeight * 0.62 - r.top)));
    };
    const onScroll = () => (raf ||= requestAnimationFrame(update));
    // listen only while the timeline is near the screen
    const io = new IntersectionObserver(([e]) => {
      if (e.isIntersecting) { window.addEventListener("scroll", onScroll, { passive: true }); update(); }
      else { window.removeEventListener("scroll", onScroll); update(); }
    }, { rootMargin: "200px 0px" });
    io.observe(el);
    return () => { io.disconnect(); window.removeEventListener("scroll", onScroll); cancelAnimationFrame(raf); };
  }, []);
  const items = useRef<(HTMLLIElement | null)[]>([]);
  return (
    <ol className="exit-timeline" ref={box} style={{ ["--fill" as string]: fill === "all" ? "100%" : `${fill}px` }}>
      {list.map((s, i) => {
        const li = items.current[i];
        const lit = fill === "all" || (li ? li.offsetTop + 10 <= fill : false);
        return (
          <li key={i} ref={(n) => { items.current[i] = n; }} className={`${lit ? "on" : ""}${s.big ? " big" : ""}`}>
            <span className="t">{s.at}</span>
            <span className="dot" aria-hidden="true" />
            <div>
              <h3>{s.title}</h3>
              {(s.body || s.tx) && (
                <p>
                  {s.body} {s.tx && <Hash value={s.tx} tx />}
                  {s.height !== undefined && <span className="blk">block {Number(s.height).toLocaleString("en-US")}</span>}
                </p>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
