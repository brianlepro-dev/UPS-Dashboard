"""Roll Brian's ups_zone_export output into the two small files the dashboard reads.

    python supply_chain/build_ups_zone_summary.py --out <folder>

Reads supply_chain/inputs/ups_zone/*ups_zone_by_order_YYYY-MM.csv (latest file
per month wins by name order) and ups_zone_control_merged.csv, plus the full.db
period totals in supply_chain/inputs/ups_by_order/.

Writes:
  ups_zone_summary_2026.csv   period, currency, ship_type, zone, packages, orders, net_amount
  ups_zone_coverage_2026.csv  period, currency, zone_file_net, ups_db_net, coverage, status
Status rule (coverage = zone_file_net / ups_db_net):
  no db export -> "No database export" ; zone_file_net = 0 -> "No raw files"
  |coverage| < 5% -> "Stray lines only" (a few lines that shipped that month
  on a later invoice) ; |coverage - 1| <= 0.5% -> "Complete" ; coverage > 1.005 -> "UPS database short"
  otherwise -> "Partial"
Month check (added 12.17.2026): *ups_db_month_totals.csv (latest) holds full.db totals per
month (both currencies). month_db_net = that total; month_diff = zone month total - month_db_net.
When the per-currency export is older than the month total and no longer ties to it
(e.g. 11.05 exports before the 12.05 credits), status reads "Complete (vs month total)"
if |month_diff| / month_db_net <= 0.5%. Months after the asOf month-end read "Month in progress".
"""
import argparse, csv, glob, os
from collections import defaultdict

ZD = "supply_chain/inputs/ups_zone"
YEAR = "2026"  # outputs are the 2026 portal; earlier ship months stay in the raw archive
DB = "supply_chain/inputs/ups_by_order"


def main():
    ap = argparse.ArgumentParser(); ap.add_argument("--out", default=ZD)
    ap.add_argument("--inprogress", default="", help="YYYY-MM of a partial month (e.g. 2026-12)"); a = ap.parse_args()
    files = {}
    for f in sorted(glob.glob(os.path.join(ZD, "*ups_zone_by_order_*.csv"))):
        files[f[-11:-4]] = f
    agg = defaultdict(lambda: [0, 0.0, set()])
    for p, f in sorted(files.items()):
        for r in csv.DictReader(open(f, newline="")):
            k = (r["period"], r["currency"], r["ship_type"], r["zone"] or "NONE")
            x = agg[k]; x[0] += int(r["packages"]); x[1] += float(r["net_amount"])
            if r["so_ref"]: x[2].add(r["so_ref"])
    with open(os.path.join(a.out, "ups_zone_summary_2026.csv"), "w", newline="") as fh:
        w = csv.writer(fh); w.writerow(["period", "currency", "ship_type", "zone", "packages", "orders", "net_amount"])
        for k in sorted(agg):
            if k[0].startswith(YEAR):
                x = agg[k]; w.writerow([*k, x[0], len(x[2]), round(x[1], 2)])
    raw = defaultdict(float)
    for r in csv.DictReader(open(os.path.join(ZD, "ups_zone_control_merged.csv"))):
        raw[(r["period"], r["currency"])] += float(r["net_amount"])
    db = {}
    latest = {}  # one export per month: the latest file name wins (e.g. "11.05.2026b - ..." after a repair)
    for f in sorted(glob.glob(os.path.join(DB, "*ups_period_totals_*.csv"))):
        latest[f[-11:-4]] = f
    for p, f in latest.items():
        for r in csv.DictReader(open(f)):
            db[(p, r["currency"])] = db.get((p, r["currency"]), 0.0) + float(r["amount"])
    mt = {}
    for f in sorted(glob.glob(os.path.join(DB, "*ups_db_month_totals.csv"))):
        for r in csv.DictReader(open(f)): mt[r["period"]] = float(r["net_amount"])
    zmonth = defaultdict(float)
    for (p, c), v in raw.items(): zmonth[p] += v
    dbmonth = defaultdict(float)
    for (p, c), v in db.items(): dbmonth[p] += v
    periods = sorted(p for p in ({k[0] for k in raw} | {k[0] for k in db} | set(mt)) if p.startswith(YEAR))
    with open(os.path.join(a.out, "ups_zone_coverage_2026.csv"), "w", newline="") as fh:
        w = csv.writer(fh); w.writerow(["period", "currency", "zone_file_net", "ups_db_net", "coverage", "status", "month_db_net", "month_diff"])
        for p in periods:
            for c in ("USD", "CAD"):
                z = round(raw.get((p, c), 0.0), 2); d = db.get((p, c))
                if d is None: cov, st = "", "No database export"
                else:
                    d = round(d, 2); cov = round(z / d, 4) if d else ""
                    st = ("No raw files" if abs(z) < 1 else
                          "Stray lines only" if cov != "" and abs(cov) < 0.05 else "Complete" if cov != "" and abs(cov - 1) <= 0.005
                          else "UPS database short" if cov != "" and cov > 1.005 else "Partial")
                m = mt.get(p); md = "" if m is None else round(zmonth[p] - m, 2)
                if m is not None and p == a.inprogress: st = "Month in progress"
                elif m is not None and abs(dbmonth.get(p, 0.0) - m) > 1 and m and abs(md) / abs(m) <= 0.005:
                    st = "Complete (vs month total)"
                w.writerow([p, c, z, "" if d is None else d, cov, st, "" if m is None else round(m, 2), md])
    print("wrote summary + coverage to", a.out)


if __name__ == "__main__":
    main()
