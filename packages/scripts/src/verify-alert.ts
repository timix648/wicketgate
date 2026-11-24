// Verify a Wicketgate rollup alert ({ alert, signature } as POSTed to your webhook) against the
// watcher's ML-DSA-87 key on chain. No key or account needed.   npx tsx src/verify-alert.ts alert.json
import { readFileSync } from "node:fs";
import { verifyAlert } from "@wicketgate/core/alerts";
import { NET } from "@wicketgate/core/env";
const { alert, signature } = JSON.parse(readFileSync(process.argv[2], "utf8"));
const v = await verifyAlert(alert, signature, NET.rest);
console.log(v.valid ? `VALID: signed by watcher ${alert.watcher} with the ML-DSA-87 key the chain holds for it` : `INVALID: ${v.reason}`);
if (!v.valid) process.exitCode = 1;
