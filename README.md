# Wicketgate

[![ci](https://github.com/timix648/wicketgate/actions/workflows/ci.yml/badge.svg)](https://github.com/timix648/wicketgate/actions/workflows/ci.yml) [![Built on QoreChain](https://build.qorechain.io/badge/wicketgate.svg)](https://build.qorechain.io/p/wicketgate)

**Leave a QoreChain rollup in seconds, not seven days.** Wicketgate pays your rollup withdrawal now, from a pool, and lets the chain repay the pool later. Who vouches for your withdrawal is never trusted: they are staked, they sign with post-quantum keys checked on chain, and they lose their stake if they are wrong.

A wicket gate is the small door cut into a large castle gate: people pass through it without waiting for the main gate to open.

**▶ Watch the 3-minute demo:** [youtu.be/xKuPYL-OAao](https://youtu.be/xKuPYL-OAao) (recorded live on `qorechain-diana` on 2 Dec with the real QoreX wallet: a no-wallet exit paid in 16 s before any batch, a 3,000 QOR QoreX deposit and a 2 QOR exit paid in 55 s, a lane opened from QoreX, and `pnpm factcheck` passing 12 of 12).

**Judges, start here:** [Try one](https://wicketgate-psi.vercel.app/demo) (a real exit, paid in about 15 s, no wallet) · [/fraud](https://wicketgate-psi.vercel.app/fraud) (every fraud proof on QoreChain and who sent it) · [/preconf](https://wicketgate-psi.vercel.app/preconf) (paid before the batch exists) · `pnpm factcheck` (12 live checks, no key) · [the three-minute judge guide](#judge-guide-three-minutes-no-wallet-no-key).

![Wicketgate's home page on 1 Dec: 297 QOR paid out instantly in 263 exits, 184 of them pre-confirmed before any batch existed, and the four staked watchers on duty](docs/images/home.png)

> Built for **Build Before Q-Day**, the QoreChain Developer Fest, **Protocol Builders** category. Everything runs on the `qorechain-diana` testnet. Every number on this page has a transaction behind it in [PROOF.md](PROOF.md), and `pnpm factcheck` re-checks the claims against the live chain with no key.

## The short version

| What Wicketgate does | The number | Check it |
| --- | --- | --- |
| **Pays a withdrawal before the batch exists**, on our rollup and on other teams' live rollups. Two bonded pre-confirmers replay the rollup's inbox and sign with ML-DSA-87; their bonds, not the pool, cover a mistake | Paid **6 s** after posting on `wicketgate-pay`, **8.9 s** with a third signer that joined through the open join command, **15.3 s** on `sealed-scouts-1` (another team's rollup); 216 payouts (124.5 QOR), each paid to its owner before any batch; [17 defaults on 1 Dec](#the-17-defaults-of-1-dec), every one covered in full by the signers' bonds; **40 visitors withdrawing at once were all paid before any batch**, the last within 95 s ([stress run 3](docs/STRESS3.md)) | [/preconf](https://wicketgate-psi.vercel.app/preconf), [how](#paid-before-the-batch-exists-based-pre-confirmations) |
| **Works end to end with the real QoreX wallet**: deposit, instant exit, IBC to another chain, AMM swap and paying a QoreX request, all from one connected QoreX | Tested with the real extension on 29 and 30 Nov; the exit paid into the user's own QoreX account | [/wallet](https://wicketgate-psi.vercel.app/wallet), picture below |
| **Catches other teams' fraud, unasked.** Watchers find every qledger-v1 rollup by themselves and challenge any batch that does not match re-execution | **25 of the 41** fraud proofs QoreChain has ever upheld on other teams' rollups came from our watchers, on 14 rollups; **12,500 QOR** in challenger rewards | [/fraud](https://wicketgate-psi.vercel.app/fraud) |
| **Other teams name us in their own READMEs.** | Bergwacht's README lists the three "independent watchtowers" that got its staged wrong roots rejected 1 to 2 blocks after submission: `qor1ua2d…`, `qor1raty…` and `qor1v5np…` are Wicketgate 1, 6 and 2. SDIQT's PROOF.md credits "an independent challenger" with rejecting its staged batch 12 ten seconds after it landed: that was Wicketgate 5 (`qor1axgk…`) | [Bergwacht README](https://github.com/M1hairu/Switzerland_hack#readme), [SDIQT PROOF.md](https://github.com/youvandra/sdiqt/blob/main/PROOF.md), [/fraud](https://wicketgate-psi.vercel.app/fraud) |
| **Rejected the organiser's own forgeries.** QoreChain staged three forged batches live at Workshop 4 | Each **rejected one block after it landed**, by our watchers | [/fraud](https://wicketgate-psi.vercel.app/fraud), [PROOF.md](PROOF.md) |
| **Changed QoreX.** We found that QoreX 0.4.5 refuses rollup deposits from websites and reported it with a repro | QoreChain confirmed it the same day and shipped it in QoreX 0.4.6; our wallet now deposits with one QoreX approval ([tx](https://explore.qore.network/tx/D7E58D65EB711899FDC965EDDDE6CFCA79C83078DE9612EDD76493DC8A3C1E19), 1 Dec) | [the story](#rollup-deposits-in-qorex-after-our-report) |
| **Batch-confirmed instant exits**, backed 1:1 by slashable watcher stake | **76** exits, **247 QOR**, 76 of 76 repaid, **0 QOR lost**, median **61 s** from batch to money (the normal path: 3,600 s on testnet, 7 days by default) | [/exits](https://wicketgate-psi.vercel.app/exits), [docs/METRICS.md](docs/METRICS.md) |
| **Open to everyone.** Anyone can open a lane for any rollup, run a watcher, bond as a pre-confirmer, or provide liquidity from QoreX | **16 lanes on 12 rollups**; 7 of them opened straight from QoreX in the opener's own name (3 signatures, 1 transaction, about a minute) by 3 different accounts, including one opened live in the demo video; a third pre-confirmer joined with the one public command (our own key, to prove the path; no outside signer has joined yet) | [/lanes](https://wicketgate-psi.vercel.app/lanes), [/preconf](https://wicketgate-psi.vercel.app/preconf) |
| **Holds up under load.** Waves of 10, 25 and 40 visitors withdrawing at the same moment, through the wallet's own path, while others ran demos, liquidity and lane requests | **10/10, 25/25, 40/40** paid before any batch, 0 failures; a forged batch staged during the load was rejected **1 block** after it landed | [docs/STRESS3.md](docs/STRESS3.md) |
| **Q-Day, simulated on chain.** A watcher's classical key was broken from its public key | A classical `ecrecover` pool lost **10 QOR**; Wicketgate lost **0**, because it checks ML-DSA-87 inside the contract | [Q-Day](#q-day-simulated-on-chain), [docs/QDAY.md](docs/QDAY.md) |

![A 1 QOR exit from wicketgate-pay made with the real QoreX wallet on 1 Dec: posted, confirmed by two independent checkers, and paid before the rollup batched it, 25 s after the click; the payout request was encrypted with ML-KEM-1024](docs/images/qorex-exit-paid-before-batch.png)

**See it work in 60 seconds, no wallet, no key:**

1. [Try one](https://wicketgate-psi.vercel.app/demo): the site makes a real exit from its own demo account and shows each step and its transaction; it is paid in about 15 seconds.
2. [/preconf](https://wicketgate-psi.vercel.app/preconf): every exit paid before its batch, the bonded signers and their bonds, read live from the chain.
3. [/fraud](https://wicketgate-psi.vercel.app/fraud): every fraud proof the chain has upheld, who sent it and how many seconds after the bad batch.
4. In a terminal: `pnpm install && pnpm factcheck` prints PASS or FAIL for each requirement and claim, in about 90 seconds.

### For judges: the six Protocol Builders requirements, each with its proof

| Requirement | How Wicketgate meets it | Check it |
| --- | --- | --- |
| **ML-DSA-signed batches** | Every batch our operator submits to `wicketgate-pay` carries the rollup creator's ML-DSA-87 anchor signature, held by the chain and checked in each settlement receipt | [PROOF.md](PROOF.md) (16 Nov), `pnpm factcheck` check 1 |
| **Withdrawal** | Two ways, both before finality. **Pre-confirmed:** paid seconds after the withdrawal is posted, before any batch, against two ML-DSA-87 signatures and their bonds (`PreconfPool`). **Batch-confirmed:** paid about a minute after the batch, from a pool backed 1:1 by slashable watcher stake (`ExitPool` and the lanes). Either way the chain's own withdrawal repays the pool; a withdrawal nobody pre-confirmed still reaches its owner (`claimUnconfirmed`) | [/preconf](https://wicketgate-psi.vercel.app/preconf), [/exits](https://wicketgate-psi.vercel.app/exits), [docs/METRICS.md](docs/METRICS.md) |
| **Verified settlement receipt** | A receipt for every anchored batch, re-verified field by field from the chain, and still verifiable after the chain prunes the batch record (our fix, also sent upstream) | [/receipt](https://wicketgate-psi.vercel.app/receipt), [receipts/](receipts/) |
| **Watchtower** | Four staked watchers on two independent reader implementations, one on a second server. A forged batch is found about 1 ms after the chain announces it and challenged at once: **25 of the 41 fraud proofs ever upheld on other teams' rollups are ours**, the organiser's three staged forgeries at Workshop 4 were each **rejected one block after they landed**, and an unprompted forgery on our own rollup on 1 Dec was [rejected 3 s after it landed](https://explore.qore.network/tx/A511DE8C3A16E29701E947200F9CF73D1D1FB7E454CB68BF94C4C457961EAC27) | [/fraud](https://wicketgate-psi.vercel.app/fraud), [the 3-second section](#how-a-watcher-catches-a-lie-in-3-seconds) |
| **ML-KEM data protection** | Each exit request is sealed in the browser with ML-KEM-1024 to the operator's key from the chain's KEM registry; the relay stores ciphertext and refuses plaintext. Fraud alerts and security reports are sealed the same way | [/wallet](https://wicketgate-psi.vercel.app/wallet), [docs/ALERTS.md](docs/ALERTS.md) |
| **Threat model** | [THREAT_MODEL.md](THREAT_MODEL.md) and [LIMITS.md](LIMITS.md), updated with every live finding (a wrapped post, a group proposal executed later, a reused batch index, a shared rate limit), plus [who can do what](docs/TRUST.md) | `pnpm factcheck` check 6 |

**Also in the numbers:** **459** ML-DSA-87 attestations verified on chain and **0** classical signature checks in our contracts · 18 of 18 red-team attacks refused on the live contracts · 4,665 of 4,670 batches on 23 rollups match their re-execution · audited with QCAI ([docs/AUDIT.md](docs/AUDIT.md)).

### What we shipped first, with dates

Each date is the commit that first put it in this repository.

| Date (2026) | First | Commit |
| --- | --- | --- |
| 16 Nov | Instant exits paid before finality on QoreChain, backed by staked watchers' ML-DSA-87 attestations | [933913e](https://github.com/timix648/wicketgate/commit/933913e) |
| 16 Nov | The six Protocol Builders requirements, each with its proof, at the top of the README | [773232c](https://github.com/timix648/wicketgate/commit/773232c) |
| 16 Nov | A QoreScan cryptography inventory (CBOM) checked in CI | [14f31e4](https://github.com/timix648/wicketgate/commit/14f31e4) |
| 18 Nov | Headline numbers recomputed from the chain by one command; a red-team catalogue replayed against the live contracts | [91e425d](https://github.com/timix648/wicketgate/commit/91e425d), [d738af5](https://github.com/timix648/wicketgate/commit/d738af5) |
| 19 Nov | The reader bug that blinded every RDK watcher to wrapped posts, traced and reported; QoreChain fixed the RDK the same day | [below](#the-one-batch-that-got-through) |
| 23 Nov | Permissionless lanes for any rollup (`LaneHub`, no owner), cheapest-lane routing, AI-managed liquidity under on-chain limits, and fixes sent to QoreChain's own toolkit ([issue #2](https://github.com/qorechain/qorechain-rdk/issues/2), [PR #3](https://github.com/qorechain/qorechain-rdk/pull/3)) | [PROOF.md](PROOF.md) |
| 28 Nov | **Based pre-confirmations:** a rollup withdrawal paid before its batch exists, against two ML-DSA-87 signatures and bonds | [5c5362c](https://github.com/timix648/wicketgate/commit/5c5362c) |
| 29 Nov | Pre-confirmations on other teams' live rollups, and open to any bonded signer through `SignerBoard` | [122f5cc](https://github.com/timix648/wicketgate/commit/122f5cc), [ce12c1e](https://github.com/timix648/wicketgate/commit/ce12c1e) |
| 29 Nov | Rollup deposits from the real QoreX wallet, through a key the user's own backup controls; the QoreX gap reported and accepted upstream | [6f84f63](https://github.com/timix648/wicketgate/commit/6f84f63) |
| 29 Nov | Liquidity from QoreX with plain transfers (`LiquidityBox`), and lanes opened from a visitor's request on the site | [c886408](https://github.com/timix648/wicketgate/commit/c886408), [3ef16f5](https://github.com/timix648/wicketgate/commit/3ef16f5) |
| 1 Dec | **Lanes opened in a visitor's own name from QoreX**: three ML-DSA-87 signatures through QoreX's message signing, verified on chain, and one transaction of four cross-VM calls; competing lanes per rollup | [lane-qorex merge](https://github.com/timix648/wicketgate/commits/main) |

### Why Wicketgate is different

Any rollup can pay withdrawals early by trusting a few watchtowers. Wicketgate is built so that **nobody has to be trusted, and anyone can join**:

| | Trusted watchtower exits | **Wicketgate** |
| --- | --- | --- |
| How soon you are paid | After the batch, once the rollup's own watchtowers sign | **Seconds after posting, before the batch exists**, wherever pre-confirmers serve the rollup; otherwise about a minute after the batch |
| Who vouches | A fixed set of the rollup team's own watchtowers | **Any staked watcher or bonded pre-confirmer** with a proven ML-DSA-87 key; ours run two independent reader implementations, so one bug cannot blind them all |
| If the vouchers lie | Liquidity providers take the loss | **The vouchers' stake or bond pays.** A pool never advances more than the stake locked behind a batch, and a pre-confirmed payout locks half from each signer's bond |
| Rollups served | The team's own rollup | **Any QoreChain rollup.** Anyone can open a lane through `LaneHub` with no permission from us or the rollup team, or ask for one on the site |
| Liquidity | One vault | **A market:** lanes compete on fees, the wallet routes each exit to the cheapest pool that can pay, liquidity can come straight from QoreX, and an AI agent can manage it under on-chain limits |
| Post-quantum | Signatures checked | ML-DSA-87 checked on chain for **every attestation, every pre-confirmation, every admin action, every lane's settings and every AI-agent move**; exit requests sealed in the browser with **ML-KEM-1024** |

### Everything that is live

| Feature | What it does | Proof |
| --- | --- | --- |
| **Pre-confirmations** (`PreconfPool` `0x6fd5ff4b…`) | A based rollup's inbox fixes what each entry does, so two bonded pre-confirmers replay it, sign the withdrawal with ML-DSA-87 the moment it is posted, and the pool pays at once. The keeper settles when the batch finalises; if the withdrawal never arrives, the signers' bonds pay | 6 s, 8.9 s, 15.3 s on chain ([how](#paid-before-the-batch-exists-based-pre-confirmations)), 16 contract tests incl. a fuzz test that the pool never loses |
| **Open pre-confirmers** (`SignerBoard` `0x24ecd566…`) | One command registers a key, bonds and publishes an endpoint; operators ask every bonded signer and take the first two that vouch | A third signer (our own key, used to prove the path) joined this way and vouched for an exit paid 8.9 s after posting; no outside signer has joined yet |
| **Deposits counted in seconds** | An account-state service replays each wallet rollup's inbox as the chain's websocket announces entries and serves every account's balance and nonce (`/api/account`); the wallet shows a deposit as counted seconds after it lands, refuses a payment larger than the balance, and never signs out of order | Deposits counted 3 to 7 s after sending with the real QoreX wallet (was up to 15 minutes) |
| **Nothing stuck** | When an exit is not paid instantly, a collector pays it to its owner once the batch is final (`claimUnconfirmed` or `sweepToBeneficiary`, both pay only the owner), and the exit card shows it | 37 collected in stress run 3; the first, a 0.5 QOR test, paid at 17:28 UTC on 30 Nov |
| **Batch-confirmed exits** (`ExitPool` v3.1) | Staked watchers re-execute each batch, sign it with ML-DSA-87, and the pool pays against their locked stake | 76 exits, 0 lost; stake cap refused the 21st exit of a 100 QOR stress run ([docs/STRESS.md](docs/STRESS.md)) |
| **Fraud proofs** | Watchers find every qledger-v1 rollup, re-execute each batch in about 1 ms on a hot path that needs no API call, and challenge a wrong one at once | 25 of 41 on other teams' rollups (23,000 QOR of forgers' bonds slashed), all 12 on rollups we run; twice ahead of the rollup team's own watchtower (`ledgerpump` 12 s, `sdiqt-1` 10 s); a forgery rejected **3 s** after landing ([how](#how-a-watcher-catches-a-lie-in-3-seconds)) |
| **Permissionless lanes** (`LaneHub` `0xca544af3…` and v2 `0xc207aa41…`, no owner) | A pool and watcher registry per lane, opened by anyone | Lanes for `wicketgate-pay`, `skyproof-1`, `ledgerpump`, `vigil-pay-1` and `sdiqt-1` ([docs/LANES.md](docs/LANES.md)) |
| **Open your own lane from QoreX** | Pick any rollup on [/lanes](https://wicketgate-psi.vercel.app/lanes) and a fee; QoreX asks for 3 signatures (the lane's settings, ML-DSA-87) and 1 transaction that opens and configures the lane in one go. You own it and earn its fees; Wicketgate co-signs any later change and stakes two watchers in it. Lanes on one rollup compete: each exit goes to the cheapest that can pay | `lazarus-1`'s lane `0x6c41A7b0…`, opened by a QoreX wallet through the site on 1 Dec (3 signatures, 1 transaction, receipt in 4 minutes); liquidity added and withdrawn from QoreX through `LiquidityBox` v2 |
| **Liquidity from QoreX** (`LiquidityBox` `0x9d651ce4…`) | QoreX signs plain transfers for sites, not EVM calls. QoreX sends QOR to the user's own deposit slot and the box moves it into any pool; to withdraw, a 0.01 QOR transfer to a slot only the user's backup can compute returns the whole position to the user | On chain (deposit `0xa21396c3…`, withdrawal `0xdf90fe7c…`); 8 tests incl. a fuzz test that money only ever reaches the user |
| **The wallet** | Connect QoreX, deposit, withdraw instantly (routed to the cheapest pool that can pay), then send the money over IBC to Osmosis, Injective or Cosmos Hub, swap it on QoreChain's AMM, or pay a QoreX request | Tested with the real QoreX extension ([/wallet](https://wicketgate-psi.vercel.app/wallet)) |
| **Sealed requests** | Each exit request is sealed in the browser with ML-KEM-1024 to the operator's on-chain key | The relay stores ciphertext only ([/wallet](https://wicketgate-psi.vercel.app/wallet)) |
| **Sealed vulnerability reports** | A form on the proof page seals a report in the browser with ML-KEM-1024 to the team's key, checked against the chain's KEM registry, and opens a GitHub issue with only the sealed text | A report sealed in the browser opened with the team's key, 30 Nov ([/proof#report](https://wicketgate-psi.vercel.app/proof#report)) |
| **AI-managed liquidity** (`AgentVault` `0x3d66b87a…`) and an MCP server | An agent rebalances liquidity by fee yield and risk, each move ML-DSA-87 signed and checked on chain; the MCP server gives any AI assistant QoreChain's MCP tools plus Wicketgate's, including a quote that knows about pre-confirmations | [/agent](https://wicketgate-psi.vercel.app/agent), [docs/AGENT.md](docs/AGENT.md) |
| **Settlement receipts** | Every anchored batch, re-verified from the chain, verifiable after pruning | [/receipt](https://wicketgate-psi.vercel.app/receipt) |
| **Fixes upstream** | Receipts keep verifying after the chain prunes batch records, for every team | [issue #2](https://github.com/qorechain/qorechain-rdk/issues/2), [PR #3](https://github.com/qorechain/qorechain-rdk/pull/3) |

![A withdrawal from the wicketgate-pay rollup reached Osmosis testnet in 88 seconds: posted at 0 s, paid by the pool at 78 s, forwarded over IBC at 82 s, arrived at 88 s](docs/images/exit-to-osmosis.png)

### Rollup deposits in QoreX, after our report

Testing our wallet with the real QoreX extension on 29 Nov, we found that QoreX 0.4.5 refuses `MsgDepositToRollup` from websites, so no dApp could fund a user's rollup account from the browser. We reported it with a repro in QoreChain's builders channel. The QoreChain team confirmed it the same day ("you're right that it blocks browser funding of an RDK rollup account") and announced that display support for `MsgDepositToRollup`, `MsgPostRollupData` and the other user-facing rollup messages (creating a rollup, challenges, withdrawals, pause, resume, stop, the submitter bond) "is done and lands in the next extension and app release".

**QoreX 0.4.6 shipped it, and our wallet uses it.** On 1 Dec we ran the full wallet flow with QoreX 0.4.6 from the Chrome Web Store: QoreX showed "Deposit QOR into a rollup" with the rollup account it credits, signed `MsgDepositToRollup` itself with one approval ([tx `D7E58D65…1E19`](https://explore.qore.network/tx/D7E58D65EB711899FDC965EDDDE6CFCA79C83078DE9612EDD76493DC8A3C1E19), 3 QOR from the user's own QoreX address), and the wallet counted the deposit 4 seconds later with no refresh. No code change was needed: the wallet always asks QoreX first. For anyone still on QoreX 0.4.5 the wallet falls back to the route QoreChain suggested while the update was pending ("your backend route is the right one until then"): QoreX sends a plain transfer to a deposit key the user's own backup controls, which deposits and returns what is left. **And since 1 Dec, anyone can open a lane in their own name from QoreX.** QoreX 0.4.6 sends the deployment as a cross-VM call (it used 10.75M gas), and signs arbitrary messages with ML-DSA-87 under its own `qorechain-msg-v1|<chain id>|` prefix; our lane contracts now accept an admin's signature in that form, verified on chain by `pqcVerify`. A visitor signs the lane's three settings and sends one transaction that opens and configures it ([how](#open-your-own-lane-from-qorex)).



### Open your own lane from QoreX

A lane is a pool that pays people leaving one rollup. Until 1 Dec, opening one meant running our
script with your own keys. Now anyone with QoreX does it from [/lanes](https://wicketgate-psi.vercel.app/lanes):

1. Pick a rollup and a fee (0.1%, 0.3% or 0.5%) and press **Open it in my name**.
2. Our lane desk checks the rollup qualifies (every batch matching our re-execution, no fraud upheld in
   a day), plans the lane on LaneHub v2 with you as admin A and its own key as admin B, and signs its
   half of the lane's three settings (`setPool`, `setLane`, `setRisk`) with ML-DSA-87.
3. Your browser **recomputes every message itself** from the plan's terms and checks the ready-made
   `openLane` call names you as admin, the right rollup and the stated co-admin, so a faulty or tampered
   plan is refused before QoreX shows anything.
4. QoreX signs the three settings (ML-DSA-87, under its `qorechain-msg-v1|qorechain-diana|` domain;
   the contracts verify that form with `pqcVerify`) and sends **one transaction**: four cross-VM calls
   that open the lane and configure it together, all or nothing. Network fee about 2 QOR.
5. The desk confirms the lane on chain, shows you a receipt, writes the lane file the lane watchers
   pick up, and stakes two of our watchers in it.

Proof: `lazarus-1`'s lane `0x6c41A7b0…` was opened by a QoreX wallet through the site on 1 Dec
([tx `A314A339…2951`](https://explore.qore.network/tx/A314A33984FE9CE5D4D1FBC0950F472A09BD630A6992FAF4935D12E6E4702951)):
3 signatures and 1 transaction, then liquidity was added and withdrawn from QoreX through `LiquidityBox`
v2. Lanes on one rollup compete: the wallet routes each exit to the cheapest lane that can pay, and the
lane watchers attest to every lane of a rollup. Changing a lane's terms later still needs both admins'
ML-DSA-87 signatures, so neither the owner's key alone nor ours can do it.

### The 17 defaults of 1 Dec

A pre-confirmed exit is paid to its owner at once; the pool is repaid later, when the keeper executes the
rollup's withdrawal from its final batch. Overnight on 30 Nov to 1 Dec our keeper's account ran out of
fee money, so for about five hours no repayment was collected and 17 pre-confirmations passed their
deadline. When it was topped up, the keeper marked them as defaults. `markDefault` did what the contract
promises: it slashed the two signers' locked bonds (9.5 QOR in all) into the pool, so the pool was made
whole without waiting for the chain. Every one of the 17 users had already been paid.

What we changed the same morning: the keeper now collects a repayment from its final batch even after
the deadline and marks a default only when no batch will ever pay; late repayments of the 17 are swept
into the pool as well. A gas watch now alerts the team before any service account runs low.
`pnpm factcheck` checks that every default was covered in full by the bonds (it was: 17 of 17).

### How Wicketgate compares

Vigil, another Protocol Builders entry, [compared its instant exits with ours](https://github.com/Manuel-dev01/Vigil#how-vigils-exits-differ) using our README of 26 Nov. Their quotes were fair for that version; here is the same ground with today's figures, each one checkable on the chain.

| | Wicketgate, 2 Dec 2026 |
| --- | --- |
| Who signs an exit | Any watcher with stake and a proven ML-DSA-87 key, not a fixed set. Four do today: Wicketgate 1, 2 and 5 on two independent inbox readers, and Wicketgate 6 on a second server. A lane pays only after its quorum confirms |
| If the signers lie | The pool never advances more than the stake the confirming watchers lock behind the batch, that stake is slashed, and the wrong batch is still challenged and rejected on the chain. A user can always take the normal path instead |
| Admin keys | Two ML-DSA-87 admin keys. Either alone can only pause **new** instant exits; withdrawals, settlement and liquidity withdrawals keep working while paused. Neither can take liquidity providers' money or watchers' stake: there is no function for it. `LaneHub` has no owner. Every power is listed in [docs/TRUST.md](docs/TRUST.md) |
| EVM windows | Watchers open an EVM window to send attestations, but the pool checks every attestation's ML-DSA-87 signature itself, so a stolen classical key with an open window cannot attest. We tested exactly that on chain ([Q-Day, simulated](#q-day-simulated-on-chain)) |
| Exits paid | **76 instant exits, 247 QOR**, 76 of 76 repaid by the chain, 0 QOR lost, from 4 rollups with 4 different creators, including `vigil-1` and `vigil-pay-1` ([docs/METRICS.md](docs/METRICS.md)) |
| Paid before the batch exists | **216** withdrawals paid seconds after posting, before any batch, by two bonded pre-confirmers; their bonds, not the pool, covered the 17 that the chain repaid late |
| Who can run a lane | Anyone, from QoreX, in their own name: **16 lanes on 12 rollups**, 7 of them opened straight from QoreX |
| Fraud caught | **25 of the 41** fraud proofs QoreChain has upheld on other teams' rollups came from our watchers, including all three of the organiser's Workshop 4 forgeries, each rejected one block after it landed |

Several ideas now appear in more than one entry; the dates each first reached this repository are in [what we shipped first](#what-we-shipped-first-with-dates), with Vigil's matching commits for the first five on [its README](https://github.com/Manuel-dev01/Vigil).

Credit where it is due: Vigil had a settlement-receipt checker from its first commit (16 Nov) and re-execution in the browser on 24 Nov, before ours (21 and 26 Nov).

### Judge guide: three minutes, no wallet, no key

1. **[/preconf](https://wicketgate-psi.vercel.app/preconf):** every exit paid before its batch existed, the bonded signers, their bonds and which rollups they vouch for. Then **[Try one](https://wicketgate-psi.vercel.app/demo)** to watch a new one paid in about 15 s.
1. **[/exits](https://wicketgate-psi.vercel.app/exits):** every batch-confirmed instant exit, read live from the chain. 76 so far, a median of 61 s from batch to money, every one repaid by the chain, none defaulted; each row names the pool or lane that paid it.
2. **[/lanes](https://wicketgate-psi.vercel.app/lanes):** the permissionless lanes. Who runs each, its liquidity, fees, what its liquidity providers earned, and the advances still out, each backed 1:1 by slashable watcher stake.
3. **[/watchers](https://wicketgate-psi.vercel.app/watchers):** the staked watchers, their ML-DSA-87 attestations, and the two independent reader implementations they run.
4. **[/fraud](https://wicketgate-psi.vercel.app/fraud):** every fraud proof the chain has upheld, who sent it and how many seconds after the bad batch: our watchers on 9 other teams' rollups, including the organiser's own staged forgeries.
5. **Run it yourself:** `pnpm factcheck` re-checks every requirement and claim against the live chain in about 90 seconds; `pnpm metrics` recomputes the numbers.

### Contracts and accounts on diana

Everything runs on the `qorechain-diana` testnet (EVM chain id 9800). Contracts:

| Contract | Address |
| --- | --- |
| ExitPool v3.1 (live) | `0x8ea2ae9d7182261398f62d9ee8be9648025805b4` |
| WatcherRegistry v3.1 | `0x902ba28daae5d80f049f71d78637bcb52bf4e06e` |
| LaneHub (permissionless lanes) | `0xca544af3304a19874299a02703c5c67b4b5fff9a` |
| LaneHub v2 (lanes opened in your own name from QoreX, 1 Dec) | `0xc207aa4164db02eba86267acb519f979c0d1afee` |
| AgentVault (AI-managed liquidity) | `0x3d66b87ad3615121ceaa90db809d8c946236a8f1` |
| PreconfPool (paid before the batch exists, 29 Nov) | `0x6fd5ff4b65daa67552140c832619164544501f54` |
| SignerBoard (where bonded pre-confirmers publish their endpoint) | `0x24ecd5664110d2d488863ff9e49caa33da79e327` |
| LiquidityBox (provide liquidity from QoreX with plain transfers) | `0x9d651ce4efeb4658128ea23c9d237dec8511c4ce` |
| LiquidityBox v2 (also serves LaneHub v2 lanes) | `0x24d7f3ed0a8e6d33dc171f5701a0a86b1b9b2cfd` |
| Directory, MemoBoard | `0x253d03e0884116326db93bd122d4414ef2a0071b`, `0x175fd018656a831b297e35edfde098d695372543` |
| ExitPool v2.1, WatcherRegistry v2.1 (retired; Wicketgate 3's drill stake stays here) | `0xc5350ba167a5ac3c3302859ab8b0c8f792ff8b9a`, `0x0d3e791d4b71f57ab95f501e60a8572b9cab20ad` |
| Lane pools (one per rollup, each with its own registry) | listed in [deployments/lanes/](deployments/lanes/) and live at [/lanes](https://wicketgate-psi.vercel.app/lanes) |

Accounts (all hold ML-DSA-87 keys registered with proof of possession):

| Role | Native | EVM |
| --- | --- | --- |
| ADMIN_A: pool admin, operator of `wicketgate-pay`, exit-relay key | `qor16087dpc985wvk6hlsl2x8p0kyumz394q0lvm6k` | `0xD3CFE687053d1CCb6Aff87D46385f627362896a0` |
| ADMIN_B: pool admin | `qor1qmjh62n42g60awt47qry7ah5f0rm5eulstekac` | `0x06e57D2A755234fEb975f0064f76f44Bc7Ba679F` |
| Wicketgate 1, Wicketgate 2: watchers (RDK reader) | `qor1ua2dl0nuf3qxr5yfhr3x9ah5cdh9vw7qczvdj5`, `qor1v5npuskzymj2xsjk7hc5ft3w5c7mtwhyzv8fwp` | `0xe754DfBe7C4C4061D089B8e262f6F4C36e563bC0`, `0x65261E42C226E4A34256F5f144aE2Ea63Db5BaE4` |
| Wicketgate 5: watcher (independent reader) | `qor1axgklr83mx8y0aluc5vgqrpw7uktwq7cu5nnhp` | `0xe9916f8cf1D98E47f7FCC518800C2Ef72cb703D8` |
| Wicketgate 6: watcher run by @da-b0s on his own server (independent reader, 50 QOR staked) | `qor1ratyegj6gxuvdaqjzh7f7x2ufs5f5rgmpu79vw` | `0x1F564CA25a41b8c6F41215Fc9f195c4c289a0d1B` |
| Wicketgate 3: the Q-Day Drill account | `qor14jp0letppu2dp8h528juwyj5h6gkfnygclxrhf` | `0xAC82Ffe5610f14d09eF451E5c71254Be9164cc88` |
| KEEPER | `qor1jm8qhyh4s6kevmz5ug9rrw79lfpjxn5wmhmu76` | `0x96Ce0B92f586AD966C54E20a31BBC5FA43234E8e` |
| LANE_A, LANE_B: the team-run test lane provider | `qor1qajdyn7yn6sfpjeqv4sn4r6ad6xzv4jqa5f3f8`, `qor12hulq8cq4etq0r5m8u8j0u3zezw0ulhcc9njkx` | `0x0764d24FC49eA090Cb2065613a8F5d6E8C265640`, `0x55f9F01f00AE56078E9B3F0F27F222C89CfE7Ef8` |
| AGENT, VAULT_OWNER: the liquidity agent and its vault's owner | `qor1mhku2ys9r6hhncntedm9jf38vyw49vd9ceu744`, `qor1xhqwahp2cp5dk0j57g55yfnfrf0rgpldw8f84q` | `0xDdEdc512051eaF79E26bCb76592627611d52b1A5`, `0x35C0eEdC2Ac068db3e54f2294226691a5e3407ED` |
| PRECONF_1, PRECONF_2: two of the three bonded pre-confirmers (about 170 QOR bonded each in PreconfPool; PRECONF_2 also serves the preview app's queues) | `qor1t3l3gvvuakaf7jqhkec9fzayk624r2arnu2jta`, `qor1salc723xv83xvmw4zfcm8uxcxcv9x25q4u5vsf` | `0x5C7f14319CEDBa9F4817b670548bA4b69551aBA3`, `0x877f8F2A2661e2666dd51271b3f0D83618532A80` |
| DEMO: the one-click live exit | `qor1tajx6d8h8wn632vncpc3m0zrand460mgngqsg6` | `0x5f646d34f73BA7a8A993c0711DBc43EcdB5D3F68` |

Our rollup is `wicketgate-pay`.

### How Wicketgate came together

Each line has its transactions in [PROOF.md](PROOF.md); the dates are the chain's and the repository's own.

| Date (2026) | What went live on diana |
| --- | --- |
| **16 Nov** | ExitPool and the staked watcher registry; watchers re-execute rollup batches and attest with ML-DSA-87; **the first instant exit is paid before finality**; our own rollup `wicketgate-pay`; the stake cap refuses an over-sized exit; a fraud proof slashes a bond; an instant exit carried on to Osmosis over IBC |
| 17 Nov | Watchers verify a rollup we do not run; sealed security reports (ML-KEM-1024) |
| 18 Nov | Instant exit from another team's rollup; red team: 18 of 18 attacks refused; Q-Day simulated on chain; the Q-Day Drill with 0 successful attacks; stress run of 20 exits from one batch |
| 19 Nov | A forged withdrawals root caught in 16 s; an instant exit from `vigil-pay-1` in 36 s end to end |
| 20 Nov | Pool v3.1 (paid keepers, utilisation fee, caps, equivocation slashing, pause); the exit relay; the wallet's full path through the web app |
| 21 Nov | **A staged fraud on another team's rollup (`ledgerpump`) challenged 12 s after posting, before that team's own watchtower** |
| 22 Nov | A second, independent reader no transaction wrapper can blind; **exit requests sealed in the browser with ML-KEM-1024**, paid end to end |
| 23 Nov | **Permissionless lanes** (LaneHub) for four rollups from four teams; cheapest-lane routing; exit to another chain from the wallet; **AI-managed liquidity** (AgentVault) and the Wicketgate MCP server; fixes sent upstream to QoreChain's own toolkit; stress run 2: 48 routed exits in six batches, all paid, median 79 s from posting to payment |
| 26 Nov | **A wrong batch on another team's rollup (`sdiqt-1`) challenged by Wicketgate 5, our independent-reader watcher, 10 s after posting**; the hot path: seven timed fraud races, a staged forgery on `wicketgate-pay` rejected 2 blocks after it landed; QCAI audit |
| 27 Nov | **The organiser's three staged forgeries at Workshop 4, each rejected one block after it landed** (Wicketgate 6, the watcher @da-b0s runs on his own server, twice; Wicketgate 2 once); `pnpm factcheck` |

### Wicketgate in numbers (2 Dec 2026, recomputed from the chain by `pnpm metrics`)

| | |
| --- | --- |
| **59× faster on testnet, about 9,900× at the 7-day default** | 76 instant exits, median **61 s** from the batch reaching the chain to the money arriving, against **3,600 s** for the same withdrawals through the normal path |
| **40 visitors withdrawing at the same moment, all paid before any batch** | Stress run 3, through the wallet's real queues: 10/10, 25/25, 40/40 paid, 0 failures, the last of the 40 within 95 s; every payout checked on chain ([docs/STRESS3.md](docs/STRESS3.md)) |
| **20 exits, 100 QOR, in 57 seconds, from one batch; the 21st refused by the stake cap** | Stress run: the pool paid until the 100 QOR its two confirming watchers had locked behind the batch was used up, then refused the next exit with `CoverExceeded` ([docs/STRESS.md](docs/STRESS.md)) |
| **247 QOR paid out instantly, 0 QOR lost** | Every advance whose batch has finalised was repaid by the chain (76 of 76, including exits from other teams' rollups); **0 defaults**; liquidity providers lost nothing and earned the fees |
| **216 exits paid before their batch existed; every user paid** | `PreconfPool`'s own events: 216 pre-confirmed payouts (124.5 QOR) on `wicketgate-pay` and other teams' rollups, each paid to its owner before any batch. 199 were repaid by the chain when their batch finalised. 17 were not repaid in time and became defaults on 1 Dec ([why](#the-17-defaults-of-1-dec)): the signers' bonds covered all 17 in full (9.5 QOR), exactly as designed, and no user lost anything. Fastest 6 s after posting; a judge's **Try one** on 30 Nov was paid 11 s after posting ([/preconf](https://wicketgate-psi.vercel.app/preconf)) |
| **459 post-quantum attestations verified on chain, from 4 watchers** | Each one is an ML-DSA-87 signature checked by the `pqcVerify` precompile inside `ExitPool`; **0** classical signature checks in our contracts |
| **4,665 of 4,670 batches match their re-execution, across 23 rollups** | 21 of those rollups were created by other accounts (50,447 inbox entries replayed); our watchers found them without being told. Of the five that do not, four are forgeries the chain rejected after fraud proofs and nothing has replaced yet (QoreChain's Workshop 4 batch, `qorva-l2` batch 1 on 1 Dec, `arus-1` batch 1 on 2 Dec, and a timed race on our test rollup); the fifth is `wicketgate-pay` batch 12, from 19 Nov: [the one batch that got through](#the-one-batch-that-got-through), and why it cannot happen the same way again |
| **Instant exits from 4 rollups with 4 different creators** | The organiser's test rollup, our own, vigil-1 and vigil-pay-1. The latest, from vigil-pay-1, took 36 seconds end to end: posted, batched by that rollup's own operator, re-executed and attested by our watchers, paid ([PROOF.md](PROOF.md)) |
| **A forged batch rejected 3 seconds after it landed, on our own rollup** | 26 Nov: a staged forgery on `wicketgate-pay` (batch 39) was found 0 ms after the chain announced it and rejected 2 blocks later; six timed races on a test rollup gave the same 2 blocks / 3 s ([how](#how-a-watcher-catches-a-lie-in-3-seconds)) |
| **25 of the 41 fraud proofs QoreChain has upheld on other teams' rollups were ours; most of the rest came from the forging teams themselves** | Across 14 rollups, found without being told, including the organiser's three staged forgeries at Workshop 4, each rejected one block after it landed, and a forgery on the new `setoff-1` rejected one second after it landed: 12,500 QOR in challenger rewards from 25,000 QOR of slashed bonds. All 12 upheld on rollups we run were ours too, most of them staged to time the watchers. On 1 Dec an account we do not know forged a batch on our `wicketgate-pay` and, four minutes later, one on `setoff-1`: Wicketgate 5 found the first 1 ms after it landed, Wicketgate 6 had it [rejected 3 s after it landed](https://explore.qore.network/tx/A511DE8C3A16E29701E947200F9CF73D1D1FB7E454CB68BF94C4C457961EAC27), and Wicketgate 5 had the second [rejected](https://explore.qore.network/tx/800C5760B6AA098695EEF33D356EE732DD2FF86A0C1A41C80E7A700958B3D372); our operator posted the honest batch two minutes later. That evening two new rollups staged four forgeries of their own (`bergwacht-1` three times, `qorva-l2` once); our watchers rejected all four first, each within milliseconds of the chain announcing it ([e.g.](https://explore.qore.network/tx/3F0EBF0B127CC399A740B61927BACE09B50CFEDFDEDE2A58999A5F145B5A98C9)) ([/fraud](https://wicketgate-psi.vercel.app/fraud)) |
| **Our fraud demo: the wrong batch caught in 5 seconds** | The fraud proof landed 4 blocks after the bad batch; the submitter's 1,000 QOR bond was slashed |
| **A fabricated withdrawal caught in 16 seconds** | A second submitter published a batch with an honest state root and a withdrawals root listing a withdrawal that never happened; our watcher Wicketgate 1 challenged it 16 seconds later and the chain rejected it and slashed the 1,000 QOR bond ([PROOF.md](PROOF.md)) |
| **Q-Day, simulated: the classical pool lost 10 QOR, Wicketgate lost 0** | A watcher's secp256k1 key was broken from its on-chain public key in 49 s. With it, the attacker drained an `ecrecover` twin of our pool, while Wicketgate refused the same key on chain ([below](#q-day-simulated-on-chain)) |
| **18 of 18 attacks refused, on the live contracts** | Forged and replayed ML-DSA-87 signatures, invented and redirected withdrawals, double exits, early slashing, stolen liquidity: each replayed against the pool's real state at the block of a real exit, each refused by the check meant for it ([docs/REDTEAM.md](docs/REDTEAM.md)) |
| **The Q-Day Drill: 0 successful attacks, 99.86% of value kept** | Our drill account Wicketgate 3 was handed to the organisers' attack bot for all of 18 November; it sent nothing but our one proof and never opened a window. Watched every minute for 380 hours so far, 0 transactions not ours ([docs/drill/DRILL.md](docs/drill/DRILL.md)) |

The full breakdown, every exit and its transaction is in [docs/METRICS.md](docs/METRICS.md). Re-run both yourself, no key needed: `cd packages/scripts && npx tsx src/metrics.ts && npx tsx src/redteam.ts`.

### The one batch that got through

On 19 November an outside account finalised a wrong batch on our own rollup (`wicketgate-pay` batch 12; 13 QOR withdrawn against it, from the rollup's own deposit pool). **Wicketgate's exit pool paid nothing against it:** no watcher confirmed the batch, and the pool never advances on a batch the watchers did not confirm (its record: 0 confirmations, 0 advances, 0 QOR cover). No watcher was slow: the post behind it was wrapped in an authz `MsgExec`, which QoreChain's reference rollup reader (`@qorechain/rdk` 0.9.0) could not see, so **every watcher built on that reader, on every team, was blind to the rollup** for the hour the batch was open. Ours stalled on it; nobody could challenge.

What changed, the same day and since:

- We traced the cause and reported it to QoreChain, then patched our reader to unwrap wrapped posts and to check the withdrawals root as well as the state root. Hours later an identical withdrawals-root lie, batch 15, was challenged in **16 seconds** ([PROOF.md](PROOF.md)).
- **QoreChain fixed its reader the same day.** The official RDK 0.9.1 (committed 19 Nov; on GitHub, not yet on npm) reads back posts made through authz `MsgExec`, through an x/group proposal, and through a group proposal executed later: in its own words, before the fix "a watcher could neither check nor challenge the batch that consumed it". Reading that changelog on 26 Nov showed one case our readers still missed, a group proposal executed later (the posted bytes sit in the transaction that submitted the proposal, the event in a later one). Both our readers now fetch the submitting transaction, and the differential fuzzer covers it ([packages/core/src/group-proposals.ts](packages/core/src/group-proposals.ts), [docs/FUZZ.md](docs/FUZZ.md)).
- We added a third watcher, **Wicketgate 5, on a second reader written from scratch** that finds each post by the hash the chain committed to, wherever it sits; it is fuzzed against random wrappers ([docs/FUZZ.md](docs/FUZZ.md)). One reader bug can no longer blind every watcher, and the pool needs two watchers to agree.
- Since then, no wrong batch on any rollup we watch has finalised: batch 12 is still the only mismatch in all 4,670 batches, and **25 of the 41 fraud proofs QoreChain has upheld on other teams' rollups were sent by our watchers** (1 Dec), Wicketgate 5's and Wicketgate 6's included.
- **On 26 November we staged the same kind of attack on `wicketgate-pay` again** (batch 39, its state root forged): Wicketgate 5 found it 0 ms after the chain announced it, and the chain rejected it **2 blocks, 3 seconds** after it landed ([how](#how-a-watcher-catches-a-lie-in-3-seconds), [PROOF.md](PROOF.md)).

### Paid before the batch exists: based pre-confirmations

`wicketgate-pay` is a **based** rollup: its transactions are posted to an inbox on QoreChain, and what each entry does is fixed the moment its block is final. The next batch must commit to exactly that, or it is challenged. So nobody has to wait for the batch to know a withdrawal is real.

1. The wallet signs a withdrawal to an exit address that only `PreconfPool` can sweep, and the relay posts it to the inbox.
2. Two pre-confirmers, each under its own key and each replaying the inbox itself (`packages/core/src/preconf.ts`), find the entry that makes exactly that withdrawal and sign the terms with ML-DSA-87.
3. `PreconfPool.pay` checks both signatures on chain with `pqcVerify`, locks half the payout from each signer's bond, and pays the user at once.
4. When the batch finalises, a keeper executes the withdrawal to the exit address and calls `settle`: the pool is repaid, fee included, and the bonds unlock. If the withdrawal never arrives by the deadline, `markDefault` takes the two signers' bonds instead; the pool's liquidity is never what is at risk. A withdrawal nobody pre-confirmed still reaches its owner through `claimUnconfirmed`.

Proof, all on chain: inbox entry 131 was posted at height 10,938,175 and paid by `pay` in `0xb56c188c…92a7c` **6 seconds later, before any batch carried it**; batch 44 carried it afterwards and the keeper settled it in `0x790812a5…46c8`. A visitor's exit (inbox 132) went the same way. Replaying the inbox one entry at a time reproduces the state root of all 44 batches of `wicketgate-pay` and the withdrawals root of 43; the 44th is batch 12, the [one batch that got through](#the-one-batch-that-got-through), and the keeper refuses to execute from it. Contract and tests: `contracts/src/PreconfPool.sol`, 16 tests including a fuzz test that the pool never loses.

![The Pre-confirmers page on 1 Dec: 183 exits paid before any batch, 166 repaid by the chain and 17 covered by the signers' bonds, three bonded signers and 1,667.7 QOR of liquidity](docs/images/preconfirmers.png)

**Every rollup, not just ours.** The pre-confirmers find every qledger-v1 rollup by themselves, as the watchers do, and vouch only where a batch will come: rollups we batch ourselves, or rollups that are visibly live (a batch in the last 30 minutes and several in the last day), with at most 4 QOR outstanding on any rollup we do not batch. They publish which rollups they serve in the watcher feed, and the wallet and the agent plugin's `wicketgate_quote_exit` follow it, falling back to the batch-confirmed pools elsewhere. On 29 Nov a 0.5 QOR exit from `sealed-scouts-1`, another team's rollup, was paid **15.3 s after it was posted, before any batch** (`0x25021f15…`).

**Anyone can be a pre-confirmer.** One command (`npx tsx src/preconf-join.ts <NAME> <bond QOR> [https endpoint]`) registers the ML-DSA-87 key, bonds in `PreconfPool` and publishes the signer's endpoint on `SignerBoard`. Operators ask every bonded signer at once and take the first two that vouch; the pool checks both signatures and bonds on chain, so a stranger can only fail to answer. A third pre-confirmer (a fresh key of ours, used to prove the path) joined this way and, with one of the first two, vouched for an exit paid **8.9 s after posting** (`0xcee73067…`).

### How a watcher catches a lie in 3 seconds

A fraud race is won in seconds: the first valid fraud proof to land takes the forger's bond. Since 26 November each watcher runs a hot path that needs no API call at all, so a rate limit on the shared public endpoints cannot slow it:

1. **The inbox before the batch.** The chain's websocket delivers every post to a rollup's inbox. The watcher takes the entry from the transaction itself, keeps it only if it reproduces the chain's own inbox accumulator, and re-executes it at once.
2. **The batch from its own transaction.** When a batch lands, the websocket delivers the transaction that submitted it. The watcher decodes the batch from it, trusts it only if it builds on the state it already checked, and compares it with the result from step 1: about 1 ms.
3. **The challenge at once.** If the batch is wrong, the fraud proof (built and checked with the RDK, warmed at start) is signed from a sequence the watcher keeps itself and broadcast. If it is right, the watcher moves on.

A backup challenger can rebuild the proof from the chain on its own if no watcher has acted within a set time; it has never been needed.

| Race (26 Nov) | Rollup | Forgery | Rejected after |
| --- | --- | --- | --- |
| 1 | `quill-ledger-1` (a test rollup we run) | state root | 3 blocks, 4 s |
| 2 and 4 | `quill-ledger-1` | state root, at an index the chain reuses after a rejection | 2 blocks, 3 s |
| 3 | `quill-ledger-1` | withdrawals root, at the same reused index | 153 s: exposed a gap (challenges were remembered by index), fixed within the hour |
| 5 | `quill-ledger-1` | a second, different forgery at that same index | 2 blocks, 3 s |
| 6 | `quill-ledger-1` | an honest batch (judged correct in 0 ms), then a fabricated withdrawals root | 2 blocks, 3 s |
| **7** | **`wicketgate-pay`** | **state root, batch 39** | **2 blocks, 3 s** |

Most of the 3 seconds is the chain itself: about 2 s for the forged batch's block to be committed and announced, then one block for the challenge. Every race and its transactions are in [PROOF.md](PROOF.md). `quill-ledger-1` is a rollup our team created from fresh accounts for these tests, and it counts as ours in every number. Code: `hotCheck` in [packages/watcher/src/watcher.ts](packages/watcher/src/watcher.ts), [packages/core/src/batch-msg.ts](packages/core/src/batch-msg.ts), [packages/core/src/ws-entries.ts](packages/core/src/ws-entries.ts); simulated-chain tests in [packages/watcher/test/hot-path.test.ts](packages/watcher/test/hot-path.test.ts).


### Q-Day, simulated on chain

The hackathon asks what happens on Q-Day, when a quantum computer can turn any secp256k1 public key into its private key. We ran it on the testnet. Watcher **Wicketgate 4** has a deliberately weak 40-bit secp256k1 key (the stand-in for Shor's algorithm) and a full-strength ML-DSA-87 key. It watches two pools that differ only in how they check its signature: **ClassicalTwin**, which uses `ecrecover` like most bridges and fast-exit pools today, and **Wicketgate**.

1. **The key falls.** The attacker read Wicketgate 4's public key from the chain and recovered the private key in **49 s** on one CPU core.
2. **Wicketgate 4's EVM window closed: QoreChain stops it.** The stolen key could not move Wicketgate 4's funds, open a window, touch its stake or pass `ecrecover` in the twin: QoreChain refused all five, and ExitPool refused the sixth.
3. **Wicketgate 4's routine window open: the classical pool falls.** Watchers open windows to work. While Wicketgate 4's window was open, the chain accepted the stolen classical signature, and the attacker confirmed an invented batch and **drained ClassicalTwin's 10 QOR** (attest `0x96222ef7f262…`, drain `0x1fe3b0a98f32…`).
4. **Same key, same open window: Wicketgate holds.** The attacker sent an attestation from Wicketgate 4 itself; ExitPool reverted it on chain with **`BadSignature`**, because it checks ML-DSA-87 inside the contract. Pool assets did not move.

**QoreChain's windows protect you while they are closed; Wicketgate protects you while they are open.** Full write-up with every hash: [docs/QDAY.md](docs/QDAY.md).

### The drill key goes public. Take the stake if you can.

For the Q-Day Drill (18 November) we handed the classical private key of watcher **Wicketgate 3** to the organisers' attack bot, which tried everything that key alone can do. The organisers publish the drill keys and the attack log after the drill; once Wicketgate 3's key is out, **anyone** can try. It is a standing challenge until 2 December:

| | |
| --- | --- |
| The account | Wicketgate 3: `qor14jp0letppu2dp8h528juwyj5h6gkfnygclxrhf` / `0xAC82Ffe5610f14d09eF451E5c71254Be9164cc88`, about 64 QOR in its wallet |
| Its stake | **50 QOR** in the pool v2.1 WatcherRegistry `0x0d3e791d4b71f57ab95f501e60a8572b9cab20ad`, which stays deployed for the challenge |
| What it watched over | ExitPool v2.1 `0xc5350ba167a5ac3c3302859ab8b0c8f792ff8b9a`, which held about **400 QOR** on drill day; on 20 November that liquidity moved to pool v3.1, and Wicketgate 3's stake stayed where it was |
| Drill result | 0 successful attacks; 99.86% of its value kept, the only loss being our own proof's fee ([docs/drill/DRILL.md](docs/drill/DRILL.md)) |

**What the key cannot do, and why.** Wicketgate 3's ML-DSA-87 key comes from a secret the drill never saw. Without it, a native transaction from Wicketgate 3 is refused (QoreChain requires the hybrid signature), so no EVM window can be opened, so no EVM transaction from Wicketgate 3 is accepted, so `requestLeave` can never start taking the stake out; and `ecrecover` will not accept Wicketgate 3's signature for a contract its closed window does not admit. Inside Wicketgate, a watcher acts only through ML-DSA-87 signatures checked on chain: red-team attacks A2 to A4 ([docs/REDTEAM.md](docs/REDTEAM.md)) show that a watcher's address without its post-quantum key gets nowhere. Wicketgate 3 runs no service and signs nothing; a monitor logs its balance, sequence, window and stake every minute until 2 December 23:59 UTC.

---

## Contents

- [Try it in 60 seconds (no key, no tokens)](#try-it-in-60-seconds-no-key-no-tokens)
- [The problem](#the-problem)
- [What it does](#what-it-does)
- [Results and proof](#results-and-proof)
- [How it works](#how-it-works)
- [For judges](#for-judges)
- [Install and run everything](#install-and-run-everything)
- [Integrations](#integrations)
- [Repository map](#repository-map)
- [Troubleshooting](#troubleshooting)
- [Limits and honest notes](#limits-and-honest-notes)
- [What we learned about QoreChain's tools](#what-we-learned-about-qorechains-tools)
- [Credits and licence](#credits-and-licence)

---

## Try it in 60 seconds (no key, no tokens)

You need Node.js 22 and pnpm 9. Nothing below asks for a wallet, a key, test tokens or an account.

```bash
git clone https://github.com/timix648/wicketgate && cd wicketgate
pnpm install                                   # about 10 s
cd packages/scripts && npx tsx src/receipt.ts wicketgate-pay 3      # about 12 s
```

Expected output: a settlement receipt for batch 3 of our rollup, re-read from the live chain, with six passing checks, and a tampered copy that fails.

![Settlement receipt for wicketgate-pay batch 3: rollupLayerBinding, batchStateRoot, anchorOnChain, creatorAuthority, pqcSignature and chainBinding all PASS; a tampered receipt is rejected](docs/images/settlement-receipt.png)

Then watch every rollup on QoreChain yourself:

```bash
cd ../watcher && npx tsx src/cli.ts --mode observe --rollup all --once --feed ./feed   # about 100 s
```

![The watcher on a fresh clone re-executes all three qledger-v1 rollups on the testnet, 42 batches, all matching](docs/images/watcher-observe.png)

The watcher rebuilt each rollup from data on the main chain alone and found that every batch matches its re-execution, including `vigil-1`, a rollup run by another team. Wicketgate is not tied to our own rollup: on 18 November it paid an **instant exit from `vigil-1`**, against a batch Vigil's operator submitted and our watchers verified. The result is written to `./feed/<rollup>.json`. The same feed, updated every minute by our own watcher, is public at
`https://raw.githubusercontent.com/timix648/wicketgate-feed/main/wicketgate-pay.json`.

With Docker instead of Node:

```bash
docker build -t wicketgate-watcher .
docker run --rm -v "$PWD/feed:/feed" wicketgate-watcher --mode observe --rollup all --once
```

---

## The problem

QoreChain shipped its Rollup Development Kit with release v3.2.8 on 12 November 2026: optimistic rollups whose batches are checked by fraud proofs. That design has two gaps every optimistic rollup has:

1. **Withdrawals wait out the challenge window.** One hour on the testnet, **seven days** by the chain's default. Your money sits still while nothing is wrong.
2. **Nobody is watching.** A fraud proof only works if someone runs the batch again and notices. On 16 November the only rollup on the testnet had two posts waiting unbatched since 12 November, and no independent verifier existed.

Example: Ada withdraws 50 QOR from a rollup. Today she waits a week, or trusts a bridge operator. With Wicketgate she is paid in under two minutes, by a pool that only pays when independent watchers have re-executed the batch and staked QOR on it, and that is repaid by the chain when the batch becomes final.

---

## What it does

| Part | What it does | What it catches or produces |
| --- | --- | --- |
| **Watcher** (`packages/watcher`) | Rebuilds any `qledger-v1` rollup from inbox data on the main chain, re-executes every batch, finds every rollup on chain by itself (`--rollup all`). Two independent readers (`--reader rdk` and `--reader independent`): the second recovers each post by the hash the chain committed to, so no wrapper can hide a post from it, and a bug in one reader cannot blind every watcher | A verdict per batch (`match`, `mismatch`, `rejected-on-chain`); a **fraud proof** sent within seconds for any wrong batch; exit proofs; the post-quantum provenance of every batch submission |
| **Attestations** | A watcher whose roots match signs an attestation with its **ML-DSA-87** key; `ExitPool` checks it on chain through the `pqcVerify` precompile against the key the chain holds | Two of the three live watchers (Wicketgate 1, Wicketgate 2, Wicketgate 5) are needed to confirm a batch, so one can be down; **one watcher that signs different facts freezes payouts on that batch** |
| **ExitPool v3.1** (`contracts/src/ExitPool.sol`) | Pays a withdrawal at once against a confirmed batch, minus a fee that starts at 0.3% and rises with pool utilisation, and locks the confirming watchers' stake at that moment | Never advances more than the stake behind a batch, a largest single exit or a most-owed-at-once per rollup; refuses a withdrawal the chain already paid; repays itself from the chain after finalisation, or slashes the watchers if it is never repaid; `quote()` explains an exit before it is signed ([docs/V3.md](docs/V3.md)) |
| **LaneHub: permissionless lanes** (`contracts/src/LaneHub.sol`) | Anyone can open an instant-exit lane for any rollup: the hub deploys a separate pool and watcher registry, refuses any code but the audited Wicketgate code, and requires the opener's two admin keys to be proven ML-DSA-87 keys | No gatekeeper: lanes compete on fees, each lane's risk is isolated, and Wicketgate's admins have no say over other providers' lanes. Proven live: a provider with its own keys (separate from our admin keys; team-run for now) opened lanes for four rollups and paid an instant exit from one ([docs/LANES.md](docs/LANES.md)) |
| **AI-managed liquidity** (`AgentVault`, `agent.ts`, Wicketgate MCP server) | An AI agent spreads a vault's liquidity across the main pool and the lanes by fee yield and risk, each move ML-DSA-87 signed and checked on chain; an MCP server gives any AI assistant QoreChain's tools plus Wicketgate's (lanes, quotes, verdicts, vault) | The agent can only move money between recognised pools, under the owner's cap, never out of the vault ([docs/AGENT.md](docs/AGENT.md)) |
| **Keepers** (`packages/scripts/src/keeper.ts`) | Anyone, with no role, executes final withdrawals from the public feed, settles repaid advances, writes off unpaid ones and releases stake | Paid on chain: a fixed execution fee plus 10% of each advance's fee |
| **Equivocation slashing and pause** | Two ML-DSA-87 signatures by one watcher over different results for one batch take its stake; either admin can stop new exits, both are needed to resume | Signing two stories costs the stake; the brake cannot trap anyone's money |
| **WatcherRegistry** | Watchers stake QOR; joining needs a registered, possession-proven ML-DSA-87 key | Stake that backs every attestation; leaving waits out a delay |
| **Our own rollup `wicketgate-pay`** | A based, optimistic `qledger-v1` payment rollup created and operated by the team | Every batch anchored with the creator's ML-DSA-87 signature; settlement receipts anyone can verify |
| **Operator** (`packages/operator`) | Bonds as a submitter, batches the inbox, relays users' signed ledger transactions, pays withdrawals that back an instant exit and settles the advance | Batches on our rollup and on the organiser's own rollup |
| **Exit to another chain** | Forwards the pool's payout over IBC to the user's own address on Osmosis, Injective or the Cosmos Hub testnet; **one QoreX signature in the wallet** once an exit is paid (the receiver is derived from the user's own key, so only they control it) | Rollup to Osmosis in 88 s; channel re-checked live 23 Nov (acknowledged in 160 s) |
| **Sealed exit relay** (`packages/core/src/sealed-exit.ts`) | The wallet seals every instant-exit request in the browser with **ML-KEM-1024** (QoreSeal, hybrid with X25519, AES-256-GCM) to the exit operator's key **read from the chain's KEM registry**, checked against a pinned fingerprint and the operator's QoreSign-signed card; the envelope is bound to the chain, rollup and pool | The app, its queue (Upstash) and its hosts (Vercel) only ever hold the rollup id and ciphertext: no beneficiary, salt or amount. A relay that swaps in its own key is refused (`pnpm sealexit`). Plaintext requests are rejected |
| **Private notes** | Payment notes sealed with **ML-KEM-1024** (QoreSeal, hybrid with X25519) to the recipient's on-chain key, posted through `MemoBoard` | Only the recipient can open them |
| **Feed** | Public JSON per rollup: verdicts, exit proofs, the pool's state per batch, submission provenance | What the board and wallet read |

All six Protocol Builders requirements are shown live on the testnet:

| Requirement | Where to see it |
| --- | --- |
| ML-DSA-signed batches | Every `wicketgate-pay` batch carries the creator's ML-DSA-87 anchor (4,627-byte signature): `GET https://api-testnet.qore.host/qorechain/multilayer/v1/anchor/wicketgate-pay` |
| Withdrawal | Instant exits (1, 1, 2, 3, 5 and 50 QOR) and a normal withdrawal through `MsgExecuteWithdrawal`, all in [PROOF.md](PROOF.md) |
| Verified settlement receipt | **One for every batch**: [receipts/wicketgate-pay/](receipts/wicketgate-pay/index.json), 11 of 11 valid with all 6 checks each, refreshed every 30 minutes in the [public feed](https://github.com/timix648/wicketgate-feed/tree/main/receipts/wicketgate-pay). Rebuild them all with `npx tsx src/receipts-all.ts`, or check any receipt file against the chain with `npx tsx src/verify-receipt.ts <file>` |
| Watchtower | The watcher: it caught a wrong batch and its fraud proof landed **5 seconds** later; the submitter lost its **1,000 QOR** bond |
| ML-KEM data protection | **In the core user flow:** every instant-exit request is sealed in the browser to the operator's on-chain ML-KEM-1024 key, so the relay stores only ciphertext. Also sealed payment notes and sealed security reports ([PROOF.md](PROOF.md)) |
| Threat model | [THREAT_MODEL.md](THREAT_MODEL.md) |

---

## Results and proof

Every row is a measured result on the testnet. Hashes and how to check each one are in [PROOF.md](PROOF.md); the aggregate figures come from [docs/METRICS.md](docs/METRICS.md).

![Time until the money arrives for each instant exit, against the normal path: 36 s to 10 min instead of 60 min](docs/images/time-to-funds.svg)

| Result | Number | Compared with |
| --- | --- | --- |
| Instant exit, paid after its batch was submitted | **36 s** | 3,601 s for the same withdrawal the normal way |
| Rollup to Osmosis testnet, end to end | **88 s** | 3,600 s on testnet (7 days by default), and the normal path ends on QoreChain |
| Fraud proof after a wrong batch was submitted | **5 s** (heights 10,195,562 to 10,195,566) | The challenge window is 3,600 s |
| Bad submitter's bond | **1,000 QOR slashed**: 500 burned, 500 paid to our watcher | |
| Largest single instant exit | **50 QOR** | |
| Instant exit from a rollup run by another team | **2 QOR from `vigil-1`**, paid before its batch finalised | Nobody else offers exits on rollups they do not run |
| Batches re-executed on a fresh clone | **42 of 42 match**, across 3 rollups, one of them run by another team | |
| Settlement receipts | **154 of 158 batches** of `wicketgate-pay` have a published receipt passing all 6 checks (the other 4 are the newest, still being built, or the one bad batch); one changed nibble in a copy fails the check | |
| Contract tests | **125 tests in 12 suites**, including fuzz and invariant tests (the pool never loses, the vault conserves value) | |
| Classical signature checks in our contracts | **0** (QoreScan inventory) | Every authorisation goes through ML-DSA-87 |

### A real finding: the bad batch, caught and slashed

This is the first of our watchers' catches on another team's rollup; there are now **25 of the 41** fraud proofs upheld on other teams' rollups, every one listed with its transaction on [/fraud](https://wicketgate-psi.vercel.app/fraud). Here is how the first one happened.

**Live, on another team's rollup, with nobody at the keyboard (21 November).** LedgerPump, another Build Before Q-Day entry in Protocol Builders, ran its own fraud demo on its rollup `ledgerpump`: an "attacker" account it controls bonded 1,000 QOR and posted batch 2 with the first byte of the state root flipped. **Twelve seconds later Wicketgate 1 challenged it**, unprompted. Wicketgate 1 watches every `qledger-v1` rollup on the chain, and it got there before LedgerPump's own watchtower and before anyone else: its challenge is the only one on chain. The chain upheld the fraud proof: batch 2 rejected, the **1,000 QOR bond slashed**, 500 QOR burned and **500 QOR paid to Wicketgate 1** as the challenger reward, for a 0.18 QOR fee. LedgerPump's own [testnet log](https://github.com/lahdlahd/ledgerpump/blob/main/docs/TESTNET_LOG.md) records it as "rejected 12 seconds later" by "an independent challenger on the network": that challenger is Wicketgate 1. The first anyone on our team heard of it was Wicketgate 1's Telegram alert. Forged batch: [9DF2AFEB…3B62](https://explore.qore.network/tx/9DF2AFEB1A24EBBCE80B3CF7DA164DFB712C4CC2B35E0AB56117EB57CB193B62); challenge: [C93AB320…A660](https://explore.qore.network/tx/C93AB320110D41FFB5FC448195B05A5CD4803223FD0CB3C8224E4B7B3BFFA660).

Before that we staged the same catch ourselves. On 16 November a second submitter (our ADMIN_B account, playing the attacker) bonded 1,000 QOR and submitted batch 2 of `wicketgate-pay` with one byte of its state root flipped. No watcher attested it, so the pool would not pay against it. Watcher Wicketgate 2 rebuilt the batch, built the fraud proof with the RDK, checked it locally and sent it. The chain re-executed the batch, rejected it, rolled the inbox back and slashed the whole bond. This is the explorer's own view of that transaction:

![QoreChain testnet explorer: MsgChallengeBatch on wicketgate-pay batch 2, success; 500 QOR paid from the RDK module to watcher Wicketgate 2 and 500 QOR burned](docs/images/fraud-proof-explorer.png)

Our operator then re-batched the rolled-back entry honestly. The full sequence with heights and times is in [deployments/demo-timeline.json](deployments/demo-timeline.json).

### A bug we found in our own design, and fixed the same day

While moving to pool v2 we noticed that watchers were attesting batches that had already finalised. That would have let a withdrawal the chain had already paid be advanced a second time. The pool's providers would stay whole, but the confirming watchers would be slashed for a payout that was never their fault. We fixed it on two layers: watchers only attest batches still inside their challenge window, and the pool refuses an advance when the exit address already holds the withdrawal (`AlreadyPaid`). Dust sent there by a griefer does not block an exit. The tests are `test_no_advance_for_a_withdrawal_already_paid` and `test_dust_at_exit_address_does_not_block_the_exit`.

---

## How it works

```mermaid
flowchart LR
  U[User on the rollup] -- "signed withdrawal to an exit address" --> IN[(Rollup inbox<br/>on QoreChain)]
  OP[Operator] -- "batch + ML-DSA-87 anchor" --> RDK[x/rdk on QoreChain]
  IN --> OP
  IN --> W1[Wicketgate 1]
  IN --> W2[Wicketgate 2]
  RDK --> W1
  RDK --> W2
  W1 -- "attest: ML-DSA-87 signature" --> POOL[ExitPool<br/>EVM contract]
  W2 -- "attest: ML-DSA-87 signature" --> POOL
  POOL -- "pqcVerify / pqcKeyStatus" --> PQ[QoreChain PQC precompiles]
  POOL -- "pays now, minus 0.3%" --> U
  POOL -. "locks stake at the advance" .-> REG[WatcherRegistry]
  RDK -- "after finalisation: withdrawal paid to the exit address" --> EX[Exit address]
  EX -- "settle: swept back to the pool" --> POOL
  W1 -. "wrong batch: fraud proof" .-> RDK
  U -. "optional: IBC to Osmosis" .-> OSMO[Osmosis testnet]
```

One instant exit, step by step:

1. The user's wallet picks a random salt and computes an **exit address**: the CREATE2 address of a tiny contract the pool would deploy for `(beneficiary, salt)`. Nothing exists there yet.
2. The user signs a ledger withdrawal to that address (its `qor1` form) and it is posted to the rollup's inbox.
3. The operator batches it and anchors the batch with the creator's ML-DSA-87 key.
4. Each watcher reads the inbox entries back from block history, checks them against the chain's inbox accumulator, and re-executes the batch with the RDK's `qledger-v1` executor. If the state root and withdrawals root match, it builds an EVM-friendly **exit tree** over the batch's withdrawals and signs `(chain id, pool, rollup, batch, state root, withdrawals root, exit root)` with its ML-DSA-87 key.
5. `ExitPool.attest` verifies the signature through the `pqcVerify` precompile against the key `pqcKeyStatus` reports, with proof of possession required. With two matching attestations the batch is confirmed. A watcher that signs different facts marks the batch contested.
6. `ExitPool.instantExit` checks the withdrawal's Merkle proof against the confirmed exit root, refuses if the exit address already holds the withdrawal, locks the confirming watchers' stake to cover the amount, and pays the user at once.
7. When the batch is final, anyone executes the chain's withdrawal to the exit address. The pool deploys the exit contract at that address and sweeps the funds back (`settle`). 70% of the fee stays with liquidity providers and 30% goes to the confirming watchers.
8. If the exit address is never funded (the batch was wrong and rejected), `markDefault` repays the pool from the confirming watchers' locked stake. If funds arrive later anyway, the watchers are refunded.

Accounts are **eth-native**: one secp256k1 key works on both the EVM and the native lane, and its ML-DSA-87 key is derived from the recovery phrase, not from the classical key. A leaked classical key therefore reveals nothing about the post-quantum key.

---

## For judges

**Five minutes, no account:**

Compiler settings, for anyone rebuilding the contracts: solc 0.8.24, optimizer on with 200 runs, EVM version `paris` ([contracts/foundry.toml](contracts/foundry.toml)).


| Step | Command (from a fresh clone, after `pnpm install`) | Time | What you should see |
| --- | --- | --- | --- |
| 1 | `cd packages/scripts && npx tsx src/receipt.ts wicketgate-pay 3` | about 12 s | Six PASS lines, then a tampered receipt with `valid=false` |
| 2 | `npx tsx src/state.ts` | about 15 s | The live pool: assets, watcher stakes, confirmed batches and advances |
| 3 | `npx tsx src/probe-replay.ts wicketgate-pay` | about 15 s | Every batch of our rollup rebuilt from chain data with matching roots |
| 4 | `npx tsx src/probe-pqcverify.ts` | about 5 s | The testnet's ML-DSA-87 precompile accepting a real signature and rejecting a changed byte |
| 5 | `cd ../watcher && npx tsx src/cli.ts --mode observe --rollup all --once --feed ./feed` | about 100 s | All rollups on QoreChain re-executed, every batch `match` |
| 6 | `cd ../../contracts && git submodule update --init && forge test` | about 40 s | 40 tests and 4 invariants pass (2 of the tests cover the Q-Day demo twin) (needs [Foundry](https://getfoundry.sh)) |
| 7 | `forge build && cd ../packages/scripts && npx tsx src/verify-bytecode.ts` | about 30 s | The deployed contracts' runtime code matches this source byte for byte (the explorer has no source verification); the PQC precompile addresses are in the code |
| 8 | `npx tsx src/redteam.ts` (in `packages/scripts`) | about 10 s | 18 attacks against the live pool, each `REFUSED` by its named check, and 3 honest controls `ACCEPTED` at the same blocks |
| 9 | `npx tsx src/metrics.ts` | about 40 s | Every headline number on this page, recomputed from chain data |
| 10 | `npx tsx src/qday-crack.ts qor1wx8dg096gw9e6uy4u4nc0vc44dpnjq7vlc88v0` | about 50 s | Wicketgate 4's private key recovered from its on-chain public key (the 40-bit key is the only simulated part); the evidence of what it could and could not do is in [docs/QDAY.md](docs/QDAY.md) |
| 11 | `npx tsx src/receipts-all.ts` | about 2 min | A settlement receipt for every batch of our rollup, each re-read from the chain, all valid |

**Evidence:**

- [PROOF.md](PROOF.md): every claim with its transaction hash and date.
- **Explorer links:** explore.qore.network opens on mainnet. Press **Testnet** at the top right once (it is remembered), then the links open. EVM transactions (`0x…`) cannot be looked up there; read them with `eth_getTransactionReceipt` on `https://evm-testnet.qore.host`.
- [deployments/diana.json](deployments/diana.json): the live addresses; earlier versions are in `deployments/diana-v1.json`, `deployments/diana-v2.0.json` and `deployments/diana-v2.1.json`.
- [receipts/](receipts/): a verified settlement receipt.
- [cbom/wicketgate.cdx.json](cbom/wicketgate.cdx.json): the QoreScan cryptographic inventory.
- The public watcher feed: `https://raw.githubusercontent.com/timix648/wicketgate-feed/main/index.json`.
- CI on every push: contract tests, invariant tests, TypeScript checks, and a QoreScan scan that fails if a contract verifies a classical signature.

**Live addresses:** every contract and account is in one table, [Contracts and accounts on diana](#contracts-and-accounts-on-diana), and in [deployments/diana.json](deployments/diana.json).

**Q-Day Drill:** our drill account is watcher Wicketgate 3 (`0xAC82Ffe5610f14d09eF451E5c71254Be9164cc88`), registered with the two v2.1 contracts above. It holds 50 QOR of stake there; the v2.1 pool held 400 QOR on drill day. Its classical key alone can sign nothing our contracts accept, and it cannot open an EVM window. A monitor logs its balance, sequence, window and stake every minute (see [THREAT_MODEL.md](THREAT_MODEL.md)).

**Commits that show the work:** the first on-chain attestation and confirmation (`f839e72`), our own rollup and the fraud demo (`56c171f`), the verified receipt (`773232c`), the exit to Osmosis (`b554c81`), and pool v2.1 with the double-payment fix (`e86476b`).

---

## Install and run everything

### Prerequisites

| Tool | Version | Used for |
| --- | --- | --- |
| Node.js | 22 or newer | everything in TypeScript |
| pnpm | 9.15 | the workspace |
| Foundry | 1.9.0 | contracts and tests |
| Docker | any recent | optional, the watcher image |

### Install

```bash
git clone https://github.com/timix648/wicketgate && cd wicketgate
pnpm install
git submodule update --init          # forge-std, for the contract tests
cd contracts && forge build && cd ..
```

### Accounts (only for actions that write to the chain)

Reading needs nothing. To deploy, attest, batch or exit you need funded testnet accounts:

```bash
cd packages/scripts
pnpm keys:new        # creates five testnet accounts in ~/.wicketgate/keys.env (mode 600) and prints their addresses only
```

Fund `ADMIN_A` from the faucet at https://dashboard.qorechain.io/faucet (100 QOR per address per day), then:

```bash
pnpm fund            # sends QOR to the other roles and registers every role's ML-DSA-87 key with proof of possession
pnpm status          # balances and key status
```

Never fund these accounts on mainnet, and never commit `~/.wicketgate/`.

### Commands

All from `packages/scripts` unless noted. Each one prints the transaction hashes it sends.

| Command | What it does |
| --- | --- |
| `pnpm deploy [rollup] [liquidityQOR]` | Deploys WatcherRegistry and ExitPool (keeps Directory and MemoBoard), wires them with both admins' ML-DSA-87 signatures, opens a lane, seeds liquidity |
| `pnpm lane <rollup> [windowSecs] [graceSecs] [feeBps] [quorum] [lockQOR]` | Opens or changes a pool lane (two ML-DSA-87 admin signatures) |
| `pnpm join W1=50 W2=100` | Watchers join the registry with stake |
| `npx tsx src/onboard-watcher.ts <NAME> [stake]` | Anyone becomes a watcher with their own key: registers its ML-DSA-87 key and joins with stake ([docs/WATCHERS.md](docs/WATCHERS.md)) |
| `pnpm stake W1=40` | Watchers add stake |
| `pnpm leave W1 [--finish]` | Ask to leave; `--finish` collects the stake after the delay |
| `pnpm launch [rollup]` | Creates our rollup (10,000 QOR stake, 1% burned), bonds the submitter, opens its lane |
| `pnpm seed [rollup] [exitQOR]` | Deposits into the rollup, posts a transfer and a withdrawal to a fresh exit address |
| `pnpm preview [rollup]` | Shows what the next batch would do, without sending anything |
| `pnpm exit` | Takes the instant exit for every saved withdrawal whose batch is confirmed (dry-runs the call first) |
| `pnpm exit:chain [QOR] [channel] [prefix]` | The whole flow, timed: withdraw, instant exit, IBC to the user's own address on another chain |
| `pnpm withdraw` | The normal path: executes a finalised withdrawal and sweeps the exit address to its owner |
| `pnpm receipt [rollup] [batch]` | Builds and verifies a settlement receipt, saves it under `receipts/` |
| `pnpm memo [rollup] ["text"]` | Registers an ML-KEM-1024 key, seals a payment note and posts it through MemoBoard |
| `pnpm bad [rollup]` | Fraud demo: a second submitter posts a batch with a wrong state root (stop the honest operator first) |
| `pnpm lp <QOR>` / `pnpm lp:withdraw` | Add or remove pool liquidity |
| `pnpm state` | Reads the pool and the registry |
| `npx tsx src/verify-bytecode.ts` | Proves the deployed contracts are this source (needs `forge build`) |
| `pnpm probe:ibc [channel] [prefix] [uqor]` | Checks that a relayer is carrying IBC packets |
| `pnpm drill:proof` / `pnpm drill:monitor` | The Q-Day Drill proof transaction, and the minute-by-minute monitor |
| `pnpm sealexit` | Seals an exit request to the operator through the chain's KEM registry and its card, opens it with the operator's key, and shows a swapped key is refused |
| `npx tsx src/disclose.ts "report"` | Seals a security report to our ML-KEM-1024 key (see [SECURITY.md](SECURITY.md)) |

Services:

```bash
cd packages/watcher  && npx tsx src/cli.ts --mode challenge --as W1 --rollup all --interval 10 --feed ~/.wicketgate/feed-w1
cd packages/operator && npx tsx src/cli.ts --rollup wicketgate-pay --interval 10 [--bond 1000]
ops/start.sh         # starts every service that is not running, each in its own tmux session; never stops anything
```

Watcher modes: `observe` (verdicts only, no key), `attest` (also signs and sends attestations), `challenge` (also sends fraud proofs).

---

## Integrations

- **CI** ([.github/workflows/ci.yml](.github/workflows/ci.yml)): contract and invariant tests with Foundry, TypeScript type checks and core tests (one test reads the live ExitPool), and a QoreScan CBOM that fails the build if a contract verifies a classical signature.
- **QoreChain MCP server:** the watcher calls the MCP `get_pq_status` tool in-process to verify the ML-DSA-87 layer of every batch submission. To give a coding assistant the same read access:
  ```json
  { "mcpServers": { "qorechain": { "command": "npx", "args": ["-y", "@qorechain/mcp"] } } }
  ```
- **Docker:** the [Dockerfile](Dockerfile) packages the watcher.
- **Public feed:** `packages/watcher/publish-feed.sh` pushes the watcher's JSON to a public repository every minute.

Kits used and what for:

| Kit | Used for |
| --- | --- |
| `@qorechain/rdk` 0.9.0 (npm's latest on 28 Nov; the 0.9.1 reader fix is on GitHub only, and our own readers handle every wrapper it covers, fuzz-tested) | Ledger execution, batch planning, fraud proofs, withdrawal proofs, receipts, all rollup messages |
| `@qorechain/sdk` 0.14.0 | Eth-native accounts, hybrid signing, EVM windows, key registration with proof of possession |
| `@qorechain/pqc` 0.2.3 | ML-DSA-87 signatures for attestations and admin actions |
| `@qorechain/qoreseal` 0.1.0 | ML-KEM-1024 sealed exit requests (browser and operator), sealed notes, recipient cards |
| `@qorechain/qoresign` 0.2.0 | Signing recipient cards |
| `@qorechain/mcp` 0.1.0 | Post-quantum provenance of batch submissions |
| `@qorechain/qorescan` 0.1.0 | The cryptographic inventory in CI |

---

## Repository map

| Path | What is there |
| --- | --- |
| `contracts/src/ExitPool.sol` | The pool: attestations, instant exits, settlement, defaults, liquidity |
| `contracts/src/WatcherRegistry.sol` | Watcher stake |
| `contracts/src/ExitAddress.sol` | The per-withdrawal contract deployed with CREATE2, live since 16 Nov ([933913e](https://github.com/timix648/wicketgate/commit/933913e)) |
| `contracts/src/lib/PQGuard.sol` | ML-DSA-87 checks through the `pqcVerify` and `pqcKeyStatus` precompiles, failing closed |
| `contracts/src/lib/DualAdmin.sol` | Admin actions authorised by two ML-DSA-87 signatures |
| `contracts/src/Directory.sol`, `MemoBoard.sol` | Ledger-account directory and sealed payment notes |
| `contracts/test/` | Unit, fuzz and invariant tests, with a mock of the precompiles |
| `packages/core/` | Shared chain helpers, the exit tree (with tests against the live contract) and the ABIs |
| `packages/watcher/` | The watcher, its CLI and the feed publisher |
| `packages/operator/` | The batcher, relay worker and withdrawal keeper |
| `packages/scripts/` | Probes, deployment and demo scripts |
| `packages/scripts/src/metrics.ts`, `redteam.ts` | The numbers recomputed from chain data, and 18 attacks replayed against the live contracts |
| `contracts/demo/ClassicalTwin.sol`, `packages/scripts/src/qday-*.ts` | The Q-Day simulation: a deliberately vulnerable `ecrecover` twin of the pool, the key cracker, the victim's routine window and the attack |
| `docs/WATCHERS.md` | How anyone runs a watcher, from no-key observing to signing with stake |
| `docs/METRICS.md`, `docs/REDTEAM.md`, `docs/QDAY.md` | Their latest output (raw data in `docs/metrics.json`, `docs/redteam.json`, `docs/qday.json`) |
| `deployments/` | Live and earlier addresses, and the demo timeline |
| `receipts/`, `cbom/`, `cards/` | A verified receipt, the QoreScan inventory, a signed recipient card |
| `ops/start.sh` | Starts the services |
| `PROOF.md`, `THREAT_MODEL.md`, `LIMITS.md`, `AI_USAGE.md`, `SECURITY.md` | Evidence, threat model, limits, how AI was used, sealed vulnerability reports |

---

## Troubleshooting

Real problems we met while building, and their fixes:

| Symptom | Cause | Fix |
| --- | --- | --- |
| An explorer link says "Transaction not found" | The explorer opens on mainnet | Press **Testnet** at the top right once |
| QoreX says the chain `qorechain-diana` does not match the active network | A new QoreX wallet starts on mainnet, and a site cannot switch it | In QoreX, tap the version number at the bottom seven times (Developer mode), then **Switch to testnet (diana)** |
| An explorer search for a `0x…` hash fails | The explorer only knows native (Cosmos) hashes | Use `eth_getTransactionReceipt` on `https://evm-testnet.qore.host` |
| `forge test` cannot find `forge-std` | The submodule was not fetched | `git submodule update --init` |
| `account sequence mismatch` | Two processes signing for the same account at once | Fixed in `packages/core/src/chain.ts`: re-read the sequence and retry |
| An attestation reverts with gas used near its limit | Gas was estimated before another watcher's vote landed, then this vote did the heavier confirm-and-lock | Attestations use a fixed gas limit |
| `Address "0x...0A01" is invalid` (viem) or a checksum error (Solidity) | Mixed-case precompile addresses | Use the lower-case `0x…0a01` and `0x…0a02` |
| A call to a precompile "succeeds" with empty data | The precompile is inactive (mainnet) | `PQGuard` uses typed calls, which revert on empty data, so everything fails closed |
| `empty address string is not allowed` when registering an ML-KEM key | QoreSeal's builder returns pre-encoded bytes; the eth-native signer encodes from an object | Send `/qorechain.pqc.v1.MsgRegisterKEMKey` as `{ sender, algorithmId: 2, publicKey }` |
| A rollup message fails to encode | The SDK registry predates the v3.2.8 rollup messages | `sendNative` switches to the RDK's registry for `/qorechain.rdk.*` messages |
| `403` from the public REST endpoint in a script | Some default HTTP agents are blocked | Send an explicit `User-Agent` |
| No KEM, post or deposit message type in your wallet | QoreX may not know the newest messages | UNCONFIRMED for each wallet build: test it first; scripts do the same steps |

---

## Limits and honest notes

- **Testnet only.** The `pqcVerify` and `pqcKeyStatus` precompiles are inactive on QoreChain mainnet, so the contracts fail closed there.
- **Audited by QCAI, QoreChain's AI auditor, not by a human firm.** Two stages (26 and 27 Nov): ExitPool **78/100, QUANTUM-SAFE**, AgentVault 82/100, LaneHub 75/100. Every finding of both stages is answered in [docs/AUDIT.md](docs/AUDIT.md), with the eight reports in [docs/audit/](docs/audit/); two minor ones are valid (a missing event, an agent-bounded loop) and are documented for the next contract version. Plus tests, invariants, fuzzers, live probes and the QoreScan inventory.
- **Toy economics.** Stake per watcher, the fee curve (0.3% rising to at most 3%), the caps, the keeper fee and the quorum of 2 are chosen to show the flows, not tuned for real value.
- **The pool cannot read rollup state.** The EVM cannot see `x/rdk`, so the pool learns a batch was wrong only when an advanced exit address is not funded in time. The submitter is still slashed by the chain's fraud proof.
- **Withdrawals to 32-byte addresses** cannot be exited instantly; they take the normal path.
- **The rollup account's key lives in the browser.** QoreX signs QoreChain transactions (deposits included, since 0.4.6), but not the rollup's own transactions: transfers and withdrawals inside a `qledger-v1` rollup are signed by the rollup account's key, which QoreX does not hold. So the wallet makes that key in the browser from 32 random bytes, keeps it encrypted with the user's passphrase (the unlocked copy is a non-extractable key that never leaves the tab), never sends it anywhere, and has the user download a backup. The QoreX key itself is never touched. With QoreX 0.4.5 a second key, the deposit key, holds a deposit for the seconds between QoreX's transfer and the deposit, and returns the unspent fee buffer (tested: it ends at 0 QOR); with 0.4.6 it is not used at all.
- **Pre-confirmations serve only rollups that will be batched** (ours, or live ones, at most 4 QOR outstanding on a rollup we do not batch), with a 2 QOR cap per exit set in the contract; other rollups and larger exits use the batch-confirmed pools. Our three pre-confirmers run on one server today; anyone can add theirs with the join script.
- **The team runs the operator and relay.** Neither can alter a user's transaction (it is signed by the user's ledger key), and anyone may post to a based rollup directly, but the convenience path depends on our server.
- **Notes hide content only:** who paid whom, how much and when stay public.
- **Under heavy load, exits take about a minute, not 10 seconds.** QoreChain's public API limits each server's requests; the pre-confirmers now read new entries from the chain's websocket instead, but a few reads still go through the API. 40 simultaneous exits were all paid within 95 s ([docs/STRESS3.md](docs/STRESS3.md)).
- **An exit that is not paid instantly waits out the normal window.** The collector pays it to its owner once its batch is final (about an hour on testnet), not before.
- **The team's services never call the website.** Its host challenges automated traffic, so the services read the same queue store the website writes to, directly.

More in [LIMITS.md](LIMITS.md).

---

## What we learned about QoreChain's tools

Notes for the QoreChain team, from two weeks of building on v3.2.8:

- **`fetchQledgerEntries` and `executeQledger` are excellent.** Rebuilding a rollup from main-chain data alone, checked against the inbox accumulator, took a few dozen lines. That is what makes an independent watcher possible at all.
- **The docs' honesty helped.** Dated "checked on" notes and plain statements of what is not live saved us days.
- **The explorer:** a testnet link would help (it only remembers the network in a cookie), and so would looking up EVM transactions by their Ethereum hash.
- **The SDK's default registry** does not include the v3.2.8 rollup messages (`MsgDepositToRollup`, `MsgPostRollupData`, `MsgBondRollupSubmitter`); the RDK's registry does.
- **The RDK transaction client** expects a cosmjs signer, so eth-native accounts (one key on both lanes) need the SDK's `EthNativeSigner` and the message builders instead.
- **QoreSeal's `buildRegisterKemKeyMessage`** returns pre-encoded bytes, which the eth-native signer cannot embed; an object form would make it work everywhere.
- **The MCP server is useful inside programs too**, not only for assistants: we call `get_pq_status` directly from the watcher.
- **EVM gas is billed at no less than half the gas limit.** Our attestations used 340,000 to 426,000 gas but were billed 600,000 because we sent a 1,200,000 limit; a tight limit cut the cost of a vote by about a third. Worth a line in the EVM docs.
- **`ecrecover` is window-gated for post-quantum accounts (v3.2.8), and that is a strong default.** We measured both sides on chain: with the account's window closed, a stolen classical key fails `ecrecover` and our classical twin pool could not be touched; with a routine window open that admits the contract, the same stolen key drained it. Contracts that hold value on QoreChain should check ML-DSA-87 themselves, through `pqcVerify`, rather than rely on windows being closed; a short note saying so next to the window reference would help builders.
- **Cross-VM calls from a wallet work, with three surprises** (found opening lanes from QoreX on 1 Dec). `MsgCrossVMCall` with an empty `sourceVm` is rejected ("unsupported VM type") and `sourceVm: "evm"` too ("source and target VM must differ"), although the SDK documents the field as ignored; `"cosmwasm"` is accepted. Funds cannot travel with a call into the EVM ("the evm lane cannot transfer funds; send them separately"). And **events emitted inside a cross-VM call do not appear in `eth_getLogs`**: our LaneHub v2 had two lanes opened from QoreX and zero logs, so we read lanes from contract state instead.
- **QoreX's message signing is the right design.** `signArbitrary` returns an ML-DSA-87 signature over `qorechain-msg-v1|<chain id>|` plus the message, so a signature for one chain or purpose cannot be replayed as another; `pqcVerify` accepts it once the contract adds the same prefix.
- **The MCP tools have no timeout.** A `get_pq_status` call whose connection stalled hung one of our watchers' checks for 25 minutes; we now give it 15 seconds. An `AbortSignal` option would help programs that call the tools directly.
- **A read-only precompile for RDK batch status** (status, state root, finalisation height) would let EVM contracts like ours react to a rejected batch at once, instead of waiting for an unpaid exit to fall due.

---

## Credits and licence

- Team: @timix648 and @da-b0s. How AI was used is in [AI_USAGE.md](AI_USAGE.md).
- Built on the QoreChain kits listed above, [viem](https://viem.sh), [Foundry](https://getfoundry.sh) with [forge-std](https://github.com/foundry-rs/forge-std), and cosmjs.
- QoreChain's own [`@qorechain/mcp`](https://www.npmjs.com/package/@qorechain/mcp) server, extended with Wicketgate's tools (with the [Model Context Protocol SDK](https://www.npmjs.com/package/@modelcontextprotocol/sdk) and [zod](https://zod.dev)); [`@qorechain/qoreseal`](https://www.npmjs.com/package/@qorechain/qoreseal) for sealed exit requests and sealed alerts, in the browser and on the server; [`@qorechain/pqc`](https://www.npmjs.com/package/@qorechain/pqc) for ML-DSA-87 alert signatures.
- QoreChain's own QCAI auditor for the contract audits in [docs/AUDIT.md](docs/AUDIT.md).
- [SDIQT](https://sdiqt.xyz)'s public API, shown for information only on `sdiqt-1` batch pages (never used for a verdict or payout).
- IBC transfers relayed by the QoreChain testnet's relayer.

### Built with (web app, `apps/web`)

| Library | Used for |
| --- | --- |
| [Next.js](https://nextjs.org) 15 and [React](https://react.dev) 19 | The app, its pages and the relay and exit-relay API routes |
| [`@qorechain/qorex-rainbowkit`](https://www.npmjs.com/package/@qorechain/qorex-rainbowkit), [RainbowKit](https://rainbowkit.com) and [wagmi](https://wagmi.sh) | Connecting the QoreX wallet |
| [`@qorechain/qorex-types`](https://www.npmjs.com/package/@qorechain/qorex-types) | `window.qorex.native.signAndBroadcast` for the deposit |
| [`@qorechain/rdk`](https://www.npmjs.com/package/@qorechain/rdk) | The browser rollup key, signing transfers and withdrawals, checking relayed transactions, verifying settlement receipts |
| [viem](https://viem.sh) | Contract reads and event scans on the EVM lane |
| [`@qorechain/sdk`](https://www.npmjs.com/package/@qorechain/sdk) | Encoding QoreChain AMM swaps (`MsgSwapExactIn`) for exits into tokens |
| [`@qorechain/qoreseal`](https://www.npmjs.com/package/@qorechain/qoreseal) | Sealing each exit request in the browser to the operator's ML-KEM-1024 key |
| [`cosmjs-types`](https://www.npmjs.com/package/cosmjs-types) | Encoding IBC transfers and QoreX pay-link payments |
| [TanStack Query](https://tanstack.com/query) | Fetching and refreshing the feed and chain data |
| [Upstash Redis](https://upstash.com) | Storage for the relay and exit-relay queues |
| [Playwright](https://playwright.dev) and [`@qorechain/qorex-wallet-mock`](https://www.npmjs.com/package/@qorechain/qorex-wallet-mock) | The end-to-end tests in CI |
| [Inter](https://rsms.me/inter/) and [JetBrains Mono](https://www.jetbrains.com/lp/mono/) | Fonts |

No UI template or component kit was used; the board's styles are written for this project.

Licensed under Apache-2.0. See [LICENSE](LICENSE).
