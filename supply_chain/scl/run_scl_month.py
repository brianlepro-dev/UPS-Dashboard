"""run_scl_month.py — split a Saddle Creek month when the Ontario workbook has
no 'SCL Estimate' tab (Aug/Sep 2026 billing summaries).

Uses the close build's own parser (blueair_pnl/pnl/scl.py on branch
claude/financial-close-setup-t7al79) for the invoice ('Charge Validation') and
the events ('Charge Details'); the charge-code -> GL map comes from the
October 2026 map that the close derived from the SCL Estimate tab
(secondary_inputs/2026-10/scl_charge_map.csv). A charge code that map does not
cover is printed and its amount is reported, never guessed.

    python supply_chain/scl/run_scl_month.py --close <path to blueair_pnl> \
        --period 2026-09 --ontario <xlsx> --myerstown <xlsx> --out <dir>
"""
import argparse, csv, sys
from pathlib import Path


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--close", required=True)
    ap.add_argument("--period", required=True)
    ap.add_argument("--ontario", required=True)
    ap.add_argument("--myerstown", required=True)
    ap.add_argument("--map", help="charge map csv (default: close 2026-10 map)")
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    sys.path.insert(0, a.close)
    from pnl import scl  # noqa: E402
    mp = Path(a.map or Path(a.close) / "secondary_inputs/2026-10/scl_charge_map.csv")
    cmap = {r["charge_code"]: {"gl": r["gl"], "channel": r["channel"], "description": r["description"]}
            for r in csv.DictReader(open(mp))}
    ont, mye = Path(a.ontario), Path(a.myerstown)
    invoices = {"ONTARIO": scl.invoice(ont, "ONTARIO"), "MYERSTOWN": scl.invoice(mye, "MYERSTOWN")}
    detail = scl.details(ont, "ONTARIO") + scl.details(mye, "MYERSTOWN")
    lines = invoices["ONTARIO"]["lines"] + invoices["MYERSTOWN"]["lines"]
    unmapped = sorted({r["charge_code"] for r in detail + lines if r["charge_code"] not in cmap})
    if unmapped:
        amt = sum(r["total"] for r in lines if r["charge_code"] in unmapped)
        print(f"  UNMAPPED charge codes (no GL in the October map): {unmapped}  invoice amount {amt:,.2f}")
    result = scl.split(detail, lines, cmap)
    print(scl.report(result, invoices, cmap))
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    with open(out / "scl_order_grain.csv", "w", newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=["site", "ref_id", "charge_code", "ref_date", "ref_sku", "qty", "rate", "amount"], extrasaction="ignore")
        w.writeheader(); w.writerows(result["order_level"])
    with open(out / "scl_summary.csv", "w", newline="") as fh:
        w = csv.writer(fh); w.writerow(["period", "bucket", "site", "charge_code", "gl", "ref_id", "amount"])
        for b in ("order_level", "fixed_storage", "inbound", "no_order", "invoice_only"):
            for r in result[b]:
                w.writerow([a.period, b, r["site"], r["charge_code"], cmap.get(r["charge_code"], {}).get("gl", "UNMAPPED"), r.get("ref_id", ""), r["amount"]])
    tot = {s: invoices[s]["total"] for s in invoices}
    print(f"\n  invoice totals: {tot}  sum {sum(tot.values()):,.2f}")
    return 1 if result["breaks"] else 0


if __name__ == "__main__":
    raise SystemExit(main())
