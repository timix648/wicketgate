"use client";

import { useQuery } from "@tanstack/react-query";

/** A third party's claim, shown as such: SDIQT's STARK proof status for an sdiqt-1 batch. Never used by Wicketgate's checks. */
export function StarkBadge({ rollupId, index }: { rollupId: string; index: number }) {
  const q = useQuery({ queryKey: ["stark"], queryFn: async () => (await fetch("/api/stark")).json(), enabled: rollupId === "sdiqt-1", staleTime: 5 * 60_000 });
  const b = q.data?.batches?.[String(index)];
  if (rollupId !== "sdiqt-1" || !b?.proven) return null;
  return (
    <div className="card" style={{ marginTop: 12 }}>
      <div className="small">
        <strong>Also STARK-proven, according to SDIQT.</strong> The SDIQT team reports a hash-based STARK validity proof for this batch ({b.validity}); check it with their
        browser verifier at <a href="https://sdiqt.xyz" target="_blank" rel="noreferrer">sdiqt.xyz</a>. Shown for information only: Wicketgate&apos;s verdict above comes from our
        own watchers&apos; re-execution, and no attestation or payout depends on a third party&apos;s proof.
      </div>
    </div>
  );
}
