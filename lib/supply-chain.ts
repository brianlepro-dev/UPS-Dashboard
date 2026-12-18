/**
 * Supply Chain unit-cost portal — shared types + aggregation.
 *
 * Data: data/supply-chain/unit_cost.json, built by
 * supply_chain/build_unit_cost.py from the LOCKED close workbook's
 * "Data Spine" tab. No allocation happens here — only filtering and
 * summing what the close already allocated.
 *
 * Per-unit rule (one formula everywhere):
 *     $/unit = SUM(cost) / SUM(units)   at the grain the user selects.
 * Never an average of per-unit rates. Units = 0 -> per-unit shown as "n/a".
 */

export const MEASURES = [
  "freight_out",
  "ppl",
  "freight_in",
  "return_ship",
] as const;
export type Measure = (typeof MEASURES)[number];

export const DIMS = ["cat", "fcst", "type", "series", "item", "period"] as const;
export type Dim = (typeof DIMS)[number];

export interface MeasureMeta {
  label: string;
  gl: string;
  method: string;
}

export interface UnitCostMeta {
  title: string;
  source_file: string;
  source_tab: string;
  source_repo_path: string;
  source_branch: string;
  copied_to?: string | null;
  built_utc: string;
  periods: string[];
  basis: string;
  measures: Record<Measure, MeasureMeta>;
  spec_reference: string;
  spine_rows_read: number;
  rows_dropped_all_zero: number;
  overlay?: { source: string; ppl_added_by_period: Record<string, number> } | null;
  period_totals: Record<string, Record<"units" | Measure, number>>;
  tie_out: {
    csv: string;
    period: string;
    measure: string;
    workbook: number;
    csv_total: number;
    diff: number;
  }[];
}

/** Columnar, dictionary-encoded payload (keeps the file small). */
export interface UnitCostPayload {
  meta: UnitCostMeta;
  dicts: Record<Dim, string[]>;
  cols: string[];
  rows: (number | string)[][];
}

export interface SpineRow {
  cat: string;
  fcst: string;
  type: string;
  series: string;
  item: string;
  period: string;
  units: number;
  freight_out: number;
  ppl: number;
  freight_in: number;
  return_ship: number;
  src_row: number;
}

export function decode(p: UnitCostPayload): SpineRow[] {
  const at = Object.fromEntries(p.cols.map((c, i) => [c, i])) as Record<
    string,
    number
  >;
  return p.rows.map((r) => ({
    cat: p.dicts.cat[r[at.cat] as number],
    fcst: p.dicts.fcst[r[at.fcst] as number],
    type: p.dicts.type[r[at.type] as number],
    series: p.dicts.series[r[at.series] as number],
    item: p.dicts.item[r[at.item] as number],
    period: p.dicts.period[r[at.period] as number],
    units: Number(r[at.units]),
    freight_out: Number(r[at.freight_out]),
    ppl: Number(r[at.ppl]),
    freight_in: Number(r[at.freight_in]),
    return_ship: Number(r[at.return_ship]),
    src_row: Number(r[at.src_row]),
  }));
}

export type ChannelView = "cat" | "fcst";

export interface Filters {
  periodFrom: string;
  periodTo: string;
  channelView: ChannelView;
  channel: string; // "" = all
  type: string; // "" = all
  series: string; // "" = all
  search: string; // item / series contains
}

export interface AggRow {
  key: string;
  item: string;
  series: string;
  type: string;
  channel: string;
  units: number;
  freight_out: number;
  ppl: number;
  freight_in: number;
  return_ship: number;
  srcRows: number[];
}

export function filterRows(rows: SpineRow[], f: Filters): SpineRow[] {
  const q = f.search.trim().toLowerCase();
  return rows.filter(
    (r) =>
      r.period >= f.periodFrom &&
      r.period <= f.periodTo &&
      (!f.channel || r[f.channelView] === f.channel) &&
      (!f.type || r.type === f.type) &&
      (!f.series || r.series === f.series) &&
      (!q ||
        r.item.toLowerCase().includes(q) ||
        r.series.toLowerCase().includes(q)),
  );
}

/** SKU x Channel roll-up over the selected periods. */
export function aggregateSkuChannel(
  rows: SpineRow[],
  view: ChannelView,
): AggRow[] {
  const m = new Map<string, AggRow>();
  for (const r of rows) {
    const channel = r[view];
    const key = `${r.item}\u0000${channel}`;
    let a = m.get(key);
    if (!a) {
      a = {
        key,
        item: r.item,
        series: r.series,
        type: r.type,
        channel,
        units: 0,
        freight_out: 0,
        ppl: 0,
        freight_in: 0,
        return_ship: 0,
        srcRows: [],
      };
      m.set(key, a);
    }
    a.units += r.units;
    for (const k of MEASURES) a[k] += r[k];
    a.srcRows.push(r.src_row);
  }
  return [...m.values()];
}

export function totals(
  rows: ReadonlyArray<{ units: number } & Record<Measure, number>>,
) {
  const t = { units: 0, freight_out: 0, ppl: 0, freight_in: 0, return_ship: 0 };
  for (const r of rows) {
    t.units += r.units;
    for (const k of MEASURES) t[k] += r[k];
  }
  return t;
}

/** The single per-unit formula. */
export function perUnit(cost: number, units: number): number | null {
  return units > 0 ? cost / units : null;
}

export function sumSelected(
  r: Record<Measure, number>,
  selected: Measure[],
): number {
  return selected.reduce((s, k) => s + r[k], 0);
}
