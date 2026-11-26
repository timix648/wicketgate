# Differential fuzzing: our TypeScript against our Solidity, and our two readers against each other

Wicketgate has two places where two independent implementations must agree exactly, or real exits break:

## 1. Exit proofs: TypeScript (watchers) against Solidity (ExitPool)
The watchers build each batch's exit tree and proofs in TypeScript (`packages/core/src/exit-tree.ts`); the pool checks them in Solidity. `packages/scripts/src/fuzz-exit-gen.ts` builds seeded random trees (1 to 48 withdrawals, gapped global indexes, random beneficiaries, salts and amounts) with the watchers' own code, deriving each exit address exactly as `ExitPool.exitAddressFor` does. `contracts/test/ExitTreeFuzz.t.sol` replays them against the real `ExitPool`:

| | |
| --- | --- |
| Trees | 120 |
| Leaves where the contract's leaf and exit address must equal TypeScript's | **2,346, all equal** |
| Instant exits paid with TypeScript-built proofs | **331, all paid** |
| Tampered or repeated exits refused (amount + 1, wrong index, one proof bit flipped, a second payout) | **1,314, all refused** |

## 2. Inbox: the RDK-path reader (W1, W2) against the independent reader (W5)
`packages/core/test/readers-fuzz.test.ts`: seeded random inbox histories (1 to 24 posts of 1 to 400 bytes), each post wrapped at random as a top-level post, an authz `MsgExec`, a nested `MsgExec`, a group proposal executed at submission, a group proposal executed later (bytes in the submitting transaction, the event in a later group `MsgExec` or `MsgVote`) or an unknown wrapper field.

| | |
| --- | --- |
| Honest histories where both readers must return identical entries | **300, all identical** |
| Histories where one transaction carries bytes other than the chain committed to, which both must refuse | **200, all refused by both** |

Run: `cd packages/scripts && npx tsx src/fuzz-exit-gen.ts && cd ../../contracts && forge test --match-contract ExitTreeFuzz`, and `cd packages/core && npx vitest run test/readers-fuzz.test.ts`.
