// Stand-in for lib/netsuite.ts when the check runs from a Claude session: serves the
// NetSuite connector pull (unpacked CSVs, supply_chain/ns_so_lines_unpack.py) in the
// same packed format the live query returns. Folder = env NS_LINES_DIR.
import fs from "node:fs";
export class NetSuiteError extends Error { status = 500; }
export function isNetSuiteConfigured() { return true; }
export async function runSuiteQL(q: string, opts: { limit?: number; offset?: number } = {}) {
  const dir = process.env.NS_LINES_DIR!;
  const m = q.match(/TO_DATE\('(\d{4}-\d{2})-01'/)![1];
  const f = fs.readdirSync(dir).filter((x) => x.endsWith(`so_item_lines_${m}.csv`)).sort().pop();
  if (!f) throw new Error(`No connector pull for invoice month ${m} in ${dir}`);
  const rows = fs.readFileSync(`${dir}/${f}`, "utf8").trim().split("\n").slice(1).map((l) => l.split(","));
  const by = new Map<string, string[]>();
  for (const [, so, item, c1, g, u] of rows) { const a = by.get(item) ?? []; a.push(`${so}~${c1}~${g}~${u}`); by.set(item, a); }
  const items: Record<string, unknown>[] = [];
  for (const [item, recs] of by) for (let i = 0; i < recs.length; i += 120) items.push({ item_id: item, n: recs.slice(i, i + 120).length, recs: recs.slice(i, i + 120).join(";") });
  const off = opts.offset ?? 0, lim = opts.limit ?? 100;
  return { items: items.slice(off, off + lim), count: 0, hasMore: off + lim < items.length, offset: off, totalResults: items.length };
}
