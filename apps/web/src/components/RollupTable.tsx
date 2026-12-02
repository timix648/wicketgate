"use client";

import { isWrong } from "../lib/feed";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { RollupFeed } from "../lib/feed";
import { useLanes } from "../lib/queries";
import { ago, dateTime } from "../lib/format";
import { Pill } from "./ui";
import { BatchStrip } from "./BatchStrip";
import { VerifiedIcon } from "./icons";
import { useQuery } from "@tanstack/react-query";
import { POOLS } from "../lib/config";
import { fetchLanesCached } from "../lib/lanes";

/** LaneHub lanes per rollup from the lane index, until the live list (the one /lanes shows) arrives. */
const INDEX_LANES = POOLS.filter((p) => p.kind === "lane" && p.rollupId).reduce((m, p) => m.set(p.rollupId!, (m.get(p.rollupId!) ?? 0) + 1), new Map<string, number>());

/** Every watched rollup as one dense row: its batches, how many verify, and whether instant exits are open. */
export function RollupTable({ rollups }: { rollups: RollupFeed[] }) {
  const router = useRouter();
  const { laneOf, isLoading: lanesLoading } = useLanes();
  // anyone can open a lane, and several can compete on one rollup: count the live ones across both hubs
  const live = useQuery({ queryKey: ["lanes"], queryFn: fetchLanesCached, refetchInterval: 60_000 });
  const hubLanes = live.data ? live.data.filter((l) => l.enabled).reduce((m, l) => m.set(l.rollupId, (m.get(l.rollupId) ?? 0) + 1), new Map<string, number>()) : INDEX_LANES;
  const rows = [...rollups].sort((a, b) => b.batches.length - a.batches.length);
  return (
    <div className="table-wrap">
      <table className="rollup-table">
        <thead>
          <tr>
            <th>Rollup</th>
            <th>Batches, oldest to newest</th>
            <th className="num">Verified</th>
            <th>Instant exits</th>
            <th>Latest batch</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const bad = r.batches.filter(isWrong).length;
            const ok = r.batches.filter((b) => b.verdict === "match").length;
            const last = r.batches.at(-1);
            const to = `/r/${r.rollupId}`;
            return (
              <tr key={r.rollupId} className="link" onClick={() => router.push(to)}>
                <td className="mono"><Link href={to} onClick={(e) => e.stopPropagation()}>{r.rollupId}</Link></td>
                <td><BatchStrip rollup={r} linked={false} max={36} /></td>
                <td className="num">
                  <span style={bad ? { color: "var(--bad)" } : undefined} title={bad ? `${bad} wrong and not rejected` : undefined}>{ok}/{r.batches.length}</span>
                </td>
                <td>{(() => {
                  const n = (laneOf(r.rollupId)?.enabled ? 1 : 0) + (hubLanes.get(r.rollupId) ?? 0);
                  if (n > 0) return <Pill tone="info">{n === 1 ? "lane open" : `${n} lanes open`}</Pill>;
                  return lanesLoading ? <span className="faint">…</span> : <span className="faint">watched only</span>;
                })()}</td>
                <td className="muted" title={last ? dateTime(last.submittedTime * 1000) : undefined}>{last ? ago(last.submittedTime * 1000) : "–"}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <SignatureNote rollups={rollups} />
    </div>
  );
}

/** One line instead of a column that said "ML-DSA-87" on every row: every checked batch was signed with it. */
export function SignatureNote({ rollups }: { rollups: RollupFeed[] }) {
  const all = rollups.flatMap((r) => r.batches);
  const checked = all.filter((b) => b.submission?.pqVerified !== undefined);
  const pq = checked.filter((b) => b.submission?.pqVerified).length;
  if (!checked.length) return null;
  return (
    <p className="sig-note">
      <VerifiedIcon width={14} height={14} />
      {pq === checked.length
        ? <>Every batch whose signature we checked ({pq.toLocaleString("en-US")} of {pq.toLocaleString("en-US")}) was signed with ML-DSA-87, verified by QoreChain.</>
        : <>{pq.toLocaleString("en-US")} of {checked.length.toLocaleString("en-US")} checked batches were signed with ML-DSA-87; the others are marked in their rollup&apos;s table.</>}
    </p>
  );
}

