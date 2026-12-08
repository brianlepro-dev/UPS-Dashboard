"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { api, RequestError } from "@/lib/client";
import {
  MEASURES,
  aggregateSkuChannel,
  decode,
  filterRows,
  perUnit,
  sumSelected,
  totals,
  type AggRow,
  type ChannelView,
  type Filters,
  type Measure,
  type SpineRow,
  type UnitCostPayload,
} from "@/lib/supply-chain";
import { ErrorBanner, Spinner } from "./ui";
import { SclPanel, UpsZonePanel } from "./LogisticsPanels";
import { RefreshPanel } from "./RefreshPanel";

/* ---------- formatting (Big4: negatives in parentheses, no colour) ---------- */
const fmt = (n: number, dp = 0) => {
  const s = Math.abs(n).toLocaleString("en-US", {
    minimumFractionDigits: dp,
    maximumFractionDigits: dp,
  });
  return n < 0 ? `(${s})` : s;
};
const money = (n: number) => fmt(n, 0);
const rate = (n: number | null) => (n === null ? "n/a" : fmt(n, 2));
const periodLabel = (p: string) => {
  const [y, m] = p.split("-").map(Number);
  return new Date(y, m - 1, 1).toLocaleString("en-US", {
    month: "short",
    year: "numeric",
  });
};

const SHORT: Record<Measure, string> = {
  freight_out: "Freight Out",
  ppl: "PPL",
  freight_in: "Freight In",
  return_ship: "Return Ship",
};

type SortKey = "item" | "channel" | "units" | Measure | "total";

const PAGE = 150;

type Tab = "unit" | "ups" | "scl" | "ns";
const TABS: [Tab, string][] = [
  ["unit", "Unit cost (locked close)"],
  ["ups", "UPS by item series & zone"],
  ["scl", "Saddle Creek PPL"],
  ["ns", "NetSuite check (Refresh)"],
];

export function SupplyChainPortal() {
  const [tab, setTab] = useState<Tab>("unit");
  const nav = (
    <nav className="mx-auto flex max-w-7xl flex-wrap gap-1 px-4 pt-4 text-sm sm:px-6" aria-label="Portal sections">
      {TABS.map(([k, label]) => (
        <button key={k} onClick={() => setTab(k)} aria-current={tab === k ? "page" : undefined}
          className={`rounded-t border border-b-0 px-3 py-1.5 ${tab === k ? "border-sc-navy bg-sc-navy text-white" : "border-sc-rule bg-sc-mist text-sc-blue hover:bg-white"}`}>
          {label}
        </button>
      ))}
    </nav>
  );
  if (tab !== "unit")
    return (
      <>
        {nav}
        <Shell>
          <header className="border-b-2 border-sc-navy pb-3">
            <p className="text-xs uppercase tracking-widest text-sc-grey">Blueair · Supply Chain</p>
            <h1 className="font-display text-2xl font-semibold">{tab === "ups" ? "UPS freight by item series and zone" : tab === "scl" ? "Saddle Creek PPL by item series" : "NetSuite check: sales orders vs UPS and Saddle Creek"}</h1>
          </header>
          <div className="mt-4">{tab === "ups" ? <UpsZonePanel /> : tab === "scl" ? <SclPanel /> : <RefreshPanel />}</div>
        </Shell>
      </>
    );
  return (
    <>
      {nav}
      <UnitCostTab />
    </>
  );
}

function UnitCostTab() {
  const [payload, setPayload] = useState<UnitCostPayload | null>(null);
  const [error, setError] = useState<{ message: string; detail?: string } | null>(
    null,
  );

  useEffect(() => {
    api<UnitCostPayload>("/api/supply-chain")
      .then(setPayload)
      .catch((e: RequestError) =>
        setError({ message: e.message, detail: e.detail }),
      );
  }, []);

  if (error)
    return (
      <Shell>
        <ErrorBanner message={error.message} detail={error.detail} />
      </Shell>
    );
  if (!payload)
    return (
      <Shell>
        <Spinner label="Loading locked close data…" />
      </Shell>
    );
  return <Portal payload={payload} />;
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto max-w-7xl bg-white px-4 py-6 text-sc-navy sm:px-6">
      {children}
    </main>
  );
}

function Portal({ payload }: { payload: UnitCostPayload }) {
  const { meta, dicts } = payload;
  const rows = useMemo<SpineRow[]>(() => decode(payload), [payload]);
  const periods = meta.periods;

  const [f, setF] = useState<Filters>({
    periodFrom: periods[0],
    periodTo: periods[periods.length - 1],
    channelView: "cat",
    channel: "",
    type: "",
    series: "",
    search: "",
  });
  const [selected, setSelected] = useState<Measure[]>([...MEASURES]);
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({
    key: "units",
    desc: true,
  });
  const [limit, setLimit] = useState(PAGE);

  const set = <K extends keyof Filters>(k: K, v: Filters[K]) => {
    setLimit(PAGE);
    setF((p) => ({ ...p, [k]: v, ...(k === "channelView" ? { channel: "" } : {}) }));
  };

  const filtered = useMemo(() => filterRows(rows, f), [rows, f]);
  const agg = useMemo(
    () => aggregateSkuChannel(filtered, f.channelView),
    [filtered, f.channelView],
  );
  const tot = useMemo(() => totals(filtered), [filtered]);

  const sorted = useMemo(() => {
    const val = (a: AggRow): number | string => {
      if (sort.key === "item" || sort.key === "channel") return a[sort.key];
      if (sort.key === "units") return a.units;
      const cost =
        sort.key === "total" ? sumSelected(a, selected) : a[sort.key as Measure];
      return perUnit(cost, a.units) ?? -Infinity;
    };
    return [...agg].sort((a, b) => {
      const x = val(a);
      const y = val(b);
      const c = x < y ? -1 : x > y ? 1 : 0;
      return sort.desc ? -c : c;
    });
  }, [agg, sort, selected]);

  const monthly = useMemo(
    () =>
      periods
        .filter((p) => p >= f.periodFrom && p <= f.periodTo)
        .map((p) => ({ p, ...totals(filtered.filter((r) => r.period === p)) })),
    [filtered, periods, f.periodFrom, f.periodTo],
  );

  const channelOptions = dicts[f.channelView];
  const seriesOptions = useMemo(
    () =>
      [...new Set(rows.filter((r) => !f.type || r.type === f.type).map((r) => r.series))].sort(),
    [rows, f.type],
  );

  const toggle = (m: Measure) =>
    setSelected((s) =>
      s.includes(m) ? s.filter((x) => x !== m) : MEASURES.filter((x) => x === m || s.includes(x)),
    );

  const exportCsv = () => downloadCsv(sorted, f, meta.source_file);

  return (
    <Shell>
      {/* Header */}
      <header className="flex flex-wrap items-end justify-between gap-3 border-b-2 border-sc-navy pb-3">
        <div>
          <p className="text-xs uppercase tracking-widest text-sc-grey">
            Blueair · Supply Chain
          </p>
          <h1 className="font-display text-2xl font-semibold">
            Freight &amp; PPL cost per unit
          </h1>
          <p className="text-xs text-sc-grey">
            SKU × channel · USD · {meta.basis}
          </p>
        </div>
        <div className="flex gap-2 text-sm">
          <button
            onClick={exportCsv}
            className="rounded border border-sc-blue bg-sc-blue px-3 py-1.5 text-white hover:bg-sc-navy"
          >
            Export CSV (with formulas)
          </button>
          <Link
            href="/"
            className="rounded border border-sc-rule px-3 py-1.5 text-sc-blue hover:bg-sc-mist"
          >
            ← Matrix
          </Link>
        </div>
      </header>

      {/* Filters */}
      <section className="mt-4 grid grid-cols-2 gap-3 rounded border border-sc-rule bg-sc-mist p-3 text-sm sm:grid-cols-4 lg:grid-cols-7">
        <Select label="From" value={f.periodFrom} onChange={(v) => set("periodFrom", v)}
          options={periods.filter((p) => p <= f.periodTo).map((p) => [p, periodLabel(p)])} />
        <Select label="To" value={f.periodTo} onChange={(v) => set("periodTo", v)}
          options={periods.filter((p) => p >= f.periodFrom).map((p) => [p, periodLabel(p)])} />
        <Select label="Channel view" value={f.channelView}
          onChange={(v) => set("channelView", v as ChannelView)}
          options={[["cat", "Category Segment"], ["fcst", "Forecast Segment"]]} />
        <Select label="Channel" value={f.channel} onChange={(v) => set("channel", v)}
          options={[["", "All channels"], ...channelOptions.map((c) => [c, c] as [string, string])]} />
        <Select label="Type" value={f.type} onChange={(v) => { set("type", v); set("series", ""); }}
          options={[["", "All types"], ...dicts.type.map((c) => [c, c] as [string, string])]} />
        <Select label="Series" value={f.series} onChange={(v) => set("series", v)}
          options={[["", "All series"], ...seriesOptions.map((c) => [c, c] as [string, string])]} />
        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-sc-grey">SKU search</span>
          <input
            value={f.search}
            onChange={(e) => set("search", e.target.value)}
            placeholder="Item or series"
            className="rounded border border-sc-rule bg-white px-2 py-1.5"
          />
        </label>
      </section>

      {/* Lines in total */}
      <section className="mt-3 flex flex-wrap items-center gap-4 text-sm">
        <span className="text-xs font-medium uppercase tracking-wide text-sc-grey">
          Lines in “Total”:
        </span>
        {MEASURES.map((m) => (
          <label key={m} className="flex items-center gap-1.5">
            <input type="checkbox" checked={selected.includes(m)} onChange={() => toggle(m)}
              className="accent-[#13315c]" />
            {SHORT[m]} <span className="text-sc-grey">(GL {meta.measures[m].gl})</span>
          </label>
        ))}
      </section>

      {/* KPI tiles */}
      <section className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <Kpi label="Units" value={fmt(tot.units)} sub={`${agg.length.toLocaleString()} SKU × channel rows`} />
        {MEASURES.map((m) => (
          <Kpi key={m} label={`${SHORT[m]} $/unit`} value={rate(perUnit(tot[m], tot.units))}
            sub={`$${money(tot[m])}`} muted={!selected.includes(m)} />
        ))}
        <Kpi label="Total $/unit" value={rate(perUnit(sumSelected(tot, selected), tot.units))}
          sub={`$${money(sumSelected(tot, selected))}`} strong />
      </section>

      {/* Monthly trend */}
      <section className="mt-6">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-sc-blue">
          Monthly trend — $/unit (current filters)
        </h2>
        <div className="mt-2 overflow-x-auto">
          <table className="w-full min-w-[640px] border-collapse text-sm tabular-nums">
            <thead>
              <tr className="bg-sc-navy text-white">
                <Th left>Period</Th>
                <Th>Units</Th>
                {MEASURES.map((m) => <Th key={m}>{SHORT[m]}</Th>)}
                <Th>Total</Th>
              </tr>
            </thead>
            <tbody>
              {monthly.map((r, i) => (
                <tr key={r.p} className={i % 2 ? "bg-sc-mist/60" : ""}>
                  <Td left>{periodLabel(r.p)}</Td>
                  <Td>{fmt(r.units)}</Td>
                  {MEASURES.map((m) => <Td key={m}>{rate(perUnit(r[m], r.units))}</Td>)}
                  <Td strong>{rate(perUnit(sumSelected(r, selected), r.units))}</Td>
                </tr>
              ))}
              <tr className="border-t-2 border-sc-navy font-semibold">
                <Td left>Total</Td>
                <Td>{fmt(tot.units)}</Td>
                {MEASURES.map((m) => <Td key={m}>{rate(perUnit(tot[m], tot.units))}</Td>)}
                <Td strong>{rate(perUnit(sumSelected(tot, selected), tot.units))}</Td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <Heatmap rows={filtered} view={f.channelView} />

      {/* SKU x channel */}
      <section className="mt-6">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-sc-blue">
          SKU × channel — $ and $/unit
        </h2>
        <p className="text-xs text-sc-grey">
          $/unit = Σ cost ÷ Σ units over the selected months. Click a header to sort.
        </p>
        <div className="mt-2 overflow-x-auto">
          <table className="w-full min-w-[1100px] border-collapse text-sm tabular-nums">
            <thead>
              <tr className="bg-sc-navy text-white">
                <SortTh k="item" sort={sort} setSort={setSort} left>SKU</SortTh>
                <Th left>Series / Type</Th>
                <SortTh k="channel" sort={sort} setSort={setSort} left>Channel</SortTh>
                <SortTh k="units" sort={sort} setSort={setSort}>Units</SortTh>
                {MEASURES.map((m) => (
                  <SortTh key={m} k={m} sort={sort} setSort={setSort} colSpan={2}>
                    {SHORT[m]}
                  </SortTh>
                ))}
                <SortTh k="total" sort={sort} setSort={setSort}>Total $/u</SortTh>
              </tr>
              <tr className="bg-sc-blue text-xs text-sc-mist">
                <Th left /><Th left /><Th left /><Th />
                {MEASURES.map((m) => (
                  <FragmentPair key={m} />
                ))}
                <Th />
              </tr>
            </thead>
            <tbody>
              {sorted.slice(0, limit).map((a, i) => (
                <tr key={a.key} className={i % 2 ? "bg-sc-mist/60" : ""}
                  title={`Data Spine rows: ${a.srcRows.slice(0, 40).join(", ")}${a.srcRows.length > 40 ? " …" : ""}`}>
                  <Td left>{a.item}</Td>
                  <Td left><span className="text-sc-grey">{a.series} · {a.type}</span></Td>
                  <Td left>{a.channel}</Td>
                  <Td>{fmt(a.units)}</Td>
                  {MEASURES.map((m) => (
                    <PairCells key={m} cost={a[m]} units={a.units} muted={!selected.includes(m)} />
                  ))}
                  <Td strong>{rate(perUnit(sumSelected(a, selected), a.units))}</Td>
                </tr>
              ))}
              <tr className="border-t-2 border-sc-navy font-semibold">
                <Td left>Total</Td><Td left /><Td left />
                <Td>{fmt(tot.units)}</Td>
                {MEASURES.map((m) => (
                  <PairCells key={m} cost={tot[m]} units={tot.units} muted={!selected.includes(m)} />
                ))}
                <Td strong>{rate(perUnit(sumSelected(tot, selected), tot.units))}</Td>
              </tr>
            </tbody>
          </table>
        </div>
        {sorted.length > limit ? (
          <button onClick={() => setLimit((l) => l + PAGE)}
            className="mt-2 rounded border border-sc-rule px-3 py-1.5 text-sm text-sc-blue hover:bg-sc-mist">
            Show more ({(sorted.length - limit).toLocaleString()} remaining)
          </button>
        ) : null}
      </section>

      {/* Method + sources */}
      <section className="mt-8 grid gap-4 border-t border-sc-rule pt-4 text-xs text-sc-grey lg:grid-cols-2">
        <div>
          <h3 className="mb-1 text-sm font-semibold text-sc-blue">How each line is built</h3>
          <ul className="space-y-1.5">
            {MEASURES.map((m) => (
              <li key={m}>
                <b className="text-sc-navy">{meta.measures[m].label} (GL {meta.measures[m].gl}):</b>{" "}
                {meta.measures[m].method}
              </li>
            ))}
            <li>
              <b className="text-sc-navy">Not on SKUs:</b> GL-vs-actual timing (accruals,
              cross-charges) sits in EXPLAINED VARIANCE in the close, so SKU totals here tie
              to the allocated spine, not to the GL balance.
            </li>
          </ul>
        </div>
        <div>
          <h3 className="mb-1 text-sm font-semibold text-sc-blue">Source &amp; tie-out</h3>
          <p>
            <b className="text-sc-navy">Source:</b> {meta.source_file} → “{meta.source_tab}” tab
            ({meta.source_repo_path}, branch {meta.source_branch}). Rows read{" "}
            {meta.spine_rows_read.toLocaleString()}; {meta.rows_dropped_all_zero.toLocaleString()}{" "}
            dropped (zero units and zero on all four lines, e.g. GL 5008 IEEPA JE-only rows).
          </p>
          <p className="mt-1"><b className="text-sc-navy">Rules:</b> {meta.spec_reference}</p>
          {meta.overlay ? (
            <p className="mt-1">
              <b className="text-sc-navy">Added to PPL from the Saddle Creek bill</b> (the locked close used an accrual):{" "}
              {Object.entries(meta.overlay.ppl_added_by_period)
                .map(([p, v]) => `${periodLabel(p)} $${money(v)}`)
                .join(", ")}
              . Order-level charges on each order&apos;s item; these rows show spine row 0. The locked close is unchanged.
            </p>
          ) : null}
          <p className="mt-1">
            <b className="text-sc-navy">Tie-out:</b> {meta.tie_out.length} checks against the
            locked monthly spine CSVs; max |diff| ={" "}
            {Math.max(0, ...meta.tie_out.map((t) => Math.abs(t.diff))).toFixed(2)}.
          </p>
          <p className="mt-1">Built {meta.built_utc}. Hover a SKU row to see its Data Spine row numbers.</p>
        </div>
      </section>
    </Shell>
  );
}

/* ---------- small pieces ---------- */

function Select({ label, value, onChange, options }: {
  label: string; value: string; onChange: (v: string) => void; options: [string, string][];
}) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-xs font-medium text-sc-grey">{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)}
        className="rounded border border-sc-rule bg-white px-2 py-1.5">
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </label>
  );
}

function Kpi({ label, value, sub, strong, muted }: {
  label: string; value: string; sub?: string; strong?: boolean; muted?: boolean;
}) {
  return (
    <div className={`rounded border p-3 ${strong ? "border-sc-navy bg-sc-navy text-white" : "border-sc-rule bg-white"} ${muted ? "opacity-50" : ""}`}>
      <div className={`text-xs ${strong ? "text-sc-sky" : "text-sc-grey"}`}>{label}</div>
      <div className="mt-1 text-xl font-semibold tabular-nums">{value}</div>
      {sub ? <div className={`text-xs tabular-nums ${strong ? "text-sc-sky" : "text-sc-grey"}`}>{sub}</div> : null}
    </div>
  );
}

function Th({ children, left, colSpan }: { children?: React.ReactNode; left?: boolean; colSpan?: number }) {
  return (
    <th colSpan={colSpan} className={`whitespace-nowrap px-2 py-1.5 font-medium ${left ? "text-left" : "text-right"}`}>
      {children}
    </th>
  );
}

function SortTh({ k, sort, setSort, children, left, colSpan }: {
  k: SortKey; sort: { key: SortKey; desc: boolean };
  setSort: (s: { key: SortKey; desc: boolean }) => void;
  children: React.ReactNode; left?: boolean; colSpan?: number;
}) {
  const active = sort.key === k;
  return (
    <th colSpan={colSpan}
      className={`cursor-pointer whitespace-nowrap px-2 py-1.5 font-medium hover:bg-sc-blue ${left ? "text-left" : colSpan ? "text-center" : "text-right"}`}
      onClick={() => setSort({ key: k, desc: active ? !sort.desc : true })}>
      {children}{active ? (sort.desc ? " ▾" : " ▴") : ""}
    </th>
  );
}

function FragmentPair() {
  return (<><Th>$</Th><Th>$/unit</Th></>);
}

function Td({ children, left, strong }: { children?: React.ReactNode; left?: boolean; strong?: boolean }) {
  return (
    <td className={`whitespace-nowrap border-b border-sc-rule px-2 py-1 ${left ? "text-left" : "text-right"} ${strong ? "font-semibold text-sc-navy" : ""}`}>
      {children}
    </td>
  );
}

function PairCells({ cost, units, muted }: { cost: number; units: number; muted?: boolean }) {
  const cls = muted ? "opacity-40" : "";
  return (
    <>
      <td className={`whitespace-nowrap border-b border-sc-rule px-2 py-1 text-right ${cls}`}>{money(cost)}</td>
      <td className={`whitespace-nowrap border-b border-sc-rule px-2 py-1 text-right text-sc-blue ${cls}`}>
        {rate(perUnit(cost, units))}
      </td>
    </>
  );
}

/* ---------- CSV export: values + live Excel formulas for $/unit ---------- */
function downloadCsv(rows: AggRow[], f: Filters, source: string) {
  const esc = (v: string | number) => {
    const s = String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  // Columns: A SKU, B Series, C Type, D Channel, E Units,
  // F FreightOut$, G FreightIn$, H ReturnShip$, I PPL$,
  // J FO/u, K FI/u, L RS/u, M PPL/u, N TotalFreight/u, O Total(Freight+PPL)/u
  const head = [
    "SKU", "Series", "Type", f.channelView === "cat" ? "Category Segment" : "Forecast Segment",
    "Units", "Freight Out $ (5075)", "Freight In $ (5060)", "Return Ship $ (5077)", "PPL $ (5040)",
    "Freight Out $/unit", "Freight In $/unit", "Return Ship $/unit", "PPL $/unit",
    "Freight (Out+In+Return) $/unit", "Freight + PPL $/unit",
  ];
  const lines = [head.map(esc).join(",")];
  rows.forEach((a, i) => {
    const r = i + 2;
    const pu = (col: string) => `=IF($E${r}=0,"n/a",${col}${r}/$E${r})`;
    lines.push(
      [
        a.item, a.series, a.type, a.channel, a.units.toFixed(2),
        a.freight_out.toFixed(2), a.freight_in.toFixed(2), a.return_ship.toFixed(2), a.ppl.toFixed(2),
        pu("F"), pu("G"), pu("H"), pu("I"),
        `=IF($E${r}=0,"n/a",SUM(F${r}:H${r})/$E${r})`,
        `=IF($E${r}=0,"n/a",SUM(F${r}:I${r})/$E${r})`,
      ].map(esc).join(","),
    );
  });
  const n = rows.length + 1;
  lines.push(
    [
      "TOTAL", "", "", "", `=SUM(E2:E${n})`,
      `=SUM(F2:F${n})`, `=SUM(G2:G${n})`, `=SUM(H2:H${n})`, `=SUM(I2:I${n})`,
      ...["F", "G", "H", "I"].map((c) => `=IF(E${n + 1}=0,"n/a",${c}${n + 1}/E${n + 1})`),
      `=IF(E${n + 1}=0,"n/a",SUM(F${n + 1}:H${n + 1})/E${n + 1})`,
      `=IF(E${n + 1}=0,"n/a",SUM(F${n + 1}:I${n + 1})/E${n + 1})`,
    ].map(esc).join(","),
  );
  lines.push("");
  lines.push(esc(`Source: ${source} - Data Spine tab. Periods ${f.periodFrom} to ${f.periodTo}. $/unit = SUM(cost)/SUM(units). Filters: channel=${f.channel || "all"}, type=${f.type || "all"}, series=${f.series || "all"}, search=${f.search || "none"}.`));
  const blob = new Blob([lines.join("\n")], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const el = document.createElement("a");
  el.href = url;
  const d = new Date();
  const stamp = `${String(d.getMonth() + 1).padStart(2, "0")}.${String(d.getDate()).padStart(2, "0")}.${d.getFullYear()}`;
  el.download = `${stamp} - Supply Chain Unit Cost ${f.periodFrom} to ${f.periodTo}.csv`;
  el.click();
  URL.revokeObjectURL(url);
}

/* ---------- Heatmap: rows (channel or SKU) x month ---------- */
type HeatMetric = "units" | "total" | "total_pu" | "freight_out_pu" | "ppl_pu";
const HEAT_LABEL: Record<HeatMetric, string> = {
  units: "Units",
  total: "Freight + PPL $",
  total_pu: "Freight + PPL $/unit",
  freight_out_pu: "Freight Out $/unit",
  ppl_pu: "PPL $/unit",
};

function Heatmap({ rows, view }: { rows: SpineRow[]; view: ChannelView }) {
  const [by, setBy] = useState<"channel" | "sku">("channel");
  const [metric, setMetric] = useState<HeatMetric>("units");

  const { keys, months, cell, max, min } = useMemo(() => {
    const acc = new Map<string, Map<string, { units: number; fo: number; ppl: number; all: number }>>();
    const ms = new Set<string>();
    for (const r of rows) {
      const k = by === "channel" ? r[view] : r.item;
      ms.add(r.period);
      let m = acc.get(k);
      if (!m) acc.set(k, (m = new Map()));
      let c = m.get(r.period);
      if (!c) m.set(r.period, (c = { units: 0, fo: 0, ppl: 0, all: 0 }));
      c.units += r.units;
      c.fo += r.freight_out;
      c.ppl += r.ppl;
      c.all += r.freight_out + r.ppl + r.freight_in + r.return_ship;
    }
    // Same per-unit rule as everywhere: sum(cost) / sum(units)
    const val = (c: { units: number; fo: number; ppl: number; all: number }): number | null =>
      metric === "units" ? c.units
      : metric === "total" ? c.all
      : metric === "total_pu" ? perUnit(c.all, c.units)
      : metric === "freight_out_pu" ? perUnit(c.fo, c.units)
      : perUnit(c.ppl, c.units);
    const cell = (k: string, p: string) => {
      const c = acc.get(k)?.get(p);
      return c ? { v: val(c), units: c.units } : null;
    };
    const rank = (k: string) => [...acc.get(k)!.values()].reduce((s, c) => s + c.units, 0);
    const keys = [...acc.keys()].sort((a, b) => rank(b) - rank(a));
    const months = [...ms].sort();
    let max = 0, min = 0;
    for (const k of keys) for (const p of months) {
      const v = cell(k, p)?.v;
      if (v != null) { max = Math.max(max, v); min = Math.min(min, v); }
    }
    return { keys, months, cell, max: max || 1, min: min || -1 };
  }, [rows, view, by, metric]);

  const fmtV = (v: number) => (metric === "units" || metric === "total" ? fmt(v, 0) : fmt(v, 2));

  return (
    <section className="mt-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold uppercase tracking-wide text-sc-blue">Heatmap by month</h2>
          <p className="text-xs text-sc-grey">
            Darker blue = higher within the grid. Grey = credit. Uses all filters above. Shipment counts and UPS
            zone are not in the locked close data yet.
          </p>
        </div>
        <div className="flex gap-3 text-sm">
          <Select label="Rows" value={by} onChange={(v) => setBy(v as "channel" | "sku")}
            options={[["channel", "Channel"], ["sku", "SKU"]]} />
          <Select label="Measure" value={metric} onChange={(v) => setMetric(v as HeatMetric)}
            options={Object.entries(HEAT_LABEL) as [string, string][]} />
        </div>
      </div>
      <div className="mt-2 max-h-[34rem] overflow-auto">
        <table className="w-full border-separate border-spacing-[2px] text-xs tabular-nums">
          <thead>
            <tr>
              <th className="sticky left-0 top-0 z-20 bg-white px-2 py-1 text-left text-sc-navy">
                {by === "channel" ? "Channel" : "SKU"}
              </th>
              {months.map((m) => (
                <th key={m} className="sticky top-0 z-10 bg-white px-2 py-1 text-sc-navy">{periodLabel(m)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {keys.map((k) => (
              <tr key={k}>
                <td className="sticky left-0 z-10 whitespace-nowrap bg-white px-2 py-1 text-left">{k}</td>
                {months.map((m) => {
                  const c = cell(k, m);
                  if (!c || c.v == null) return <td key={m} />;
                  const v = c.v;
                  const pct = v >= 0 ? Math.round(8 + 82 * (v / max)) : Math.round(15 + 60 * (v / min));
                  const base = v >= 0 ? "#1f6fb2" : "#5b6770";
                  return (
                    <td key={m} title={`${k} · ${periodLabel(m)} · ${fmtV(v)} · ${fmt(c.units)} units`}
                      className="whitespace-nowrap rounded px-2 py-1 text-right"
                      style={{ background: `color-mix(in srgb, ${base} ${pct}%, white)`, color: pct > 55 ? "#fff" : undefined }}>
                      {fmtV(v)}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
