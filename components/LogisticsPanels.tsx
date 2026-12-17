"use client";

import { useEffect, useMemo, useState } from "react";
import { api, RequestError } from "@/lib/client";
import { ErrorBanner, Spinner } from "./ui";

/* Columnar payload from supply_chain/build_portal_data.py */
interface Payload {
  meta: { source: string; rule: string; tieout: Record<string, string>[]; coverage?: Record<string, string>[] };
  dims: string[];
  measures: string[];
  dicts: Record<string, string[]>;
  rows: (number)[][];
}
type Row = Record<string, string | number>;

function decode(p: Payload): Row[] {
  return p.rows.map((r) => {
    const o: Row = {};
    p.dims.forEach((d, i) => (o[d] = p.dicts[d][r[i]]));
    p.measures.forEach((m, j) => (o[m] = r[p.dims.length + j]));
    return o;
  });
}

function usePayload(url: string) {
  const [data, setData] = useState<Payload | null>(null);
  const [err, setErr] = useState<{ message: string; detail?: string } | null>(null);
  useEffect(() => {
    api<Payload>(url).then(setData).catch((e: RequestError) => setErr({ message: e.message, detail: e.detail }));
  }, [url]);
  return { data, err };
}

/* Big4 formatting: negatives in parentheses, no colour */
const fmt = (n: number | null | undefined, dp = 0) => {
  if (n === null || n === undefined || Number.isNaN(n)) return "n/a";
  const s = Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp });
  return n < 0 ? `(${s})` : s;
};
const per = (a: number, b: number) => (b > 0 ? a / b : null);
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const pl = (p: string) => (p === "ALL" ? "All months" : `${MON[+p.slice(5) - 1]} ${p.slice(0, 4)}`);

function Sel({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: [string, string][] }) {
  return (
    <label className="flex flex-col gap-1 text-sm">
      <span className="text-xs font-medium text-sc-grey">{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)} className="rounded border border-sc-rule bg-white px-2 py-1.5">
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </label>
  );
}

function heat(v: number | null, max: number) {
  if (v === null || v <= 0) return undefined;
  const pct = Math.round(8 + 82 * Math.min(1, v / max));
  return { background: `color-mix(in srgb, #1f6fb2 ${pct}%, white)`, color: pct > 55 ? "#fff" : undefined };
}

const TH = "sticky top-0 z-10 whitespace-nowrap bg-sc-navy px-2 py-1.5 text-right font-medium text-white";
const TD = "whitespace-nowrap border-b border-sc-rule px-2 py-1 text-right";

/* ---------------- UPS by item series and zone ---------------- */
export function UpsZonePanel() {
  const { data, err } = usePayload("/api/supply-chain/ups");
  const rows = useMemo(() => (data ? decode(data) : []), [data]);
  const [cur, setCur] = useState("USD");
  const [st, setSt] = useState("SHP");
  const [per_, setPer] = useState("ALL");
  const [ch, setCh] = useState("All");
  const [series, setSeries] = useState("");
  const [basis, setBasis] = useState("All");
  const [metric, setMetric] = useState<"per_unit" | "per_pkg" | "ups_net" | "packages">("per_unit");

  const base = useMemo(() => rows.filter((r) => r.currency === cur && r.ship_type === st && (per_ === "ALL" || r.period === per_) && (ch === "All" || r.channel === ch) && (basis === "All" || r.basis === basis)), [rows, cur, st, per_, ch, basis]);
  const periods = useMemo(() => [...new Set(rows.map((r) => r.period as string))].sort(), [rows]);
  const channels = useMemo(() => [...new Set(rows.filter((r) => r.currency === cur).map((r) => r.channel as string))].sort(), [rows, cur]);
  const bySeries = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of base) m.set(r.series as string, (m.get(r.series as string) ?? 0) + (r.ups_net as number));
    return [...m.entries()].sort((a, b) => b[1] - a[1]).map((e) => e[0]);
  }, [base]);
  const real = bySeries.filter((s) => s !== "UNMATCHED" && s !== "NO GSV");
  const pick = series && bySeries.includes(series) ? series : real[0] ?? "";
  const zones = useMemo(() => [...new Set(base.map((r) => r.zone as string))].sort(), [base]);
  const cell = useMemo(() => {
    const m = new Map<string, { p: number; n: number; u: number }>();
    for (const r of base) {
      const k = `${r.series}|${r.zone}`;
      const a = m.get(k) ?? { p: 0, n: 0, u: 0 };
      a.p += r.packages as number; a.n += r.ups_net as number; a.u += r.units as number;
      m.set(k, a);
    }
    return m;
  }, [base]);
  const val = (a?: { p: number; n: number; u: number }) =>
    !a ? null : metric === "per_unit" ? per(a.n, a.u) : metric === "per_pkg" ? per(a.n, a.p) : metric === "ups_net" ? a.n : a.p;
  const top = real.slice(0, 40);
  const vals = top.flatMap((s) => zones.map((z) => val(cell.get(`${s}|${z}`)))).filter((v): v is number => v !== null && v > 0).sort((a, b) => a - b);
  const max = vals.length ? vals[Math.floor(vals.length * 0.95)] : 1;
  const dp = metric === "per_unit" || metric === "per_pkg" ? 2 : 0;

  if (err) return <ErrorBanner message={err.message} detail={err.detail} />;
  if (!data) return <Spinner label="Loading UPS data…" />;
  return (
    <div className="flex flex-col gap-4">
      <p className="text-xs text-sc-grey">{data.meta.rule} Currency as billed (US = USD, Canada = CAD); no FX.</p>
      <div className="grid grid-cols-2 gap-3 rounded border border-sc-rule bg-sc-mist p-3 sm:grid-cols-3 lg:grid-cols-7">
        <Sel label="Country" value={cur} onChange={setCur} options={[["USD", "US (USD)"], ["CAD", "Canada (CAD)"]]} />
        <Sel label="Ship type" value={st} onChange={setSt} options={[["SHP", "Outbound"], ["RTN", "Returns"], ["ADJ", "Adjustments"]]} />
        <Sel label="Month" value={per_} onChange={setPer} options={[["ALL", "All months"], ...periods.map((p) => [p, pl(p)] as [string, string])]} />
        <Sel label="Channel" value={ch} onChange={setCh} options={[["All", "All channels"], ...channels.map((c) => [c, c] as [string, string])]} />
        <Sel label="Allocation basis" value={basis} onChange={setBasis} options={[["All", "All"], ["GSV share", "GSV share"], ["units ($0 order)", "Units ($0 orders)"]]} />
        <Sel label="Item series (table)" value={pick} onChange={setSeries} options={bySeries.map((s) => [s, s] as [string, string])} />
        <Sel label="Heatmap measure" value={metric} onChange={(v) => setMetric(v as typeof metric)} options={[["per_unit", "$ per unit"], ["per_pkg", "$ per package"], ["ups_net", "UPS $"], ["packages", "Packages"]]} />
      </div>

      <section>
        <h2 className="text-sm font-semibold uppercase tracking-wide text-sc-blue">{pick} by zone</h2>
        <div className="mt-2 overflow-x-auto">
          <table className="w-full min-w-[560px] border-collapse text-sm tabular-nums">
            <thead><tr>{["Zone", "Packages", "UPS $", "$/package", "Units", "$/unit"].map((h, i) => <th key={h} className={`${TH} ${i === 0 ? "text-left" : ""}`}>{h}</th>)}</tr></thead>
            <tbody>
              {zones.map((z, i) => {
                const a = cell.get(`${pick}|${z}`);
                if (!a) return null;
                return (
                  <tr key={z} className={i % 2 ? "bg-sc-mist/60" : ""}>
                    <td className={`${TD} text-left`}>{z}</td><td className={TD}>{fmt(a.p)}</td><td className={TD}>{fmt(a.n)}</td>
                    <td className={TD}>{fmt(per(a.n, a.p), 2)}</td><td className={TD}>{fmt(a.u)}</td><td className={TD}>{fmt(per(a.n, a.u), 2)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <section>
        <h2 className="text-sm font-semibold uppercase tracking-wide text-sc-blue">Item series × zone (top 40 by UPS $)</h2>
        <div className="mt-2 max-h-[34rem] overflow-auto">
          <table className="w-full border-separate border-spacing-[2px] text-xs tabular-nums">
            <thead><tr>
              <th className="sticky left-0 top-0 z-20 bg-white px-2 py-1 text-left text-sc-navy">Item series</th>
              {zones.map((z) => <th key={z} className="sticky top-0 z-10 bg-white px-2 py-1 text-sc-navy">{z}</th>)}
            </tr></thead>
            <tbody>
              {top.map((s) => (
                <tr key={s}>
                  <td className="sticky left-0 z-10 whitespace-nowrap bg-white px-2 py-1 text-left">{s}</td>
                  {zones.map((z) => {
                    const v = val(cell.get(`${s}|${z}`));
                    return <td key={z} className="whitespace-nowrap rounded px-2 py-1 text-right" style={heat(v, max)}>{v === null ? "" : fmt(v, dp)}</td>;
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="grid gap-4 lg:grid-cols-2">
        <MiniTable title="UPS to item series tie-out" rows={data.meta.tieout} cols={[["period", "Month"], ["currency", "Cur"], ["ups_total", "UPS $"], ["allocated", "To series (GSV)"], ["zero_gsv_by_units", "$0 orders (units)"], ["unmatched", "Unmatched"], ["no_gsv", "No GSV"], ["diff", "Diff"]]} />
        <MiniTable title="Zone files vs UPS database" rows={data.meta.coverage ?? []} cols={[["period", "Month"], ["currency", "Cur"], ["zone_file_net", "Zone files $"], ["ups_db_net", "UPS db $"], ["status", "Status"]]} />
      </section>
      <p className="text-xs text-sc-grey">Source: {data.meta.source}</p>
    </div>
  );
}

/* ---------------- Saddle Creek PPL ---------------- */
export function SclPanel() {
  const { data, err } = usePayload("/api/supply-chain/scl");
  const rows = useMemo(() => (data ? decode(data) : []), [data]);
  const [per_, setPer] = useState("ALL");
  const [ch, setCh] = useState("All");
  const periods = useMemo(() => [...new Set(rows.map((r) => r.period as string))].sort(), [rows]);
  const channels = useMemo(() => [...new Set(rows.map((r) => r.channel as string))].sort(), [rows]);
  const agg = useMemo(() => {
    const m = new Map<string, { a: number; u: number }>();
    for (const r of rows) {
      if ((per_ !== "ALL" && r.period !== per_) || (ch !== "All" && r.channel !== ch)) continue;
      const x = m.get(r.series as string) ?? { a: 0, u: 0 };
      x.a += r.scl_ppl as number; x.u += r.units as number;
      m.set(r.series as string, x);
    }
    return [...m.entries()].sort((a, b) => b[1].a - a[1].a);
  }, [rows, per_, ch]);
  const tot = agg.reduce((s, [, x]) => ({ a: s.a + x.a, u: s.u + x.u }), { a: 0, u: 0 });

  if (err) return <ErrorBanner message={err.message} detail={err.detail} />;
  if (!data) return <Spinner label="Loading Saddle Creek data…" />;
  return (
    <div className="flex flex-col gap-4">
      <p className="text-xs text-sc-grey">{data.meta.rule} GL 5040, Saddle Creek only (GXO PPL is the close&apos;s PPL line on the Unit cost tab). $/unit = PPL ÷ units on the orders Saddle Creek handled.</p>
      <div className="grid grid-cols-2 gap-3 rounded border border-sc-rule bg-sc-mist p-3 sm:grid-cols-4">
        <Sel label="Month" value={per_} onChange={setPer} options={[["ALL", "All months"], ...periods.map((p) => [p, pl(p)] as [string, string])]} />
        <Sel label="Channel" value={ch} onChange={setCh} options={[["All", "All channels"], ...channels.map((c) => [c, c] as [string, string])]} />
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[480px] border-collapse text-sm tabular-nums">
          <thead><tr>{["Item series", "Saddle Creek PPL $", "Units", "$/unit"].map((h, i) => <th key={h} className={`${TH} ${i === 0 ? "text-left" : ""}`}>{h}</th>)}</tr></thead>
          <tbody>
            {agg.map(([s, x], i) => (
              <tr key={s} className={i % 2 ? "bg-sc-mist/60" : ""}>
                <td className={`${TD} text-left font-semibold`}>{s}</td><td className={TD}>{fmt(x.a)}</td><td className={TD}>{fmt(x.u)}</td><td className={TD}>{fmt(per(x.a, x.u), 2)}</td>
              </tr>
            ))}
            <tr className="border-t-2 border-sc-navy font-semibold">
              <td className={`${TD} text-left`}>Total</td><td className={TD}>{fmt(tot.a)}</td><td className={TD}>{fmt(tot.u)}</td><td className={TD}>{fmt(per(tot.a, tot.u), 2)}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <MiniTable title="Saddle Creek bill: where every dollar goes" rows={data.meta.tieout} cols={[["period", "Month"], ["bucket", "Population"], ["amount", "Amount $"]]} />
      <p className="text-xs text-sc-grey">Source: {data.meta.source}</p>
    </div>
  );
}

function MiniTable({ title, rows, cols }: { title: string; rows: Record<string, string>[]; cols: [string, string][] }) {
  const isNum = (k: string) => !["period", "currency", "bucket", "status"].includes(k);
  return (
    <section>
      <h2 className="text-sm font-semibold uppercase tracking-wide text-sc-blue">{title}</h2>
      <div className="mt-2 max-h-80 overflow-auto">
        <table className="w-full border-collapse text-xs tabular-nums">
          <thead><tr>{cols.map(([k, h]) => <th key={k} className={`${TH} ${isNum(k) ? "" : "text-left"}`}>{h}</th>)}</tr></thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i} className={i % 2 ? "bg-sc-mist/60" : ""}>
                {cols.map(([k]) => (
                  <td key={k} className={`${TD} ${isNum(k) ? "" : "text-left"}`}>
                    {k === "period" ? pl(r[k]) : isNum(k) ? (r[k] === "" ? "n/a" : fmt(+r[k], k === "diff" ? 2 : 0)) : r[k]}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
