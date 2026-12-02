"use client";

// The fraud-proof count on other teams' rollups, read live from the chain's rdk_fraud_upheld events
// (GET /api/frauds), with the last recorded figures shown until it answers.
import { useFraudSummary } from "../lib/queries";

const LAST = { byWicketgate: 25, total: 40, rollups: 14, rewardsQor: 12_500 };

function useLive() {
  const q = useFraudSummary();
  const o = q.data?.onOtherTeamsRollups;
  return o
    ? { byWicketgate: o.byWicketgate, total: o.total, rollups: o.rollups.length, rewardsQor: Math.round(Number(o.rewardsToWicketgateUqor) / 1e6) }
    : LAST;
}

export function LiveFraudBig() {
  const f = useLive();
  return <>{f.byWicketgate}<small>/ {f.total}</small></>;
}

export function LiveFraudFigure() {
  const f = useLive();
  return <>across {f.rollups} rollups, {f.rewardsQor.toLocaleString("en-US")} QOR in challenger rewards</>;
}
