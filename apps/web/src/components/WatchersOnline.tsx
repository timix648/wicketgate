"use client";
// "On duty now": a slim strip of the team's watchers with a live pulse. Wicketgate 1, 2 and 5 report a
// heartbeat through the feed (their last full re-check of every rollup); Wicketgate 6 runs on a second
// server, so it is shown by its last fraud proof, read from the chain.
import Link from "next/link";
import { useFraudSummary, useHeartbeat } from "../lib/queries";
import { ago } from "../lib/format";

const NAMES: Record<string, string> = { W1: "Wicketgate 1", W2: "Wicketgate 2", W5: "Wicketgate 5" };
const FRESH_MIN = 15;

export function WatchersOnline() {
  const hb = useHeartbeat();
  const fs = useFraudSummary();
  const rows = ((fs.data as unknown as { rows?: { ours: string | null; time: string }[] })?.rows ?? []).filter((r) => r.ours === "Wicketgate 6");
  const lastW6 = rows.map((r) => r.time).sort().at(-1);
  if (!hb.data && !lastW6) return null;
  return (
    <div className="on-duty" role="status" aria-label="Watchers on duty">
      <span className="label">On duty now</span>
      {hb.data?.watchers.map((w) => {
        const fresh = w.running && !!w.lastRoundAt && Date.now() - Date.parse(w.lastRoundAt) < FRESH_MIN * 60_000;
        return (
          <span key={w.id} className={`duty${fresh ? " live" : ""}`} title={`${w.reader === "independent" ? "Our own inbox reader" : "QoreChain's RDK reader"}; last full re-check of every rollup ${w.lastRoundAt ? ago(w.lastRoundAt) : "unknown"}`}>
            <i aria-hidden="true" />{NAMES[w.id] ?? w.id}
            <small>{w.lastRoundAt ? ago(w.lastRoundAt) : "–"}</small>
          </span>
        );
      })}
      {lastW6 && (
        <span className="duty remote" title="Runs on a second server; shown by its latest fraud proof on the chain">
          <i aria-hidden="true" />Wicketgate 6<small>second server, last catch {ago(lastW6)}</small>
        </span>
      )}
      <Link href="/watchers" className="duty-more">Who they are →</Link>
    </div>
  );
}
