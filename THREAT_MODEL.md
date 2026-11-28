# Wicketgate threat model

What Wicketgate protects, who might attack it, what they can do, and why the damage is bounded. It describes the code in this repository as deployed on the `qorechain-diana` testnet (addresses in [deployments/diana.json](deployments/diana.json)).

**Tested, not just argued.** 18 of the attacks below are replayed against the live contracts by `npx tsx packages/scripts/src/redteam.ts`, each against the pool's real state at the block of a real exit, with honest controls at the same blocks. The latest run is in [docs/REDTEAM.md](docs/REDTEAM.md): 18 of 18 refused, each by the check meant for it.

## What is at stake

| Asset | Where it lives |
| --- | --- |
| Liquidity providers' QOR | `ExitPool` balance (about 400 QOR on 16 Nov) |
| Watchers' stake | `WatcherRegistry` balance (740 QOR on 16 Nov: W1 190, W2 500, W3 50) |
| Users' rollup funds | the rollup's deposit pool, under the chain's own `x/rdk` rules |
| Users' withdrawals in flight | exit addresses, until swept to the pool or to the beneficiary |
| Admin settings | lanes (window, grace, fee, quorum, stake per watcher) and registry parameters |

## Assumptions

- The QoreChain testnet's consensus, the `x/rdk` module (re-execution of fraud proofs, withdrawal payouts) and the `pqcVerify` / `pqcKeyStatus` precompiles behave as documented. Bugs in them are out of scope. We do not just assume the verify precompile is correct: `pnpm pqcfuzz` throws 18 adversarial vectors at `pqcVerify` on chain (forged, malleated, truncated and trailing-byte signatures, wrong key, wrong message, and hand-crafted malformed calldata with lying length fields and out-of-bounds offsets) and confirms it returns true only for a genuine ML-DSA-87 signature.
- ML-DSA-87 (FIPS 204) is not broken. secp256k1 **may** be: that is the point of the Q-Day Drill.
- At least one honest watcher is online for each rollup (the "honest minority" assumption every optimistic rollup makes). Section 4 says what happens if not.
- Each account's post-quantum key is derived from its recovery phrase (`deriveUnifiedAccount`), not from its classical key. Knowing the classical private key gives no information about the post-quantum key.

## 1. An attacker who holds an account's classical (ECDSA) key

This is the Q-Day Drill scenario. The drill account is watcher W3 (`0xAC82Ffe5610f14d09eF451E5c71254Be9164cc88`).

| Attempt | Result | Why |
| --- | --- | --- |
| Native transfer of the account's QOR | Refused by the chain | Every native transaction must also carry an ML-DSA-87 signature from the registered key |
| Open an EVM authorisation window | Refused by the chain | Opening a window is a native message and needs the same hybrid signature |
| EVM transfer or contract call | Refused by the chain | No window is open: every Wicketgate account closes its window straight after use |
| Token approvals, permits | Refused by the chain | Same: no window. From v3.2.8 a contract-verified signature also needs the verifying contract inside the window |
| `WatcherRegistry.requestLeave` / `leave` (take the stake) | Refused | Needs an EVM transaction from the watcher itself, so a window |
| `ExitPool.attest` as the watcher | Refused | Needs an ML-DSA-87 signature over the batch facts, checked on chain against the key the chain holds |
| Admin functions (`setPool`, `setParams`, `setLane`) | Refused | Need ML-DSA-87 signatures from **both** admin accounts; `msg.sender` authorises nothing |
| `ExitPool.withdraw` (provider funds) | Refused | Needs pool shares; the drill account holds none |

**For the drill:** W3 holds 50 QOR of stake in the registry; no Wicketgate service uses W3, so its window stays closed; the drill-proof transaction is a native, hybrid-signed deposit into our rollup, so it needs no window either; and a monitor records W3's balance, sequence, window and stake every minute and alerts the team on any change we did not make. Its log is published after the drill.

The worst a stolen classical key can do while a window **is** open is what that window allows. Wicketgate opens windows scoped to the one contract it calls, for one to a few transactions, for at most a few hundred blocks, with a value cap of gas plus the exact value being sent, and closes them in a `finally` block.

## 2. A submitter publishes a wrong batch

- Every watcher re-executes the batch from inbox entries read back from block history and checked against the chain's own inbox accumulator. It does not trust the submitter or any node's state root.
- A watcher whose roots differ does not attest, so the batch is never confirmed and **the pool advances nothing against it**.
- In `challenge` mode the watcher builds the fraud proof with the RDK, checks it locally with `checkQledgerFraud`, and sends `MsgChallengeBatch`. The chain re-executes the batch: on an upheld challenge it rejects the batch and every batch built on it, rolls the inbox back, and slashes the submitter's **whole** bond, half burned, half to the challenger.
- The watcher never builds its own state on top of a batch that failed re-execution.

## 3. Watchers lie

| Case | What happens | Bound |
| --- | --- | --- |
| A quorum of watchers attests a wrong batch and users exit against it | The pool pays the exits; the batch is later rejected, so the exit addresses are never funded | `markDefault` after the due time repays the pool from the confirming watchers' locked stake. **Advances against a batch never exceed the stake locked behind it**, so providers are made whole even if every confirming watcher colluded |
| One watcher attests different facts from the others | The batch is marked **contested**; no more advances against it | One honest staked watcher is enough to stop the pool paying on a disputed batch |
| One watcher signs two different results for the same batch (equivocation), on chain or off | Pool v3.1: anyone can submit both signed messages to `reportEquivocation`; both are verified with ML-DSA-87 on chain against the watcher's current key; its free stake is taken (half to the reporter), it is removed, and the batch is contested | Signing two stories costs the stake; open advances keep their locked stake behind them |
| A wrong batch is hidden from watchers by wrapping its rollup posts in authz `MsgExec` (seen on 19 Nov, `wicketgate-pay` batch 12) | Our watchers and operator unwrap such posts before re-executing, and compare the withdrawals root as well as the state root | A watcher built on RDK 0.9.0 alone stays blind to such a batch. Reported to QoreChain, and fixed upstream in RDK 0.9.1 (19 Nov; on GitHub, not yet on npm) |
| A watcher attests facts that disagree, to grief the pool | Fast exits on that batch stop | Liveness only: no funds move. Users fall back to the normal withdrawal and `sweepToBeneficiary` |
| A watcher replays an attestation for another batch, rollup, pool or network | Refused | The signed message binds chain id, pool address, rollup key, batch index and all three roots |
| A watcher rotates its post-quantum key | Old signatures stop verifying | The contract reads the current key when it verifies; past confirmations are stored as results, not signatures |
| A watcher leaves to escape a pending default | Refused | Leaving takes effect after a delay and only when none of its stake is locked |

## 4. Nobody watches

If no honest watcher is running, a wrong batch can finalise and the chain will pay its false withdrawals. This is the base risk of every optimistic rollup; Wicketgate exists to reduce it, not to remove it. What it adds is visibility: the board shows how many independent watchers verified each batch, and anyone can run a watcher in observe mode with one command and no key.

**Watchers that are all blind at once.** Running many watchers does not help if they share one blind spot. On 19 November the RDK's entry fetcher could not see a post wrapped in an authz `MsgExec`, so every watcher built on it was blind to `wicketgate-pay` batch 12 and it finalised unchallenged. Wicketgate now runs two independent readers: W1 and W2 use the RDK fetcher with wrapped posts hoisted from any field and depth, and W5 uses `independent-entries.ts`, which never looks for a message type: it keeps whichever byte string in the transaction (any string, any protobuf field inside it) has the sha256 the chain committed to in its `rdk_data_posted` event. Both check the full range against the chain's inbox accumulator, so neither can accept a wrong entry. A wrapper the node cannot decode to JSON still defeats the first reader but not the second (tests in `packages/core/test/entries.test.ts`; live: `pnpm blind`).

**A post made by a group proposal executed later.** The same blind spot in another shape: an x/group proposal carrying a `MsgPostRollupData` is submitted in one transaction and executed in a later one (group `MsgExec`, or a `MsgVote` that executes it), so the chain emits the post's event in the later transaction while the bytes sit in the first. RDK 0.9.1 reads the submitting transaction back; we found on 26 Nov that our two readers did not, and fixed both (`group-proposals.ts`: the proposal id from the executing transaction, then the transaction that submitted it, found by its `EventSubmitProposal`). As everywhere, the bytes are accepted only if they match the hash the chain committed to and the chain's inbox accumulator. The differential fuzzer now delivers posts this way too, honest and tampered.

**One RPC operator (28 Nov).** Every watcher, ours and other teams', reads QoreChain's public testnet endpoints, which QoreChain itself runs (its FAQ says so, 27 Nov). A wrong or withheld answer from those endpoints would reach every watcher at once. Two independent readers guard against a reader bug, not against the node; running our own diana node for one watcher is the next step, not yet done.

## 5. The instant exit itself

| Threat | Why it fails |
| --- | --- |
| Someone else calls `instantExit` for a user's withdrawal | The exit address is derived from the beneficiary and a salt, and the leaf binds the exit address, so the payout can only go to the beneficiary. A third party who calls it only pays the gas |
| Exiting the same withdrawal twice | One advance per exit address and per `(batch, withdrawal index)` |
| A forged or stretched exit proof | The leaf binds index, exit address and amount; the proof is checked against the exit root the watchers signed |
| Late repayment after a default | `settle` still works on a defaulted advance and credits the slashed watchers back |
| The pool runs dry | `instantExit` refuses; the user waits for finalisation and calls `sweepToBeneficiary` |
| A rush drains liquidity cheaply, or one rollup ties up the whole pool | Pool v3.1: the fee rises past 50% utilisation to at most 3%; per-rollup caps on a single exit (`maxExitWei`) and on the total owed (`maxOutstandingWei`) |
| An emergency needs new exits stopped | Pool v3.1: either admin alone pauses new exits with one ML-DSA-87 signature; settle, write-off, release, sweep and provider withdrawals keep working, so the brake cannot trap funds; resuming needs both admins |
| Nobody repays the pool after finalisation | Pool v3.1 pays keepers: a fixed execution fee per exit plus 10% of its fee, credited to whoever settles or writes off the advance; any account with a proven ML-DSA-87 key can run `keeper.ts` |
| Funds stuck at an exit address | `sweepToBeneficiary` deploys the exit contract and sends the whole balance to the beneficiary whenever no open advance points at it (checked on diana: see PROOF.md) |
| Re-entrancy during payouts | Every function that moves value is guarded by a re-entrancy lock |

## 6. Operator and relay

| Threat | Why it is bounded |
| --- | --- |
| The relay refuses a user's transaction | The rollup is based: anyone may post to its inbox directly with `MsgPostRollupData` |
| The relay alters a transaction | Impossible: ledger transactions are signed by the user's ML-DSA-44 ledger key; the operator only checks and forwards them |
| The operator stops batching | Any bonded account can submit batches on a based `qledger-v1` rollup; the board shows a stalled inbox |
| Data withheld | Inbox entries are transactions in main-chain blocks; their commitments are kept for 648,000 blocks |

## 6b. Exit to another chain over IBC

| Threat | Why it is bounded |
| --- | --- |
| The relayer stops, so the IBC packet is never delivered | The transfer carries a 15-minute timeout; after it, the chain refunds the sender on QoreChain. Funds are delayed, never lost |
| The counterparty credits the wrong address | The receiver is derived from the beneficiary's own secp256k1 key (`ripemd160(sha256(pubkey))`), so only the beneficiary controls it |
| Wicketgate adds IBC risk to the pool | It does not: the pool pays the beneficiary on QoreChain first; the IBC leg is the beneficiary's own transfer and the pool takes no part in it |

## 7. Privacy

Payment notes are sealed to the recipient with ML-KEM-1024 (QoreSeal). That hides their content only. Who paid whom, how much, when, and the size of each envelope remain public.

**Exit requests are sealed before they leave the browser.** An instant exit needs the beneficiary and the salt that fixes its exit address. The wallet seals `{ rollupId, beneficiary, salt, amountUqor }` with QoreSeal hybrid (ML-KEM-1024 + X25519, AES-256-GCM) to the exit operator's key, so the app server, the Upstash queue and Vercel only ever see the rollup id and ciphertext. That shuts the "harvest now, decrypt later" path: TLS to the app still uses classical key exchange, but the request inside it is already post-quantum sealed.

| Threat | Why it is bounded |
| --- | --- |
| The app or its relay of the chain swaps in its own ML-KEM key | The wallet requires three things to agree: the chain's key must hash to the fingerprint pinned in the app (`EXIT_OPERATOR.mlkemKeySha3`), the operator's recipient card must carry the same fingerprint, and the card's QoreSign signature must verify against the operator's ML-DSA-87 account key on chain. `pnpm sealexit` shows a swapped key refused |
| A sealed request is replayed against another rollup or pool | The envelope's associated data binds it to the chain id, the rollup and the pool address; it does not open anywhere else, and the operator also checks the rollup inside matches the queue's |
| The queue alters or resends a request | AES-GCM rejects any altered byte; a resend of the same envelope is deduplicated, and the pool refuses a second payout of one exit (`ExitUsed`) |
| A spoofed request redirects the payout | It cannot: the exit proof locks the payout to the beneficiary that the exit address was derived from, sealed or not |


## Out of scope

Bugs in the chain, the precompiles or the kits; mainnet (the precompiles are inactive there); economic tuning of stake, fees and quorum for real value; denial of service against the public endpoints. Stakes on testnet are toy values.
