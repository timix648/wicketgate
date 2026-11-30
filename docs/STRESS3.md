# Stress run 3: many visitors at once (30 Nov 2026)

Stress runs 1 and 2 ([STRESS.md](STRESS.md)) filled one batch with exits and pushed routed exits
through six batches. Run 3 tests what a busy day looks like for the people using Wicketgate: waves of
visitors who all withdraw at the same moment, through the same path the wallet uses, while other
visitors use every other feature.

## How it was run

`packages/scripts/src/stress3.ts` creates N virtual users. Each gets a fresh rollup account on
`wicketgate-pay` (all funded in one deposit transaction) and a fresh payout address. Each signs a
withdrawal to the pre-confirmation pool's exit address and seals its exit request with ML-KEM-1024,
exactly as the wallet does. All N relay items and N sealed requests go into the app's queues at the
same instant. From there the team's live services do everything (relay, pre-confirmers, pool,
keeper), and the run times each step from the queue records and checks every payout on chain.

`packages/scripts/src/stress-misc.ts` does the same for the other features at once: six "Try one"
demos, three lane requests, liquidity deposits through LiquidityBox and a liquidity withdrawal. A
staged forgery on our test rollup `quill-ledger-1` ran during the load.

Both go through the real queues, not the website, because the website's host blocks automated
traffic from the team's server ([why](../README.md#limits-and-honest-notes)).

## Instant exits: first run and final run

| Visitors withdrawing at once | First run | Final run | Queued to paid (typical / worst) |
| --- | --- | --- | --- |
| 10 | 10 of 10, but up to 4 minutes | **10 of 10** | 117 s / 118 s |
| 25 | **0 of 25** | **25 of 25** | 53 s / 54 s |
| 40 | **25 of 40**, 15 refused by the pool | **40 of 40** | 95 s / 95 s |

Every payout in the final run was paid before any batch existed and is checked on chain (the payout
address holds the money). A single exit on a quiet system still pays 6 to 15 s after posting.

## What broke under load, and the fix for each

| What happened | Why | Fix |
| --- | --- | --- |
| Exits paid one at a time, minutes apart | Each withdrawal was posted in its own transaction, and each payout opened and closed its own EVM window | Up to 20 withdrawals per transaction; every ready payout in one window |
| 0 of 25 paid | One timeout marked a pre-confirmer "down" for 5 minutes; when all three timed out together nobody was asked at all | The team's own pre-confirmers are never skipped; a timeout means "ask again" |
| Pre-confirmers stalled for a minute at a time | They re-read the inbox from the chain's public API, which limits each server's requests | They take new entries from the chain's websocket, accepted only when they reproduce the chain's own inbox accumulator; the API is a fallback |
| A transaction could fail before it was sent | Every transaction first asked the API which sign-bytes form the chain uses, once a minute | Asked once per process, with retries |
| 15 of 40 payouts refused by the pool | One pre-confirmer's 10 QOR bond was fully locked, and it kept vouching | A pre-confirmer refuses to vouch beyond its free bond; that bond is now 30 QOR |
| A pre-confirmer went silent while replaying | Replay checks every entry's post-quantum signature with no pause | Replay yields every eight entries |
| 25 valid exits closed as "refused by the rollup" | A 15-minute rule could not tell a refusal from pre-confirmers that were behind | Never concluded: such an exit goes to the collector, which replays the inbox itself |
| Demos waited about 5 minutes each | The demo runner waited for each demo's batch before starting the next | It moves on at once and records the batch in the background |

## The other features, at the same time

| Feature | Result |
| --- | --- |
| Fraud race during the load | A forged batch on `quill-ledger-1` (batch 3) was rejected **1 block, 1 s** after it landed, by Wicketgate 6 on its own server |
| "Try one", six at once | 6 of 6 paid, each 7 to 13 s after posting |
| Deposits seen by the wallet | 4 to 37 s after the deposit transaction, with up to 40 deposits in it |
| Liquidity deposits | 2 of 2 and 3 of 3 moved into the pool in 12 to 41 s, every position credited on chain |
| Liquidity withdrawal | Done in 13 s; the provider got back exactly 1.01 QOR (1 in, plus the 0.01 request) |
| Lane requests | A rollup that does not exist and rollups that already have a lane were refused in 12 to 15 s; `setoff-1` qualified under the published rule and got a lane |
| Collector | Paid 37 exits that were not paid instantly to their owners once their batches were final |

On 30 Nov the pre-confirmation pool made 179 payouts (95.5 QOR) signed by three bonded
pre-confirmers, with **0 defaults**; `pnpm factcheck` checks this, 12 of 12 passing.

## What is still limited

QoreChain's public API limits each server's requests. The fixes above take the exit path off it
wherever the chain's websocket can be used instead, but some reads (the inbox head after a gap,
starting a service) still go through it, which is why exits under heavy load take about a minute rather
than 10 seconds. Running a second server, or a higher limit for the team's server, would remove most of
that.

Raw results: `~/.wicketgate/stress3/run-*.json` on the team server (one file per run).
