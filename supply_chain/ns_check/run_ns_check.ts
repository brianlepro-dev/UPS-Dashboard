// NetSuite check run from a Claude session through the Claude <> NetSuite connector
// (Brian 12.08.2026: no NetSuite tokens can be issued). Same logic as the portal's
// Refresh (lib/so-match.ts); the result is saved so the portal shows it.
//   1. Claude pulls invoice months M-1..M+2 with the packed query (connector) and
//      unpacks each with supply_chain/ns_so_lines_unpack.py into NS_LINES_DIR.
//   2. bash supply_chain/ns_check/run.sh <YYYY-MM> <NS_LINES_DIR>
//      -> data/supply-chain/so_check/<YYYY-MM>.json ; commit + push.
import fs from "node:fs";
import { runRefresh } from "@/lib/so-match";
(async () => {
  const [month, ranBy, asOf] = process.argv.slice(2);
  const r = await runRefresh(month, ranBy, asOf);
  fs.writeFileSync(`data/supply-chain/so_check/${month}.json`, JSON.stringify(r));
  console.log(month, "window", r.window.join(","), "| NetSuite", JSON.stringify(r.netsuite.byMonth));
  for (const c of r.coverage) console.log(`  ${c.source} ${c.currency}: total ${c.total} on SO ${c.checked} found ${c.matchedLive} (${(100 * c.matchedLive / (c.checked || 1)).toFixed(2)}%)`);
  for (const s of r.summary) console.log(`  ${s.code}: ${s.orders} orders ${JSON.stringify(s.amount)}`);
})().catch((e) => { console.error("STOP:", e.message); process.exit(1); });
