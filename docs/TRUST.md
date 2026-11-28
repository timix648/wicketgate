# Who can do what in Wicketgate, and how to leave without us

Every power below is read from the contracts in `contracts/src`, not from intentions. Admin actions in Wicketgate's contracts need ML-DSA-87 signatures verified on chain by the `pqcVerify` precompile; there is no classical-key path.

## The powers, one by one

| Who | Can | Cannot | Backed by |
| --- | --- | --- | --- |
| **Both admins together** (ADMIN_A and ADMIN_B, two ML-DSA-87 keys) | Change a lane's fee (at most 10%), quorum (at least 1), stake locked per watcher and window (`setLane`); change risk caps (`setRisk`); unpause; change the registry's minimum stake and **leave delay** (`setParams`, see below) | Move liquidity providers' money: ExitPool has no admin withdrawal of any kind. Change where an exit pays: the beneficiary is fixed by the exit proof. Repoint a live registry at another pool: `setPool` works once (`PoolAlreadySet`), so an upgrade means a new registry, as on 20 Nov (v2.1 to v3.1) | `DualAdmin`: both signatures over the exact action, a nonce and a deadline |
| **Either admin alone** | Pause new instant exits (an emergency brake) | Unpause, change any setting, or block withdrawals: `withdraw`, `settle`, `release` and `sweepToBeneficiary` keep working while paused | One ML-DSA-87 signature |
| **A watcher** | Confirm a batch it re-executed, with its own ML-DSA-87 signature; challenge a wrong batch on the chain | Make the pool pay against a batch alone: a lane needs its quorum of watchers, and **the pool never advances more than the stake it can lock** behind that batch, so every advance is backed 1:1 by slashable stake. Sign two different results for one batch without losing its stake (`reportEquivocation`) | `WatcherRegistry` stake, `pqcVerify` |
| **The operator of `wicketgate-pay`** (ADMIN_A) | Batch the rollup's inbox | Get a wrong batch through: the chain slashes its 1,000 QOR bond on a fraud proof, and four watchers on two readers and two servers challenge in about one block. Stop users posting: the rollup is based, anyone can post to its inbox, and anyone can bond as a submitter | QoreChain's rollup module |
| **The exit relay** (the web app's server) | Queue a sealed exit request for the operator, or drop it | Read it (it is ML-KEM-1024 ciphertext, sealed in the browser to the operator's on-chain key), change it, or redirect the payout | QoreSeal, the chain's KEM registry |
| **The keeper** | Settle a repaid exit and collect its small fee | Redirect money: settlement pays the pool back from the exit address the pool itself controls | ExitPool |
| **The AI liquidity agent** | Move the vault's QOR between pools the chain recognises (the main pool or a `LaneHub` lane), under the owner's per-pool cap, with an ML-DSA-87 signature per move | Send money anywhere else: funds leave the vault only to its owner. Keep going if the owner says stop: the owner can pause or replace it in one transaction | `AgentVault` |
| **`LaneHub`** | Deploy a lane for any rollup, from bytecode whose hash is fixed at deploy time | Be changed: it has no owner and no admin | `LaneHub` |

## The one power to watch

`setParams` has no upper bound on the leave delay. Both admins together could raise it so far that watchers who have not yet asked to leave cannot take their stake back for a very long time. They still could not take it: only the pool can slash, and only for a proven lie. A watcher that has already called `requestLeave` keeps the delay it got at that moment. Liquidity providers are not affected. For real value the delay should be capped in the contract (say at 30 days) and changes to it put behind a timelock; on testnet we note it here instead of redeploying the registry days before the deadline.

## Leaving without Wicketgate

If every Wicketgate server, key holder and watcher disappeared tomorrow:

- **A user** withdraws through the rollup's normal path: post a signed withdrawal to the inbox (anyone can, the rollup is based), and after the 3,600 s challenge window the chain pays it. An instant exit is only ever a faster option, never the only one.
- **A user with an exit already advanced** has already been paid: the pool took the risk, and the chain repays the pool, not the user.
- **A liquidity provider** calls `withdraw` on the pool for its share of the idle liquidity at any time, paused or not; the rest becomes idle as the chain repays outstanding advances (`settle` can be called by anyone).
- **A watcher** calls `requestLeave`, waits out the leave delay, and calls `leave` to take its stake back, minus anything slashed for lying.

## A rollup-style self-assessment

| Question | Wicketgate today (testnet) |
| --- | --- |
| Can the team take liquidity providers' money? | No. There is no function for it |
| Can the team take watchers' stake? | No: only the pool can slash, and only for a proven lie. Both admins together could delay a watcher's exit by raising the leave delay (above) |
| Can the team stop users leaving? | No. Pausing stops new instant exits only; the rollup's own withdrawal path is outside Wicketgate |
| Can one watcher make the pool pay against a wrong batch? | No. A quorum must confirm, every advance is backed by locked stake, and a wrong batch is challenged on the chain |
| Can a broken signature scheme drain it on Q-Day? | No classical signature is checked anywhere in our contracts: every check is ML-DSA-87 through `pqcVerify` ([Q-Day, simulated on chain](../README.md#q-day-simulated-on-chain)) |
| Who runs the watchers? | Four: three on the team's server, one (Wicketgate 6) on @da-b0s's own server. Anyone can join with stake and a proven ML-DSA-87 key ([ops/watcher-kit](../ops/watcher-kit/README.md)) |
