# Stress run 2: the whole exit path under load (23 Nov 2026)

`packages/scripts/src/stress2.ts`, on our own rollup and pools only. 6 rounds; in each, 8 withdrawals of 0.5 to 3 QOR from `wicketgate-pay` were posted in one native transaction, each routed beforehand to the cheapest pool that could take it (Wicketgate's main pool or the LaneHub lane, within the lane's per-exit and outstanding limits). Then the run waited for the batch and each pool's ML-DSA-87 confirmations and took every exit. Raw data: [stress2.json](stress2.json).

| | |
| --- | --- |
| Withdrawals | **48 in 6 batches (25 to 30), all 48 paid instantly, 0 refused, 0 reverted** |
| QOR paid out | 83.416 |
| Posted to batched | median 24 s (7 to 30) |
| Posted to confirmed by the pool's watchers | median 59.5 s (35 to 76) |
| **Posted to paid** | **median 79 s (42 to 118)**, against 3,600 s through the normal path on testnet |
| Throughput | 48 exits in 634 s, 4.5 a minute from one account, one round at a time |
| Gas per exit | median 347,920 |
| Routing | round 1: 4 to the lane (cheaper), 4 to the main pool; then the lane reached its 8 QOR outstanding limit and the other 40 went to the main pool (`lane at its outstanding limit`) |

## What it shows
- **The path holds under load:** routing, batching, confirmation by two pools' watchers and payment, with no failure.
- **Routing falls back correctly:** once the lane was full, every later exit went to the pool that could still pay; nothing was sent to a pool that would refuse it.
- **A finding: the main pool's fixed fee is heavy for small exits.** Its 0.08 QOR keeper fee per exit (it pays whoever settles the exit) made the 44 main-pool exits cost 3.747 QOR, about 5% on a 1.7 QOR average exit; the lane, without that fee, charged 0.0232 QOR for 4 exits. Small exits want lanes with more room, or a smaller fixed fee on the main pool.
