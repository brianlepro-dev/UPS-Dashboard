"use client";

import { useEffect, useMemo, useState } from "react";
import { api, RequestError } from "@/lib/client";
import type { RefreshResult } from "@/lib/so-match";
import { Spinner } from "./ui";

/* Refresh from NetSuite: live SO lines vs UPS + Saddle Creek (lib/so-match.ts). */

interface Status { configured: boolean; canRefresh: boolean; months: string[]; last: RefreshResult | null }

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const pl = (p: string) => `${MON[+p.slice(5) - 1]} ${p.slice(0, 4)}`;
const fmt = (n: number | undefined, dp = 2) => {
  if (n === undefined || n === null || Number.isNaN(n)) return "–";
  const s = Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp });
  return n < 0 ? `(${s})` : s;
};
const KIND: Record<string, string> = { mismatch: "Mismatch", change: "Would change", info: "Info" };
const SHOW = 200;

function Note({ children }: { children: React.ReactNode }) {
  return <div role="status" className="rounded border border-sc-rule bg-sc-mist px-4 py-3 text-sm text-sc-blue">{children}</div>;
}

export function RefreshPanel() {
  const [status, setStatus] = useState<Status | null>(null);
  const [month, setMonth] = useState("");
  const [result, setResult] = useState<RefreshResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<{ message: string; detail?: string } | null>(null);
  const [code, setCode] = useState("");

  useEffect(() => {
    api<Status>("/api/supply-chain/refresh").then((s) => {
      setStatus(s);
      setMonth((m) => m || s.months[s.months.length - 1] || "");
    }).catch((e: RequestError) => setErr({ message: e.message, detail: e.detail }));
  }, []);

  useEffect(() => {
    if (!month) return;
    setResult(null); setCode("");
    api<Status>(`/api/supply-chain/refresh?month=${month}`).then((s) => setResult(s.last)).catch(() => undefined);
  }, [month]);

  async function run() {
    setBusy(true); setErr(null);
    try {
      setResult(await api<RefreshResult>("/api/supply-chain/refresh", { method: "POST", body: JSON.stringify({ month }) }));
    } catch (e) {
      const x = e as RequestError;
      setErr({ message: x.message, detail: x.detail });
    } finally {
      setBusy(false);
    }
  }

  const rows = useMemo(() => (result ? result.flags.filter((f) => !code || f.code === code) : []), [result, code]);

  if (!status && !err) return <Spinner label="Loading…" />;
  const blocked = !status?.configured
    ? "The button needs a NetSuite token on the server, which Blueair cannot issue. Until then the check runs through Claude's NetSuite connector: ask Claude \u201crun the NetSuite check for <month>\u201d and it appears here."
    : !status.canRefresh
      ? "Your email is not on the refresh list (Azure app setting SUPPLY_CHAIN_REFRESH_USERS)."
      : "";

  return (
    <div className="space-y-5">
      <p className="text-sm text-sc-grey">
        Pulls the month&apos;s sales-order lines live from NetSuite and checks them against the UPS and Saddle Creek orders in the portal.
        Locked figures do not change: each month is fixed at the close lock. Flags show what does not match and the $ a rebuild would move.
      </p>

      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-xs font-medium text-sc-grey">UPS ship month</span>
          <select value={month} onChange={(e) => setMonth(e.target.value)} className="rounded border border-sc-rule bg-white px-2 py-1.5">
            {(status?.months ?? []).map((m) => <option key={m} value={m}>{pl(m)}</option>)}
          </select>
        </label>
        <button onClick={run} disabled={busy || Boolean(blocked) || !month}
          className="rounded bg-sc-navy px-4 py-2 text-sm font-medium text-white hover:bg-sc-blue disabled:cursor-not-allowed disabled:bg-sc-grey">
          {busy ? "Pulling from NetSuite…" : "Refresh from NetSuite"}
        </button>
        {result ? <ExportFlags result={result} /> : null}
      </div>
      {blocked ? <Note>{blocked}</Note> : null}
      {err ? <Note><b>{err.message}</b>{err.detail ? <> — {err.detail}</> : null}</Note> : null}
      {busy ? <Spinner label="Pulling four invoice months from NetSuite (about a minute)…" /> : null}

      {result ? (
        <>
          <Note>
            NetSuite pulled {new Date(result.ranAt).toLocaleString()} by {result.ranBy}: {result.netsuite.lines.toLocaleString()} order × item lines,{" "}
            {result.netsuite.orders.toLocaleString()} orders, GSV {fmt(result.netsuite.gsv)} — invoice months {result.window.map(pl).join(", ")}.
          </Note>

          {result.basis.ups_note ? <Note><b>UPS basis this month:</b> {result.basis.ups_note}</Note> : null}

          <section>
            <h2 className="mb-2 font-semibold text-sc-navy">Coverage — {pl(result.month)}</h2>
            <table className="w-full min-w-[720px] border-collapse text-sm tabular-nums">
              <thead><tr className="border-b-2 border-sc-navy text-left text-xs text-sc-grey">
                <th className="py-1">Source</th><th>Currency</th><th className="text-right">Total $</th><th className="text-right">No SO reference $</th>
                <th className="text-right">On an SO $</th><th className="text-right">SO found in NetSuite $</th><th className="text-right">% found</th>
              </tr></thead>
              <tbody>{result.coverage.map((c) => (
                <tr key={c.source + c.currency} className="border-b border-sc-rule">
                  <td className="py-1">{c.source}</td><td>{c.currency}</td><td className="text-right">{fmt(c.total)}</td><td className="text-right">{fmt(c.noRef)}</td>
                  <td className="text-right">{fmt(c.checked)}</td><td className="text-right">{fmt(c.matchedLive)}</td>
                  <td className="text-right">{c.checked ? `${((100 * c.matchedLive) / c.checked).toFixed(1)}%` : "n/a"}</td>
                </tr>))}</tbody>
            </table>
            <p className="mt-1 text-xs text-sc-grey">% found = SO found in NetSuite $ ÷ On an SO $. Total = No SO reference + On an SO.</p>
          </section>

          <section>
            <h2 className="mb-2 font-semibold text-sc-navy">Flags</h2>
            {result.summary.length === 0 ? <Note>No mismatches: every UPS and Saddle Creek order matches NetSuite.</Note> : (
              <table className="w-full min-w-[720px] border-collapse text-sm tabular-nums">
                <thead><tr className="border-b-2 border-sc-navy text-left text-xs text-sc-grey">
                  <th className="py-1">Source</th><th>Check</th><th>Type</th><th className="text-right">Orders</th><th className="text-right">USD</th><th className="text-right">CAD</th><th />
                </tr></thead>
                <tbody>{result.summary.map((s) => (
                  <tr key={s.code} className={`border-b border-sc-rule ${code === s.code ? "bg-sc-mist" : ""}`}>
                    <td className="py-1">{s.source}</td><td>{s.label}</td>
                    <td><span className={`rounded px-1.5 py-0.5 text-xs ${s.kind === "mismatch" ? "bg-sc-navy text-white" : s.kind === "change" ? "bg-sc-sky text-sc-navy" : "bg-sc-mist text-sc-grey"}`}>{KIND[s.kind]}</span></td>
                    <td className="text-right">{s.orders.toLocaleString()}</td><td className="text-right">{fmt(s.amount.USD)}</td><td className="text-right">{fmt(s.amount.CAD)}</td>
                    <td className="text-right"><button className="text-xs text-sc-mid underline" onClick={() => setCode(code === s.code ? "" : s.code)}>{code === s.code ? "all" : "show"}</button></td>
                  </tr>))}</tbody>
              </table>
            )}
          </section>

          {rows.length ? (
            <section>
              <h2 className="mb-2 font-semibold text-sc-navy">Flagged orders {rows.length > SHOW ? `(largest ${SHOW} of ${rows.length.toLocaleString()}; Export has all)` : ""}</h2>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[900px] border-collapse text-xs tabular-nums">
                  <thead><tr className="border-b-2 border-sc-navy text-left text-sc-grey">
                    <th className="py-1">Check</th><th>Sales order</th><th>UPC</th><th>Cur</th><th className="text-right">$</th><th>Detail</th>
                  </tr></thead>
                  <tbody>{rows.slice(0, SHOW).map((f, i) => (
                    <tr key={i} className="border-b border-sc-rule align-top">
                      <td className="py-1 pr-2">{f.code}</td><td className="pr-2">{f.so}</td><td className="pr-2">{f.upc}</td><td>{f.currency}</td>
                      <td className="pr-2 text-right">{fmt(f.amount)}</td><td className="text-sc-grey">{f.detail}</td>
                    </tr>))}</tbody>
                </table>
              </div>
            </section>
          ) : null}

          <p className="text-xs text-sc-grey">
            <b className="text-sc-navy">Basis:</b> UPS {result.basis.ups_file ?? "none"}; Saddle Creek {result.basis.scl_file ?? "none"}; portal split used NetSuite pull{" "}
            {result.basis.snapshot.length} files ({result.basis.snapshot[0]} … {result.basis.snapshot[result.basis.snapshot.length - 1]}).
            Query: revenue accounts 4002/4004/4009/4014, posting lines from Sales Orders, GSV = −amount, units = −quantity (same as the close pull).
          </p>
        </>
      ) : null}
    </div>
  );
}

function ExportFlags({ result }: { result: RefreshResult }) {
  function go() {
    const esc = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
    const head = ["Check", "Source", "Sales order", "UPC", "Currency", "Amount", "Detail"];
    const n = result.flags.length;
    const lines = [
      esc(`NetSuite check ${result.month} - pulled ${result.ranAt} by ${result.ranBy}; invoice months ${result.window.join(", ")}; UPS ${result.basis.ups_file}; Saddle Creek ${result.basis.scl_file}`),
      head.map(esc).join(","),
      ...result.flags.map((f) => [f.code, f.code.startsWith("UPS") ? "UPS" : "Saddle Creek", f.so, f.upc, f.currency, f.amount, f.detail].map(esc).join(",")),
      "",
      [esc("Total USD"), "", "", "", esc("USD"), `=SUMIFS(F3:F${n + 2},E3:E${n + 2},"USD")`].join(","),
      [esc("Total CAD"), "", "", "", esc("CAD"), `=SUMIFS(F3:F${n + 2},E3:E${n + 2},"CAD")`].join(","),
    ];
    const url = URL.createObjectURL(new Blob([lines.join("\r\n")], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url; a.download = `${result.ranAt.slice(5, 7)}.${result.ranAt.slice(8, 10)}.${result.ranAt.slice(0, 4)} - NetSuite check ${result.month}.csv`;
    a.click(); URL.revokeObjectURL(url);
  }
  return <button onClick={go} className="rounded border border-sc-navy px-3 py-2 text-sm text-sc-navy hover:bg-sc-mist">Export flags (CSV)</button>;
}
