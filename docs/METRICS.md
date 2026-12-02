# Wicketgate in numbers

Generated 2026-12-02T16:09:34.105Z from public chain data at EVM block 11,154,931 by `npx tsx packages/scripts/src/metrics.ts`. Nothing here is typed in by hand: the script reads the event logs of all three ExitPool deployments, the RDK batch records, block times and the published watcher feed. The raw numbers are in [metrics.json](metrics.json).

![Time until the money arrives, instant exit against the normal path](images/time-to-funds.svg)

## Speed

| | |
| --- | --- |
| Instant exits paid | **76** |
| Median time from the batch reaching the chain to the money arriving | **61 s** (slowest 13 min) |
| Median time from the withdrawal request to the money arriving | **94 s** |
| Same withdrawals through the normal path (measured batch finalisation) | 60 min |
| Faster on testnet (1-hour challenge window) | **59.02×** |
| Faster at the RDK's default 7-day window | **9,915×** |

## Money

| | |
| --- | --- |
| QOR paid out instantly | **246.68 QOR** (largest single exit 50 QOR) |
| Advances whose batch has finalised | 76, of which repaid: **76** |
| Defaults | **0** |
| Losses for liquidity providers | **0 QOR** |
| Fees charged (0.3%) | 0.740025 QOR |
| Median time from advance to the pool being repaid | 60.91 min |
| Median gas cost of an instant exit | 0.0391421 QOR |
| Liquidity in the live pool | 2004.9963670000002 QOR |

## Post-quantum security

| | |
| --- | --- |
| Watcher attestations whose ML-DSA-87 signature was verified on chain (`pqcVerify`) | **459**, from 4 watchers |
| Batches confirmed by a quorum of PQ-signed attestations | 130 |
| Average gas of one attestation, signature check included | 359,916 |
| Batch submissions whose ML-DSA-87 layer the watchers checked (MCP `get_pq_status`) | 1881 |
| Classical signature checks (`ecrecover`) in our contracts | **0** ([CBOM](../cbom/wicketgate.cdx.json)) |

## Independent verification

| | |
| --- | --- |
| Rollups our watchers follow | **23**, of which 21 we do not run |
| Batches re-executed from chain data | **4653** (4648 match) |
| Wrong batches kept on record after the chain replaced them | 48 |

## Fraud

| | |
| --- | --- |
| Wrong batches submitted in the demo | 1; caught **1** |
| Time from the wrong batch to the upheld fraud proof | **5 s** (4 blocks) |
| Bond slashed | 1000 QOR: 500 burned, 500 paid to the watcher |
| Honest watchers slashed | 0 |

## Q-Day Drill (the drill account, W3)

| | |
| --- | --- |
| Watched | 2026-11-16T20:15:27.435Z to 2026-12-02T16:07:42.538Z (379.87 h, 21,470 snapshots) |
| Transactions from the drill account that were not ours | **0** |
| Drill account's stake now | 50 QOR |

## Every instant exit

| Batch | Pool | QOR | Paid after batch posted | Normal path | Repaid | Exit tx |
| --- | --- | --- | --- | --- | --- | --- |
| rdk-v328-e2e-mwd5v89d #1 | v1 | 1 | 99 s | 60 min | yes | `0x837118d20f…` |
| wicketgate-pay #1 | v1 | 1 | 36 s | 60 min | yes | `0x22c2ce760d…` |
| wicketgate-pay #6 | v1 | 50 | 72 s | 60 min | yes | `0x2b196f9005…` |
| wicketgate-pay #7 | v1 | 5 | 75 s | 60 min | yes | `0x9f40176fa3…` |
| wicketgate-pay #9 | v1 | 2 | 41 s | 60 min | yes | `0x297b3e6de1…` |
| wicketgate-pay #10 | v2.1 | 3 | 10 min | 60 min | yes | `0xa4e4fd21cc…` |
| vigil-1 #28 | v2.1 | 2 | 77 s | 60 min | yes | `0x4e0914e372…` |
| wicketgate-pay #11 | v2.1 | 5 | 42 s | 60 min | yes | `0x9de2721472…` |
| wicketgate-pay #11 | v2.1 | 5 | 45 s | 60 min | yes | `0x51f6d81875…` |
| wicketgate-pay #11 | v2.1 | 5 | 48 s | 60 min | yes | `0x173c2f9b89…` |
| wicketgate-pay #11 | v2.1 | 5 | 50 s | 60 min | yes | `0xb0218036f0…` |
| wicketgate-pay #11 | v2.1 | 5 | 53 s | 60 min | yes | `0x2c805d77dc…` |
| wicketgate-pay #11 | v2.1 | 5 | 56 s | 60 min | yes | `0x750fe88d18…` |
| wicketgate-pay #11 | v2.1 | 5 | 59 s | 60 min | yes | `0x6418cc8164…` |
| wicketgate-pay #11 | v2.1 | 5 | 62 s | 60 min | yes | `0x86010cfd3e…` |
| wicketgate-pay #11 | v2.1 | 5 | 65 s | 60 min | yes | `0x12f8eb1f9b…` |
| wicketgate-pay #11 | v2.1 | 5 | 68 s | 60 min | yes | `0x97984a4759…` |
| wicketgate-pay #11 | v2.1 | 5 | 69 s | 60 min | yes | `0x2dab5cd1bd…` |
| wicketgate-pay #11 | v2.1 | 5 | 72 s | 60 min | yes | `0xa3c37aa1a3…` |
| wicketgate-pay #11 | v2.1 | 5 | 75 s | 60 min | yes | `0xc26d65be18…` |
| wicketgate-pay #11 | v2.1 | 5 | 78 s | 60 min | yes | `0x6f541dab3f…` |
| wicketgate-pay #11 | v2.1 | 5 | 79 s | 60 min | yes | `0x219702e1b7…` |
| wicketgate-pay #11 | v2.1 | 5 | 82 s | 60 min | yes | `0xd8441fdd84…` |
| wicketgate-pay #11 | v2.1 | 5 | 84 s | 60 min | yes | `0xd7bf273504…` |
| wicketgate-pay #11 | v2.1 | 5 | 87 s | 60 min | yes | `0x9e612d2002…` |
| wicketgate-pay #11 | v2.1 | 5 | 88 s | 60 min | yes | `0x160bf40ac0…` |
| wicketgate-pay #11 | v2.1 | 5 | 90 s | 60 min | yes | `0x46e6710ec7…` |
| vigil-pay-1 #10 | v2.1 | 2 | 35 s | 60 min | yes | `0x05ede6d34e…` |
| wicketgate-pay #16 | v2.1 | 1 | 38 s | 60 min | yes | `0x42607f42c1…` |
| wicketgate-pay #17 | v2.1 | 1 | 67 s | 60 min | yes | `0x52e82d7913…` |
| wicketgate-pay #18 | v3.1 | 2 | 13 min | 60 min | yes | `0x0687cfb67f…` |
| wicketgate-pay #21 | v3.1 | 1 | 61 s | 60 min | yes | `0x8a019ee35a…` |
| wicketgate-pay #25 | v3.1 | 2.337 | 61 s | 60 min | yes | `0x2727ea7a1b…` |
| wicketgate-pay #25 | v3.1 | 1.642 | 66 s | 60 min | yes | `0xdceb7cb7b5…` |
| wicketgate-pay #25 | v3.1 | 1.009 | 71 s | 60 min | yes | `0xa5fddb00a2…` |
| wicketgate-pay #25 | v3.1 | 2.284 | 73 s | 60 min | yes | `0x144c096e91…` |
| wicketgate-pay #26 | v3.1 | 1.33 | 48 s | 60 min | yes | `0x5cc7a13484…` |
| wicketgate-pay #26 | v3.1 | 1.083 | 51 s | 60 min | yes | `0xf0069c81ce…` |
| wicketgate-pay #26 | v3.1 | 0.871 | 55 s | 60 min | yes | `0xde9bdd09df…` |
| wicketgate-pay #26 | v3.1 | 2.133 | 58 s | 60 min | yes | `0x97b03dc565…` |
| wicketgate-pay #26 | v3.1 | 2.848 | 64 s | 60 min | yes | `0x7f7aa362cc…` |
| wicketgate-pay #26 | v3.1 | 0.957 | 68 s | 60 min | yes | `0xbba39e3d38…` |
| wicketgate-pay #26 | v3.1 | 2.596 | 71 s | 60 min | yes | `0x1b51c70738…` |
| wicketgate-pay #26 | v3.1 | 0.879 | 76 s | 60 min | yes | `0x98a826ebf9…` |
| wicketgate-pay #27 | v3.1 | 1.689 | 32 s | 60 min | yes | `0x7c8c195e47…` |
| wicketgate-pay #27 | v3.1 | 1.751 | 35 s | 60 min | yes | `0x56224bbc59…` |
| wicketgate-pay #27 | v3.1 | 1.55 | 42 s | 60 min | yes | `0xe82db1e40e…` |
| wicketgate-pay #27 | v3.1 | 1.007 | 48 s | 60 min | yes | `0xc442704969…` |
| wicketgate-pay #27 | v3.1 | 1.891 | 55 s | 60 min | yes | `0x1829b8c846…` |
| wicketgate-pay #27 | v3.1 | 0.712 | 61 s | 60 min | yes | `0xf8f76eb564…` |
| wicketgate-pay #27 | v3.1 | 2.333 | 65 s | 60 min | yes | `0xbb0212b006…` |
| wicketgate-pay #27 | v3.1 | 2.107 | 73 s | 60 min | yes | `0xdf2197a4b5…` |
| wicketgate-pay #28 | v3.1 | 1.792 | 42 s | 60 min | yes | `0x2f2008eb9d…` |
| wicketgate-pay #28 | v3.1 | 1.911 | 47 s | 60 min | yes | `0x1be45b971a…` |
| wicketgate-pay #28 | v3.1 | 2.51 | 51 s | 60 min | yes | `0x1adce485cb…` |
| wicketgate-pay #28 | v3.1 | 2.669 | 52 s | 60 min | yes | `0x60f1195c6a…` |
| wicketgate-pay #28 | v3.1 | 1.15 | 54 s | 60 min | yes | `0x5d2890918c…` |
| wicketgate-pay #28 | v3.1 | 0.669 | 55 s | 60 min | yes | `0x3f42a85135…` |
| wicketgate-pay #28 | v3.1 | 1.347 | 57 s | 60 min | yes | `0x42427a7ae4…` |
| wicketgate-pay #28 | v3.1 | 1.673 | 58 s | 60 min | yes | `0x6da5ac46b6…` |
| wicketgate-pay #29 | v3.1 | 1.695 | 28 s | 60 min | yes | `0xe9cf6453f5…` |
| wicketgate-pay #29 | v3.1 | 0.907 | 34 s | 60 min | yes | `0x2823848224…` |
| wicketgate-pay #29 | v3.1 | 2.264 | 38 s | 60 min | yes | `0x10f053eac2…` |
| wicketgate-pay #29 | v3.1 | 2.799 | 41 s | 60 min | yes | `0x8d4e834926…` |
| wicketgate-pay #29 | v3.1 | 2.03 | 45 s | 60 min | yes | `0x02a22d9885…` |
| wicketgate-pay #29 | v3.1 | 2.964 | 48 s | 60 min | yes | `0x1ad7982d67…` |
| wicketgate-pay #29 | v3.1 | 1.613 | 54 s | 60 min | yes | `0x83fb113885…` |
| wicketgate-pay #29 | v3.1 | 0.693 | 60 s | 60 min | yes | `0x892eacd755…` |
| wicketgate-pay #30 | v3.1 | 2.238 | 59 s | 60 min | yes | `0x5de25bb6f8…` |
| wicketgate-pay #30 | v3.1 | 1.902 | 64 s | 60 min | yes | `0x209f0baf51…` |
| wicketgate-pay #30 | v3.1 | 0.89 | 70 s | 60 min | yes | `0x7dc4a37e1c…` |
| wicketgate-pay #30 | v3.1 | 1.666 | 75 s | 60 min | yes | `0x74e4e7250a…` |
| wicketgate-pay #30 | v3.1 | 2.211 | 77 s | 60 min | yes | `0xa95ff68f9d…` |
| wicketgate-pay #30 | v3.1 | 1.58 | 83 s | 60 min | yes | `0x1f2760ef31…` |
| wicketgate-pay #30 | v3.1 | 0.968 | 89 s | 60 min | yes | `0x85df57444d…` |
| wicketgate-pay #30 | v3.1 | 2.525 | 91 s | 60 min | yes | `0x14c71b00b1…` |
