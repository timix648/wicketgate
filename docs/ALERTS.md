# Rollup alerts, signed post-quantum

Wicketgate's watchers re-execute every batch of every `qledger-v1` rollup on QoreChain, whether or not that rollup uses our exits. Any rollup team can subscribe a webhook and be told the moment a watcher finds:
- **a mismatch:** a batch whose state or withdrawals root differs from re-execution; or
- **a fraud proven on chain:** a submission the chain rejected and rolled back.

Every alert is **signed with the watcher's ML-DSA-87 key**. The recipient verifies it against the key the chain holds for that watcher (`/qorechain/pqc/v1/account/{address}`, registered with proof of possession), so it never has to trust Wicketgate's servers or the network path.

## Use it
- Subscribe on the web app's **/alerts** page, or `POST /api/alerts {"rollupId":"…","url":"https://…"}` → `{ id, secret }`. Only public https URLs; one active subscription per URL and rollup; `DELETE /api/alerts {id, secret}` unsubscribes.
- Alerts arrive as `POST {alert, signature}` with header `x-wicketgate-alert: mismatch | rejected-on-chain`.
- Verify: `npx tsx packages/scripts/src/verify-alert.ts alert.json`, or `verifyAlert` from `packages/core/src/alerts.ts`.
- The sender is `packages/scripts/src/alert-hooks.ts` (W1's key; past cases are marked seen on the first run).

## Sealed alerts (ML-KEM-1024)
Subscribe with `sealTo: "qor1…"`, an address with an ML-KEM key in the chain's KEM registry, and each alert arrives as `{ sealed, watcher }`: a QoreSeal envelope that only that address's key opens, holding `{ alert, signature }`. Nothing about the rollup or the verdict travels in the clear, and the inner alert is verified exactly like a plain one. Open it with `openSealedAlert` from `packages/core/src/alerts.ts`.

Checked live (26 Nov): the `ledgerpump` fraud alert sealed to ADMIN_A's registered ML-KEM key reached the webhook as ciphertext only, opened with ADMIN_A's key, verified VALID against W1's on-chain ML-DSA-87 key, and could not be opened with another key.

## Checked (24 Nov 2026)
- Our two real fraud cases, replayed to a test webhook signed with W1's real key: `wicketgate-pay` batch 12 (mismatch: the withdrawals root behind the 13 QOR theft) and `ledgerpump` batch 2 (LedgerPump's forged submission, rejected on chain). Both verified **VALID against W1's on-chain ML-DSA-87 key**; the same alert with one field changed is **INVALID**.
- 4 unit tests (`packages/core/test/alerts.test.ts`): genuine alert valid; any changed field, another signer or a key without proof of possession invalid.
- The subscription API, end to end on a local build: subscribe, duplicate refused, http and private addresses refused, unknown rollup refused, operator list needs the token, wrong secret refused, unsubscribe, resubscribe.
