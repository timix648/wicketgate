# Contract audit (QoreChain's QCAI auditor)

Two stages, as the fest asks: **stage 1** audits the contracts and every finding is answered below (fixed, tested, or shown not to apply); **stage 2** re-runs QCAI on the same contracts after that work. Reports: [docs/audit/stage-1/](audit/stage-1/) and [docs/audit/stage-2/](audit/stage-2/).

## Stage 1, 26 Nov 2026

Run on https://dashboard.qorechain.io and paid on chain: five audits of 150 QOR each from `qor1wuhd3gflt94p524xfku9tw3cz23gggqamxaj3r` to QCAI's fee address `qor1wv0fvt…` (txs `1EE64055…`, `D27A3B52…`, `5B6DC76F…`, `34D0DEB7…`, `314B825A…`). The reports are in [docs/audit/stage-1/](audit/stage-1/).

| Contract | Mode | Score | Quantum readiness |
| --- | --- | --- | --- |
| ExitPool | QoreChain | **72/100** | **QUANTUM-SAFE** |
| ExitPool | Ethereum | 72/100 | not scored in this mode |
| LaneHub | Ethereum | **75/100** | not scored in this mode |
| LaneHub | QoreChain | 65/100 | **QUANTUM-SAFE** |
| AgentVault | QoreChain | 65/100 | **QUANTUM-SAFE** |

Every contract that QCAI scored for quantum readiness is QUANTUM-SAFE. The "QoreChain" mode is labelled *CosmWasm + PQC*; our contracts are Solidity on QoreChain's EVM, which explains some findings below.

## Every finding, checked against the code

| Finding (severity) | Verdict | Why |
| --- | --- | --- |
| ExitPool: reentrancy in `settle()` / `markDefault()` (HIGH) | Not an issue | Both are `nonReentrant`, as are `instantExit`, `deposit`, `withdraw` and `sweepToBeneficiary`; the 68 + 22 Foundry tests and the invariant run include reentrant callers |
| ExitPool: integer overflow in fee calculation (MEDIUM) | Not an issue | Solidity 0.8.24 checks every operation and reverts on overflow; ExitPool has no `unchecked` block |
| ExitPool: missing access control on admin functions (MEDIUM) | Not an issue | Admin actions require both admins' ML-DSA-87 signatures verified on chain (`DualAdmin`), with a nonce and deadline; an extra `msg.sender` check would add a classical key to the trust path, which is what the design avoids |
| ExitPool: unchecked return values (LOW) | Not an issue | Every value transfer goes through `_send`, which reverts on failure |
| ExitPool: front-running exits (MEDIUM) | Not an issue | A payout is locked to its beneficiary by the exit proof; whoever submits the transaction cannot redirect it |
| ExitPool: unbounded loop in `_lockCover` (LOW) | Not an issue | A batch records exactly the quorum of watchers that confirmed it (`_confirm`), so the loop is bounded by the lane's quorum |
| ExitPool / AgentVault: "fallback when PQC precompiles are unavailable" (HIGH) | Rejected by design | A fallback would accept a signature without checking it. PQGuard fails closed: no proven ML-DSA-87 key or no valid signature means revert |
| ExitPool: pause needs one admin, unpause needs two (LOW) | Intentional | Either admin can stop new exits in an emergency; both are needed to resume, so a single key cannot hold the pool open or closed |
| LaneHub: missing access control on `openLane` (HIGH) | Intentional | Lanes are permissionless by design; the opener must be one of the lane's two admins, both must hold proven ML-DSA-87 keys, and only the audited code is accepted |
| LaneHub: "Solidity pragma irrelevant for CosmWasm" (CRITICAL) | Not applicable | Raised only in QoreChain (CosmWasm) mode; these are EVM contracts. In Ethereum mode the same contract scored 75 with no such finding |
| LaneHub: reentrancy at deployment (HIGH) | Not an issue | The hub deploys only bytecode whose hash matches the audited ExitPool and WatcherRegistry; their constructors make no external calls |
| LaneHub: code-hash verification "insecure" (MEDIUM) | Not an issue | The hub checks keccak256 of the entire creation code, an exact match, which is stronger than size or partial checks |
| LaneHub: rollupId input bounds (LOW) | Accepted, low | A rollupId that does not exist simply never confirms a batch; noted in LIMITS. Not worth redeploying the hub, which would split the lane list |
| AgentVault: "incorrect precompile addresses" (CRITICAL) | Not an issue | `0x…0a01` (pqcVerify) and `0x…0a02` (pqcKeyStatus) are QoreChain's precompiles; every AgentVault move on diana was verified through them |
| AgentVault: missing signature length check (MEDIUM) | Not an issue | PQGuard rejects any signature that is not exactly 4,627 bytes and any key that is not 2,592 bytes |
| AgentVault: reentrancy in owner functions (HIGH) | Not an issue in practice | `withdraw` pays only the owner; pool calls go to ExitPool, which is `nonReentrant`, and the vault's `receive()` does nothing. The invariant suite (8,192 random calls, including an attacker) never moved value |
| AgentVault: nonce ordering / event consistency (HIGH / MEDIUM) | Not a security issue | The nonce is consumed before the external call (checks-effects-interactions); events report it as `agentNonce - 1` |
| Gas notes, ERC-4626 (INFO / LOW) | Noted | Pool shares are not meant to be a transferable token |

## Stage 2, 27 Nov 2026

QCAI re-run on the same contracts (no change to `contracts/src` since stage 1), after the stage-1 review above; reports in [docs/audit/stage-2/](audit/stage-2/).

| Contract | Mode | Stage 1 | Stage 2 | Quantum readiness |
| --- | --- | --- | --- | --- |
| ExitPool | QoreChain | 72/100 | **78/100** | **QUANTUM-SAFE** |
| ExitPool | Ethereum | 72/100 | 72/100 | not scored in this mode |
| LaneHub | Ethereum | 75/100 | 75/100 | not scored in this mode |
| AgentVault | Ethereum | (stage 1 ran in QoreChain mode: 65/100, QUANTUM-SAFE) | **82/100** | not scored in this mode |

Ethereum mode is the right one for Solidity on QoreChain's EVM: in QoreChain mode QCAI treats contracts as CosmWasm (reported upstream as qorechain-core#12). The findings repeated from stage 1 (reentrancy in `settle`/`markDefault`, overflow in fees, admin access control, return values, the PQC fallback, `openLane` access, the batch-confirmation loop) are answered in the stage-1 table above and unchanged. New in stage 2:

| Finding (severity) | Verdict | Why |
| --- | --- | --- |
| ExitPool: missing event emission for critical actions (LOW) | **Valid, minor** | `claimCredit` pays a watcher its fee credit with no event of its own (the transfer is still on chain). Every other state change emits one. Next pool version: a `CreditClaimed` event; not worth a redeploy of the live pool days before the deadline |
| AgentVault: unbounded loop in `totalValueWei` (LOW) | **Valid, minor** | The loop covers every pool the vault has held shares in. The list only grows through the agent's own ML-DSA-87-signed allocations to recognised pools, but an agent gone wrong could make it long enough that `allocate` runs out of gas. The owner can pause the agent at once and still `withdraw` and `ownerRelease`, neither of which loops. Next version: a cap on tracked pools |
| ExitPool: "oracle manipulation via equivocation reporting" (MEDIUM) | Not an issue | A report needs two valid ML-DSA-87 signatures by the same watcher over different facts for one batch, both checked on chain by `pqcVerify` (`SameFacts`, `AlreadyReported`); nobody can report without them |
| ExitPool: precompile address constants (INFO) | Documented | `pqcVerify` 0x…0a01 and `pqcKeyStatus` 0x…0a02, the addresses QoreChain documents; `pnpm judge` checks each contract's bytecode really calls them |
| LaneHub: "overflow in array indexing" / growth of `rollups` (MEDIUM) | Not an issue | The array is read only by index and length in views; no on-chain code loops over it, so its length cannot block anything |
| LaneHub: "unverified registry code hash" (LOW) | Not an issue | The hub checks the keccak256 of the full creation code before deploying, so the deployed runtime is fixed by it |
| AgentVault: "privilege escalation via owner functions" (HIGH) | By design | The vault holds the owner's own money; the owner changing or pausing its agent is the safety control, not a risk to anyone else |
| AgentVault: "front-running in allocate" (MEDIUM) | Not an issue | The agent's signature binds the vault, chain, action, pool, amount, nonce and deadline; whoever submits it can only execute exactly that move |
| AgentVault: overflow in `positionWei` (MEDIUM) | Not an issue | Solidity 0.8.24 checks every operation |
| ERC-4626 (INFO, ExitPool and AgentVault) | Noted | Not needed: shares are internal to the pool and the vault |
