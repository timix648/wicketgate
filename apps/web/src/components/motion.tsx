"use client";
// Scroll motion with one rule everywhere: a thing animates in when the reader reaches it, stays in its
// final, true state while it is on screen and after the reader scrolls past it, and resets only when the
// reader scrolls back up above it, so the next pass replays. Nothing is ever shown at a wrong final value:
// screen readers always get the real number, and reduced motion shows it at once.
import { useEffect, useRef, useState, type RefObject } from "react";

const reduced = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** true once `ref` is (mostly) on screen; false again only when it drops below the viewport. */
export function useReplay<T extends Element>(ref: RefObject<T | null>, enter = 0.6): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (reduced() || typeof IntersectionObserver === "undefined") return setOn(true);
    const io = new IntersectionObserver(
      ([e]) => {
        // a target taller than the screen can never reach the ratio, so "mostly on screen" also counts
        const tall = e.boundingClientRect.height * enter > window.innerHeight;
        if (e.intersectionRatio >= enter || (tall && e.isIntersecting && e.boundingClientRect.top < window.innerHeight * 0.5)) setOn(true);
        else if (!e.isIntersecting && e.boundingClientRect.top > 0) setOn(false);
      },
      { threshold: [0, 0.25, enter, 1] },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [ref, enter]);
  return on;
}

const ease = (p: number) => 1 - Math.pow(1 - p, 4);

/** A number that counts up to `value` when fully on screen (see the rule above). */
export function CountUp({ value, digits = 0, format }: { value: number; digits?: number; format?: (v: number) => string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const on = useReplay(ref, 0.99);
  const fmt = format ?? ((v: number) => v.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits }));
  const [shown, setShown] = useState<number | undefined>(undefined);
  // where the next animation starts: 0 when the number comes into view, else the figure on screen, so
  // a newer figure (the last recorded one, then the latest) rolls on from it instead of restarting at 0
  const from = useRef(0);
  const wasOn = useRef(false);
  useEffect(() => {
    if (!on) { wasOn.current = false; from.current = 0; return setShown(0); }
    if (!wasOn.current) { wasOn.current = true; from.current = 0; }
    if (reduced()) { from.current = value; return setShown(value); }
    let raf = 0;
    const start = from.current;
    const t0 = performance.now(), d = start ? 700 : 900 + Math.min(600, String(Math.round(value)).length * 120);
    const step = (t: number) => {
      const p = Math.min(1, (t - t0) / d);
      const v = p < 1 ? start + (value - start) * ease(p) : value;
      from.current = v;
      setShown(v);
      if (p < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [on, value]);
  // before hydration and for crawlers, the real value
  return (
    <span ref={ref} className="count" aria-label={fmt(value)}>
      <span aria-hidden="true">{fmt(shown === undefined ? value : shown)}</span>
    </span>
  );
}
