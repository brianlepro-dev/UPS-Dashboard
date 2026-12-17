"""Build the web page's UPS and Saddle Creek data (data/supply-chain/*.json) from the
same CSVs the dashboard uses. Columnar + dictionary-encoded to keep the files small.

    python supply_chain/build_portal_data.py
"""
import csv, json
from collections import defaultdict

IN = "supply_chain/inputs"
OUT = "data/supply-chain"


def encode(rows, dims, meas, meta):
    dicts = {d: sorted({r[d] for r in rows}) for d in dims}
    idx = {d: {v: i for i, v in enumerate(dicts[d])} for d in dims}
    data = [[idx[d][r[d]] for d in dims] + [r[m] for m in meas] for r in rows]
    return {"meta": meta, "dims": dims, "measures": meas, "dicts": dicts, "rows": data}


def main():
    agg = defaultdict(lambda: [0.0, 0.0, 0.0])
    for r in csv.DictReader(open(f"{IN}/ups_sku/ups_sku_zone_2026.csv")):
        k = (r["period"], r["currency"], r["ship_type"], r["zone"], r["channel"], r["series"], r.get("basis", ""))
        a = agg[k]; a[0] += float(r["packages_alloc"]); a[1] += float(r["ups_net"]); a[2] += float(r["units"])
    rows = [dict(zip(("period", "currency", "ship_type", "zone", "channel", "series", "basis"), k),
                 packages=round(v[0], 3), ups_net=round(v[1], 4), units=round(v[2], 2)) for k, v in agg.items()]
    ups = encode(rows, ["period", "currency", "ship_type", "zone", "channel", "series", "basis"], ["packages", "ups_net", "units"],
                 {"source": "supply_chain/inputs/ups_sku/ups_sku_zone_2026.csv (build_ups_sku.py)",
                  "rule": "UPS $ per sales order split across the order's items by GSV share (Brian 11.05.2026); $0 sales orders split by units instead, tagged 'units ($0 order)' (Brian 12.17.2026); packages split the same way; units counted once per order in the month/zone with most outbound $.",
                  "tieout": list(csv.DictReader(open(f"{IN}/ups_sku/ups_sku_tieout_2026.csv"))),
                  "coverage": list(csv.DictReader(open(f"{IN}/ups_zone/ups_zone_coverage_2026.csv")))})
    json.dump(ups, open(f"{OUT}/ups_series_zone.json", "w"), separators=(",", ":"))

    sagg = defaultdict(lambda: [0.0, 0.0])
    for r in csv.DictReader(open(f"{IN}/scl_sku/scl_sku_2026.csv")):
        a = sagg[(r["period"], r["channel"], r["series"])]; a[0] += float(r["amount"]); a[1] += float(r["units"])
    srows = [dict(zip(("period", "channel", "series"), k), scl_ppl=round(v[0], 2), units=round(v[1], 2)) for k, v in sagg.items()]
    scl = encode(srows, ["period", "channel", "series"], ["scl_ppl", "units"],
                 {"source": "supply_chain/inputs/scl_sku/scl_sku_2026.csv (build_scl_sku.py)",
                  "rule": "Saddle Creek order-level charges sit on the order's item (SO + UPC from the bill); no allocation.",
                  "tieout": list(csv.DictReader(open(f"{IN}/scl_sku/scl_tieout_2026.csv")))})
    json.dump(scl, open(f"{OUT}/scl_series.json", "w"), separators=(",", ":"))
    print(len(rows), "UPS rows;", len(srows), "SCL rows")


if __name__ == "__main__":
    main()
