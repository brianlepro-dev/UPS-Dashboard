"""Build the Supply Chain unit-cost dataset from a LOCKED close workbook.

Source of truth: the 'Data Spine' tab of the latest locked
'MM.DD.YYYY - PL by Channel & SKU - FINAL (LOCKED).xlsx' produced by the
financial-close build (branch claude/financial-close-setup-t7al79,
blueair_pnl/baseline/). No allocation logic is applied here: every cost is
read exactly as the close allocated it (BUILD_SPEC.md rules). This script
only selects columns, encodes them, and proves the totals tie.

Usage:
    python supply_chain/build_unit_cost.py "<locked.xlsx>" \
        [--check-csv <spine.csv> ...] [--out data/supply-chain/unit_cost.json]

Output columns per row (row = Category Segment x Forecast Segment x Type x
Series x Item x Period, the spine grain):
    units, freight_out (GL 5075), ppl (GL 5040), freight_in (GL 5060),
    return_ship (GL 5077), src_row (Excel row on Data Spine, for audit).
Per-unit is NOT stored: the portal computes SUM(cost) / SUM(units) at the
grain the user selects (weighted, never an average of per-unit rates).
"""
from __future__ import annotations

import argparse
import csv
import json
import os
from collections import defaultdict
from datetime import datetime, timezone


SHEET = "Data Spine"
HEADER_ROW = 2  # row 1 is a banner/note row in the locked files
# Header text on the Data Spine tab -> output key
DIMS = {
    "Category Segment": "cat",
    "Forecast Segment": "fcst",
    "Type": "type",
    "Series": "series",
    "Item": "item",
    "Period": "period",
}
MEASURES = {
    "Units": "units",
    "Freight Out": "freight_out",
    "PPL": "ppl",
    "Freight In": "freight_in",
    "Return Ship": "return_ship",
}
CSV_KEYS = {"units": "units", "freight_out": "freight_out", "ppl": "ppl",
            "freight_in": "freight_in", "return_ship": "return_ship"}


def locked_name(path: str) -> str:
    """Name of the LOCKED workbook: itself, or the 'Source File' recorded in the CSV copy."""
    if not path.lower().endswith(".csv"):
        return os.path.basename(path)
    with open(path, newline="") as fh:
        return next(csv.DictReader(fh))["Source File"]


def read_spine_csv(path: str):
    """The Data Spine copied into this repo by export_locked_spine.py (same headers + Source Row)."""
    rows = []
    for r in csv.DictReader(open(path, newline="")):
        if r["Period"] in (None, ""):
            continue
        rec = {k: str(r[h]).strip() for h, k in DIMS.items()}
        for h, k in MEASURES.items():
            rec[k] = round(float(r[h] or 0), 6)
        rec["src_row"] = int(r["Source Row"])
        rows.append(rec)
    return rows


def read_spine(path: str):
    if path.lower().endswith(".csv"):
        return read_spine_csv(path)
    import openpyxl
    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    ws = wb[SHEET]
    header = None
    rows = []
    for r_idx, row in enumerate(ws.iter_rows(values_only=True), start=1):
        if r_idx < HEADER_ROW:
            continue
        if r_idx == HEADER_ROW:
            header = [str(c).strip() if c is not None else "" for c in row]
            missing = [h for h in list(DIMS) + list(MEASURES) if h not in header]
            if missing:
                raise SystemExit(f"Data Spine header missing: {missing}")
            col = {h: header.index(h) for h in list(DIMS) + list(MEASURES)}
            continue
        if row[col["Period"]] in (None, ""):
            continue
        rec = {k: ("" if row[col[h]] is None else str(row[col[h]]).strip())
               for h, k in DIMS.items()}
        for h, k in MEASURES.items():
            rec[k] = round(float(row[col[h]] or 0), 6)  # keep source precision; no per-row rounding
        rec["src_row"] = r_idx
        rows.append(rec)
    return rows


def drop_empty(rows):
    """Rows with zero units AND zero on all four cost lines (e.g. the GL 5008
    IEEPA JE/Adj-only rows) carry nothing for this portal. Counted, not hidden."""
    keep = [r for r in rows if any(r[k] for k in MEASURES.values())]
    return keep, len(rows) - len(keep)


def totals_by_period(rows):
    t = defaultdict(lambda: defaultdict(float))
    for r in rows:
        for k in MEASURES.values():
            t[r["period"]][k] += r[k]
    return t


def tie_to_csv(rows, csv_paths):
    """Each locked monthly spine.csv must equal the workbook for its period."""
    wb_tot = totals_by_period(rows)
    results = []
    for p in csv_paths:
        c = defaultdict(lambda: defaultdict(float))
        with open(p, newline="") as fh:
            for r in csv.DictReader(fh):
                for k in CSV_KEYS:
                    c[r["period"]][k] += float(r[k] or 0)
        for period, vals in c.items():
            for k, v in vals.items():
                diff = round(wb_tot[period][k] - v, 2)
                results.append({"csv": os.path.basename(os.path.dirname(p)) + "/" + os.path.basename(p),
                                "period": period, "measure": k,
                                "workbook": round(wb_tot[period][k], 2),
                                "csv_total": round(v, 2), "diff": diff})
    bad = [r for r in results if abs(r["diff"]) > 0.05]
    if bad:
        raise SystemExit("TIE FAILED:\n" + json.dumps(bad, indent=1))
    return results


def encode(rows, source_file, ties, source_ref="claude/financial-close-setup-t7al79"):
    dims = list(DIMS.values())
    dicts = {d: sorted({r[d] for r in rows}) for d in dims}
    idx = {d: {v: i for i, v in enumerate(dicts[d])} for d in dims}
    cols = dims + list(MEASURES.values()) + ["src_row"]
    data = [[idx[c][r[c]] if c in idx else r[c] for c in cols] for r in rows]
    tot = totals_by_period(rows)
    return {
        "meta": {
            "title": "Supply Chain Unit Cost - Freight & PPL",
            "source_file": locked_name(source_file),
            "source_tab": SHEET,
            "source_repo_path": "blueair_pnl/baseline/" + locked_name(source_file),
            "source_branch": source_ref,
            "copied_to": source_file if source_file.lower().endswith(".csv") else None,
            "built_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "periods": sorted(tot),
            "basis": "USD, management basis, unaudited. NetSuite acct 66616 (US).",
            "measures": {
                "freight_out": {"label": "Freight Out", "gl": "5075",
                                 "method": "UPS invoice db (net col 52, by ship date, SO->channel); UPS parcel = DTC only. Non-UPS wholesale carrier bills allocated per Brian. GL-vs-db timing sits in EXPLAINED VARIANCE, not on SKUs."},
                "ppl": {"label": "PPL (Pick/Pack/Label - Fulfillment)", "gl": "5040",
                        "method": "GXO / Saddle Creek 3PL billing by channel + inbound container receiving allocated by unit volume (excl. DI). DI channels carry $0."},
                "freight_in": {"label": "Freight In", "gl": "5060",
                               "method": "GL actual allocated PER NON-DI UNIT (DI channels $0). A spread, not shipment-specific."},
                "return_ship": {"label": "Return Ship", "gl": "5077",
                                "method": "Jul 2026+: UPS db returns (DTC-US / DTC-CA) + GXO returns processing; H1 2026: per non-DI unit. Accruals sit in EXPLAINED VARIANCE."},
            },
            "spec_reference": "blueair_pnl/docs/BUILD_SPEC.md (Freight Out 5075, Return Ship 5077, Fulfillment 5040, per-non-DI-unit lines, DI zero-cost rule)",
            "tie_out": ties,
            "period_totals": {p: {k: round(v, 2) for k, v in tot[p].items()} for p in sorted(tot)},
        },
        "dicts": dicts,
        "cols": cols,
        "rows": data,
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("workbook")
    ap.add_argument("--check-csv", nargs="*", default=[])
    ap.add_argument("--out", default="data/supply-chain/unit_cost.json")
    ap.add_argument("--source-ref", default="claude/financial-close-setup-t7al79",
                    help="repo/branch @ commit the LOCKED workbook came from (logged in INPUT_LOG.md)")
    ap.add_argument("--overlay", help="PPL overlay rows (build_scl_overlay.py): added AFTER the tie-out, tagged, src_row 0")
    a = ap.parse_args()
    all_rows = read_spine(a.workbook)
    rows, dropped = drop_empty(all_rows)
    ties = tie_to_csv(rows, a.check_csv)
    overlay_tot = {}
    if a.overlay:
        for r in csv.DictReader(open(a.overlay)):
            rows.append({"cat": r["cat"], "fcst": r["fcst"], "type": r["type"], "series": r["series"],
                         "item": r["item"], "period": r["period"], "units": 0.0, "freight_out": 0.0,
                         "ppl": float(r["ppl"]), "freight_in": 0.0, "return_ship": 0.0, "src_row": 0})
            overlay_tot[r["period"]] = round(overlay_tot.get(r["period"], 0.0) + float(r["ppl"]), 2)
    out = encode(rows, a.workbook, ties, a.source_ref)
    out["meta"]["overlay"] = {"source": "Saddle Creek bill (GL 5040 order-level), Brian 11.06.2026: 'I want you to use the bill.' Rows with spine row 0.",
                              "ppl_added_by_period": overlay_tot} if overlay_tot else None
    out["meta"]["spine_rows_read"] = len(all_rows)
    out["meta"]["rows_dropped_all_zero"] = dropped
    os.makedirs(os.path.dirname(a.out), exist_ok=True)
    with open(a.out, "w") as fh:
        json.dump(out, fh, separators=(",", ":"))
    print(f"read={len(all_rows)} dropped_all_zero={dropped} rows={len(rows)} periods={out['meta']['periods']} tie_checks={len(ties)} -> {a.out}")
    for p, v in out["meta"]["period_totals"].items():
        print(p, v)


if __name__ == "__main__":
    main()
