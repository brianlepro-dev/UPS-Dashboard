"""Saddle Creek bill -> PPL overlay rows for the unit-cost view.

Brian 11.06.2026, on the Aug 2026 SCL bill (not received in time for the close,
an accrual was used): "I want you to use the bill."

The locked close stays as published. In the portal, the month's Saddle Creek
order-level charges (GL 5040, from the bill, on each order's item) are ADDED to
PPL as separate rows tagged source = "Saddle Creek bill". Months listed in
PERIODS only (Sep/Oct SCL is already inside the locked PPL).

Keys: Category Segment = the SCL row's channel; Forecast Segment / Type / Series
from the locked spine row for that channel x item in Jul-Sep when exactly one
exists, else Forecast Segment = "(n/a - Saddle Creek bill)".

    python supply_chain/build_scl_overlay.py   -> supply_chain/inputs/scl_sku/ppl_overlay.csv
"""
import csv, json
from collections import defaultdict

PERIODS = {"2026-08"}


def main():
    d = json.load(open("data/supply-chain/unit_cost.json")); c = d["cols"]; D = d["dicts"]
    look = defaultdict(set)
    for r in d["rows"]:
        x = dict(zip(c, r))
        if D["period"][x["period"]] in ("2026-07", "2026-08", "2026-09"):
            look[(D["cat"][x["cat"]], D["item"][x["item"]])].add((D["fcst"][x["fcst"]], D["type"][x["type"]], D["series"][x["series"]]))
    agg = defaultdict(float)
    for r in csv.DictReader(open("supply_chain/inputs/scl_sku/scl_sku_2026.csv")):
        if r["period"] not in PERIODS:
            continue
        s = look.get((r["channel"], r["item"]))
        fcst, typ, ser = next(iter(s)) if s and len(s) == 1 else ("(n/a - Saddle Creek bill)", "", r["series"])
        agg[(r["period"], r["channel"], fcst, typ, ser, r["item"])] += float(r["amount"])
    with open("supply_chain/inputs/scl_sku/ppl_overlay.csv", "w", newline="") as fh:
        w = csv.writer(fh); w.writerow(["period", "cat", "fcst", "type", "series", "item", "ppl", "source"])
        for k, v in sorted(agg.items()):
            w.writerow([*k, round(v, 6), "Saddle Creek bill"])
    print({p: round(sum(v for k, v in agg.items() if k[0] == p), 2) for p in PERIODS})


if __name__ == "__main__":
    main()
