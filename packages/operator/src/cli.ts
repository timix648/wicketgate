// wicketgate-operator --rollup <id> [--as ADMIN_A] [--bond <QOR>] [--interval s] [--once]
//   [--relay-only --seal-as ADMIN_A]: only drain the app's queues (post users' transactions, pay their
//   exits), never batch or settle, sending from --as; the sealed requests are opened with --seal-as's
//   ML-KEM key, which sends nothing. Lets a second app (the private preview) be served beside the
//   live operator without the two sharing a transaction sequence.
// Relay queue settings come from the environment: WICKETGATE_RELAY_URL, WICKETGATE_RELAY_TOKEN.
import { account, type Role } from "@wicketgate/core/env";
import { Operator } from "./operator.js";

function arg(name: string, fallback?: string) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
}

async function main() {
  const rollupId = arg("rollup");
  if (!rollupId) throw new Error("--rollup <id> is required");
  const me = await account((arg("as", "ADMIN_A") as Role));
  const sealAs = arg("seal-as");
  const op = new Operator({
    rollupId, me, relayUrl: process.env.WICKETGATE_RELAY_URL, relayToken: process.env.WICKETGATE_RELAY_TOKEN,
    relayOnly: process.argv.includes("--relay-only"),
    ...(sealAs ? { sealAs: await account(sealAs as Role) } : {}),
  });
  const bond = arg("bond");
  if (bond) await op.bond(BigInt(Math.round(Number(bond) * 1e6)));
  const interval = Number(arg("interval", "20")) * 1000;
  console.log(`wicketgate operator: rollup=${rollupId} as ${me.cosmos}`);
  for (;;) {
    await op.round().catch((e) => console.error(`round failed: ${e?.message ?? e}`));
    if (process.argv.includes("--once")) break;
    await new Promise((r) => setTimeout(r, interval));
  }
}
main().catch((e) => {
  console.error(e?.message ?? e);
  process.exitCode = 1;
});
