// Gas watch: every account a Wicketgate service signs with needs QOR for fees. On 1 Dec 2026 the
// pre-confirmation keeper and the collector ran out and failed silently for hours. This checks each
// account every 10 minutes and sends a Telegram alert (WICKETGATE_ALERTS=1) when one runs low.
//   npx tsx src/gas-watch.ts [--min 3] [--interval 600]
import { account } from "@wicketgate/core/env";
import { balanceUqor, qor } from "@wicketgate/core/chain";
import { alert } from "@wicketgate/core/alert";

const arg = (k: string, d: number) => { const i = process.argv.indexOf(k); return i > 0 ? Number(process.argv[i + 1]) : d; };
const MIN = BigInt(Math.round(arg("--min", 3) * 1e6));
const INTERVAL = arg("--interval", 600) * 1000;
// who pays fees for what
const ROLES: Record<string, string> = {
  ADMIN_A: "operator batches and relay",
  KEEPER: "pool keeper",
  PRECONF_1: "pre-confirmation keeper and checker 1",
  PRECONF_2: "instant payouts and checker 2",
  PRECONF_3: "collector and checker 3",
  DEMO: "Try one demos",
  AGENT: "liquidity agent",
  W1: "watcher W1 challenges",
  W2: "watcher W2 challenges",
  W5: "watcher W5 challenges",
  LANE_A: "lane provider A",
  LANE_B: "lane provider B",
};
const log = (m: string) => console.log(`${new Date().toISOString()} [gas-watch] ${m}`);

async function round() {
  const low: string[] = [];
  for (const [name, what] of Object.entries(ROLES)) {
    try {
      const a: any = await account(name as any);
      const b = await balanceUqor(a.cosmos);
      if (b < MIN) low.push(`${name} (${what}): ${qor(b)}`);
    } catch (e: any) {
      log(`${name}: could not read (${String(e?.message ?? e).slice(0, 80)})`);
    }
  }
  if (low.length) {
    log(`LOW: ${low.join("; ")}`);
    await alert(`gas-low:${low.map((l) => l.split(" ")[0]).join(",")}`, `Wicketgate: accounts low on fee money (under ${qor(MIN)}):\n${low.join("\n")}\nTop up from W5 or ADMIN_B.`);
  } else log(`all ${Object.keys(ROLES).length} accounts hold at least ${qor(MIN)}`);
}

await round();
setInterval(() => round().catch((e) => log(String(e?.message ?? e))), INTERVAL);
