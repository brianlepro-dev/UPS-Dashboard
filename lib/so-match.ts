import fs from "node:fs/promises";
import path from "node:path";
import { runSuiteQL } from "@/lib/netsuite";

/**
 * Supply Chain "Refresh from NetSuite" — server only.
 * ----------------------------------------------------------------------------
 * Brian 12.08.2026: pull sales-order lines when Refresh is hit and FLAG WHEN THE
 * SO DATA DOES NOT MATCH THE UPS AND SCL DATA.
 *
 * 1. Pulls live SO x item lines (GSV, units) from NetSuite for the invoice
 *    months M-1 .. M+2 around the ship month M — the same packed SuiteQL the
 *    close-build pull uses (supply_chain/ns_so_lines_unpack.py): revenue
 *    accounts 4002/4004/4009/4014, posting lines, createdfrom = Sales Order,
 *    GSV = -amount, units = -quantity.
 * 2. Compares them with the month's UPS and Saddle Creek order keys and with the
 *    NetSuite lines the portal split used (data/supply-chain/so_match/<M>.json,
 *    built by supply_chain/build_so_match.py).
 * 3. Returns every mismatch as a flag. Locked portal figures do NOT change: a
 *    month is fixed at the close lock; a flag shows the $ a rebuild would move.
 * ----------------------------------------------------------------------------
 */

export type FlagCode =
  | "UPS_NOT_IN_NS"
  | "UPS_NOW_FOUND"
  | "UPS_NO_GSV"
  | "UPS_LINES_CHANGED"
  | "UPS_OUTSIDE_WINDOW"
  | "SCL_NOT_IN_NS"
  | "SCL_NOW_FOUND"
  | "SCL_UPC_NOT_ON_ORDER"
  | "SCL_QTY_DIFF"
  | "SCL_OUTSIDE_WINDOW";

export const FLAG_TEXT: Record<FlagCode, { source: "UPS" | "Saddle Creek"; label: string; kind: "mismatch" | "change" | "info" }> = {
  UPS_NOT_IN_NS: { source: "UPS", label: "UPS order not found in NetSuite (portal: UNMATCHED)", kind: "mismatch" },
  UPS_NOW_FOUND: { source: "UPS", label: "Portal shows UNMATCHED, NetSuite now has the order", kind: "change" },
  UPS_NO_GSV: { source: "UPS", label: "$0 sales order: split by units, not GSV (Brian 12.17.2026)", kind: "info" },
  UPS_LINES_CHANGED: { source: "UPS", label: "NetSuite lines changed since the portal split ($ that would move between items)", kind: "change" },
  UPS_OUTSIDE_WINDOW: { source: "UPS", label: "Not invoiced in the pull window (portal match kept)", kind: "info" },
  SCL_NOT_IN_NS: { source: "Saddle Creek", label: "Saddle Creek order not found in NetSuite", kind: "mismatch" },
  SCL_NOW_FOUND: { source: "Saddle Creek", label: "Portal had no NetSuite order, NetSuite now has it", kind: "change" },
  SCL_UPC_NOT_ON_ORDER: { source: "Saddle Creek", label: "UPC billed by Saddle Creek is not an item on the NetSuite order", kind: "mismatch" },
  SCL_QTY_DIFF: { source: "Saddle Creek", label: "Units picked (OB25) differ from NetSuite invoiced units", kind: "mismatch" },
  SCL_OUTSIDE_WINDOW: { source: "Saddle Creek", label: "Not invoiced in the pull window (portal match kept)", kind: "info" },
};

export interface Flag {
  code: FlagCode;
  so: string;
  upc: string;
  currency: string;
  amount: number; // $ on the flagged order (UPS net or SCL charge); for LINES_CHANGED the $ that would move
  detail: string;
}

export interface FlagSummary {
  code: FlagCode;
  source: string;
  label: string;
  kind: string;
  orders: number;
  amount: Record<string, number>; // by currency
}

export interface RefreshResult {
  month: string;
  window: string[];
  ranAt: string;
  ranBy: string;
  netsuite: { lines: number; orders: number; gsv: number; byMonth: { month: string; lines: number; gsv: number }[] };
  coverage: { source: string; currency: string; total: number; checked: number; matchedLive: number; noRef: number }[];
  summary: FlagSummary[];
  flags: Flag[];
  basis: { ups_file: string | null; scl_file: string | null; snapshot: string[]; ups_note?: string | null };
}

interface MatchDoc {
  meta: { month: string; ups_file: string | null; ups_note?: string | null; scl_file: string | null; ns_line_files: string[]; ups_total: number; scl_order_level_total: number };
  ups: Record<string, [string, number, number]>;
  ups_noref: Record<string, number>;
  scl: Record<string, Record<string, [number, number]>>;
  snap: Record<string, Record<string, [number, number]>>;
}

const DIR = path.join(process.cwd(), "data", "supply-chain", "so_match");
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

export async function availableMonths(): Promise<string[]> {
  const files = await fs.readdir(DIR).catch(() => [] as string[]);
  return files.filter((f) => MONTH.test(f.slice(0, 7)) && f.endsWith(".json")).map((f) => f.slice(0, 7)).sort();
}

async function loadDoc(month: string): Promise<MatchDoc> {
  if (!MONTH.test(month)) throw new Error("Month must be YYYY-MM.");
  return JSON.parse(await fs.readFile(path.join(DIR, `${month}.json`), "utf8"));
}

/** Last check saved by a Claude session (supply_chain/ns_check/run.sh), if any. */
export async function savedCheck(month: string): Promise<RefreshResult | null> {
  if (!MONTH.test(month)) return null;
  const f = path.join(process.cwd(), "data", "supply-chain", "so_check", `${month}.json`);
  return fs.readFile(f, "utf8").then((t) => JSON.parse(t) as RefreshResult).catch(() => null);
}

async function loadUpc(): Promise<Record<string, string[]>> {
  return JSON.parse(await fs.readFile(path.join(DIR, "upc_items.json"), "utf8"));
}

function shift(month: string, n: number): string {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** The packed query from supply_chain/ns_so_lines_unpack.py, for one invoice month. */
function packedQuery(month: string): string {
  const from = `${month}-01`;
  const to = `${shift(month, 1)}-01`;
  return `SELECT y.item_id, y.bkt, COUNT(*) AS n, LISTAGG(y.rec, ';') WITHIN GROUP (ORDER BY y.rec) AS recs FROM (SELECT x.item_id, FLOOR((ROW_NUMBER() OVER (PARTITION BY x.item_id ORDER BY x.rec) - 1) / 120) AS bkt, x.rec FROM (SELECT tl.item AS item_id, so.tranid || '~' || TO_CHAR(tl.cseg1) || '~' || TO_CHAR(ROUND(SUM(-tal.amount),2)) || '~' || TO_CHAR(ROUND(SUM(-tl.quantity),2)) AS rec FROM transactionaccountingline tal JOIN transaction t ON t.id = tal.transaction JOIN transactionline tl ON tl.transaction = tal.transaction AND tl.id = tal.transactionline JOIN account a ON a.id = tal.account JOIN transaction so ON so.id = tl.createdfrom WHERE so.type = 'SalesOrd' AND tal.posting = 'T' AND (a.acctnumber LIKE '4002%' OR a.acctnumber LIKE '4004%' OR a.acctnumber LIKE '4009%' OR a.acctnumber LIKE '4014%') AND t.trandate >= TO_DATE('${from}','YYYY-MM-DD') AND t.trandate < TO_DATE('${to}','YYYY-MM-DD') GROUP BY tl.item, so.id, so.tranid, tl.cseg1) x) y GROUP BY y.item_id, y.bkt ORDER BY y.item_id, y.bkt`;
}

type Lines = Map<string, Map<string, [number, number]>>; // so -> item -> [gsv, units]

/** Pull + unpack one invoice month. Throws if the packed count != records unpacked. */
async function pullMonth(month: string, into: Lines) {
  const q = packedQuery(month);
  let offset = 0;
  let packed = 0, lines = 0, gsv = 0;
  for (;;) {
    const page = await runSuiteQL(q, { limit: 1000, offset });
    for (const r of page.items) {
      packed += Number(r.n ?? 0);
      const item = String(r.item_id ?? "");
      for (const rec of String(r.recs ?? "").split(";")) {
        if (!rec) continue;
        const parts = rec.split("~");
        if (parts.length < 4) continue;
        const units = Number(parts.pop());
        const g = Number(parts.pop());
        parts.pop(); // cseg1 (channel) — not needed for the match check
        const so = parts.join("~");
        let m = into.get(so);
        if (!m) into.set(so, (m = new Map()));
        const x = m.get(item) ?? [0, 0];
        x[0] += g; x[1] += units;
        m.set(item, x);
        lines += 1; gsv += g;
      }
    }
    if (!page.hasMore || page.items.length === 0) break;
    offset += page.items.length;
  }
  if (lines !== packed) throw new Error(`NetSuite ${month}: unpacked ${lines} lines but the query packed ${packed}. Nothing changed.`);
  return { month, lines, gsv: Math.round(gsv * 100) / 100 };
}

const r2 = (n: number) => Math.round(n * 100) / 100;

export async function runRefresh(month: string, ranBy: string, asOf?: string): Promise<RefreshResult> {
  const doc = await loadDoc(month);
  const upcItems = await loadUpc();
  const thisMonth = asOf && MONTH.test(asOf) ? asOf : new Date().toISOString().slice(0, 7);
  const window = [-1, 0, 1, 2].map((n) => shift(month, n)).filter((m) => m <= thisMonth);

  const live: Lines = new Map();
  const byMonth = [];
  for (const m of window) byMonth.push(await pullMonth(m, live)); // sequential: one NetSuite session at a time

  const flags: Flag[] = [];
  const gsvOf = (m?: Map<string, [number, number]> | Record<string, [number, number]>) => {
    if (!m) return 0;
    const vals = m instanceof Map ? [...m.values()] : Object.values(m);
    return vals.reduce((s, v) => s + v[0], 0);
  };

  // ---- UPS --------------------------------------------------------------
  const cov = new Map<string, { source: string; currency: string; total: number; checked: number; matchedLive: number; noRef: number }>();
  const covOf = (source: string, currency: string) => {
    const k = `${source}|${currency}`;
    let c = cov.get(k);
    if (!c) cov.set(k, (c = { source, currency, total: 0, checked: 0, matchedLive: 0, noRef: 0 }));
    return c;
  };
  for (const [cur, v] of Object.entries(doc.ups_noref)) {
    const c = covOf("UPS", cur); c.total += v; c.noRef += v;
  }
  for (const [so, [cur, net]] of Object.entries(doc.ups)) {
    const c = covOf("UPS", cur);
    c.total += net; c.checked += net;
    const l = live.get(so);
    const s = doc.snap[so];
    if (!l && !s) { flags.push({ code: "UPS_NOT_IN_NS", so, upc: "", currency: cur, amount: net, detail: "" }); continue; }
    if (!l) { flags.push({ code: "UPS_OUTSIDE_WINDOW", so, upc: "", currency: cur, amount: net, detail: "" }); continue; }
    c.matchedLive += net;
    const gl = gsvOf(l);
    if (gl <= 0) { flags.push({ code: "UPS_NO_GSV", so, upc: "", currency: cur, amount: net, detail: `NetSuite GSV ${r2(gl)}` }); continue; }
    if (!s || gsvOf(s) <= 0) { flags.push({ code: "UPS_NOW_FOUND", so, upc: "", currency: cur, amount: net, detail: `NetSuite GSV ${r2(gl)}` }); continue; }
    const gs = gsvOf(s);
    const items = new Set([...l.keys(), ...Object.keys(s)]);
    let moved = 0;
    const changes: string[] = [];
    for (const i of items) {
      const a = (s[i]?.[0] ?? 0) / gs;
      const b = (l.get(i)?.[0] ?? 0) / gl;
      if (Math.abs(a - b) > 1e-6) { moved += Math.abs(a - b); changes.push(`item ${i}: ${(a * 100).toFixed(1)}% -> ${(b * 100).toFixed(1)}%`); }
    }
    const amt = (net * moved) / 2;
    if (Math.abs(amt) >= 0.01) flags.push({ code: "UPS_LINES_CHANGED", so, upc: "", currency: cur, amount: amt, detail: changes.join("; ") });
  }

  // ---- Saddle Creek -----------------------------------------------------
  for (const [so, byUpc] of Object.entries(doc.scl)) {
    const total = Object.values(byUpc).reduce((s, v) => s + v[0], 0);
    const c = covOf("Saddle Creek", "USD");
    c.total += total; c.checked += total;
    const l = live.get(so);
    const s = doc.snap[so];
    if (!l && !s) { flags.push({ code: "SCL_NOT_IN_NS", so, upc: "", currency: "USD", amount: total, detail: "" }); continue; }
    if (!l) { flags.push({ code: "SCL_OUTSIDE_WINDOW", so, upc: "", currency: "USD", amount: total, detail: "" }); continue; }
    c.matchedLive += total;
    if (!s) flags.push({ code: "SCL_NOW_FOUND", so, upc: "", currency: "USD", amount: total, detail: "" });
    for (const [upc, [amt, qty]] of Object.entries(byUpc)) {
      if (!upc) continue; // per-box charge with no SKU: order-level check only
      const hit = (upcItems[upc] ?? []).filter((i) => l.has(i));
      if (hit.length === 0) {
        flags.push({ code: "SCL_UPC_NOT_ON_ORDER", so, upc, currency: "USD", amount: amt, detail: `NetSuite items on order: ${[...l.keys()].join(", ")}` });
        continue;
      }
      if (qty > 0) {
        const nsUnits = hit.reduce((t, i) => t + (l.get(i)?.[1] ?? 0), 0);
        if (Math.abs(nsUnits - qty) >= 1) flags.push({ code: "SCL_QTY_DIFF", so, upc, currency: "USD", amount: amt, detail: `Saddle Creek picked ${qty}, NetSuite invoiced ${r2(nsUnits)}` });
      }
    }
  }

  // ---- summary ----------------------------------------------------------
  const sum = new Map<FlagCode, FlagSummary>();
  const seen = new Map<FlagCode, Set<string>>();
  for (const f of flags) {
    let x = sum.get(f.code);
    if (!x) {
      const t = FLAG_TEXT[f.code];
      sum.set(f.code, (x = { code: f.code, source: t.source, label: t.label, kind: t.kind, orders: 0, amount: {} }));
      seen.set(f.code, new Set());
    }
    const s = seen.get(f.code)!;
    if (!s.has(f.so)) { s.add(f.so); x.orders += 1; }
    x.amount[f.currency] = (x.amount[f.currency] ?? 0) + f.amount;
  }
  const order = Object.keys(FLAG_TEXT) as FlagCode[];
  return {
    month,
    window,
    ranAt: new Date().toISOString(),
    ranBy,
    netsuite: {
      lines: byMonth.reduce((t, m) => t + m.lines, 0),
      orders: live.size,
      gsv: r2(byMonth.reduce((t, m) => t + m.gsv, 0)),
      byMonth,
    },
    coverage: [...cov.values()].map((c) => ({ ...c, total: r2(c.total), checked: r2(c.checked), matchedLive: r2(c.matchedLive), noRef: r2(c.noRef) })),
    summary: [...sum.values()].sort((a, b) => order.indexOf(a.code) - order.indexOf(b.code))
      .map((x) => ({ ...x, amount: Object.fromEntries(Object.entries(x.amount).map(([k, v]) => [k, r2(v)])) })),
    flags: flags.sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount)).map((f) => ({ ...f, amount: Math.round(f.amount * 10000) / 10000 })),
    basis: { ups_file: doc.meta.ups_file, scl_file: doc.meta.scl_file, snapshot: doc.meta.ns_line_files, ups_note: doc.meta.ups_note ?? null },
  };
}
