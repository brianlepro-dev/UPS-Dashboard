"""Saddle Creek (SCL) PPL to SKU x channel, straight from the bill.

    python supply_chain/build_scl_sku.py

Every order-level SCL charge (Charge Details, split by the close build's
pnl/scl.py) names the NetSuite sales order (Ref ID) AND the SKU's UPC (ref_sku),
so no allocation rule is needed: the charge sits on that SO's item.

Inputs (supply_chain/inputs/):
  scl/<YYYY-MM>/*scl_order_grain*.csv   site, ref_id, charge_code, ref_date, ref_sku, qty, rate, amount
  scl/<YYYY-MM>/*scl_summary*.csv       every population of the month (for the tie-out)
  scl/*upc_item_map.csv                 NetSuite item.upccode -> item (a UPC can have several items)
  ns_so_lines/*so_item_lines_*.csv      SO x item x cseg1 GSV/units (NetSuite)
  ns_so_lines/*item_master.csv, *segment_names*.csv

Item resolution, in order (counted in the tie-out):
  1. the SO's NetSuite line whose item carries that UPC (one -> that item)
  2. SO not found in NetSuite, UPC maps to one item -> that item, channel "UNMATCHED SO"
  3. otherwise -> item "UNRESOLVED", kept in the totals
Channel = that SO line's cseg1 -> canonical Category Segment (same map as build_ups_sku).
Units for $/unit: the SO line's units, counted once per SO x item, in the first
month SCL charged it.
GL: charge_code -> GL from the October 2026 close map (scl_charge_map.csv).

Outputs supply_chain/inputs/scl_sku/:
  scl_sku_2026.csv     period, site, channel, item_id, item, series, gl, charge_code, amount, units
  scl_tieout_2026.csv  period, bucket, amount   (order-level detail = resolved + unmatched + unresolved;
                       plus the month's non-order populations from scl_summary, so the bill is whole)
"""
import csv, glob, os
from collections import defaultdict

IN = "supply_chain/inputs"
OUT = f"{IN}/scl_sku"
CANON = {
    "Amazon - US": "Wholesale : Amazon - US", "Amazon - CA": "Wholesale : Amazon - CA",
    "Club - US": "Wholesale : Club - US", "Club.com - US": "Wholesale : Club - US",
    "Omni - US": "Wholesale : Omni - US", "Brick n Mortar - US": "Wholesale : Omni - US", "Retail.com - US": "Wholesale : Omni - US",
    "Omni - CA": "Wholesale : Omni - CA", "Brick n Mortar - CA": "Wholesale : Omni - CA", "Retail.com - CA": "Wholesale : Omni - CA",
    "BTB": "Wholesale : BTB", "Other": "Wholesale : Other",
    "Pure Play - US": "Wholesale : Pure Play - US", "US - Special": "Wholesale : Pure Play - US",
    "DTC - US": "DTC : DTC - US", "DTC - CA": "DTC : DTC - CA",
    "FILTER CLUB - US": "DTC : FILTER CLUB - US", "TikTok - US": "DTC : TikTok - US", "Blueair": "DTC : DTC - US",
    "Filter Club - CA": "DTC : Filter Club - CA",
}
#: Saddle Creek's billed total per month = both sites' 'Charge Validation' Total Revenue
#: + fixed storage billed separately (run_scl / run_scl_month report). The tie-out
#: shows any gap between the detail populations and this as its own line.
BILL_TOTAL = {"2026-08": 102455.27, "2026-09": 233208.77, "2026-10": 338583.67,
              "2026-11": 524723.84}  # Nov: invoices 91799 176,361.33 + 91837 171,549.31 + storage 176,813.20 (close INPUT_LOG 12.15.2026)
SERIES_ALIAS = {"109413": "211", "113825": "DH5i", "113828": "DH5i", "113831": "DH5i"}


def latest(pattern):
    fs = sorted(glob.glob(pattern))
    return fs[-1] if fs else None


def main():
    os.makedirs(OUT, exist_ok=True)
    seg = {r["id"]: r["name"] for f in glob.glob(f"{IN}/ns_so_lines/*segment_names*.csv")
           for r in csv.DictReader(open(f)) if r["segment"] == "cseg1"}
    items = {r["item_id"]: r for f in glob.glob(f"{IN}/ns_so_lines/*item_master.csv") for r in csv.DictReader(open(f))}
    upc_items = defaultdict(set)
    upc_rows = {}
    for r in csv.DictReader(open(latest(f"{IN}/scl/*upc_item_map.csv"))):
        upc_items[r["upccode"]].add(r["item_id"])
        upc_rows[r["item_id"]] = r
    so = defaultdict(lambda: defaultdict(lambda: [0.0, 0.0, ""]))  # so -> item -> [gsv, units, cseg1]
    for f in glob.glob(f"{IN}/ns_so_lines/*so_item_lines_*.csv"):
        for r in csv.DictReader(open(f)):
            x = so[r["so_ref"]][r["item_id"]]
            x[0] += float(r["gsv"]); x[1] += float(r["units"]); x[2] = x[2] or r["cseg1_id"]
    cmap = {}
    for f in glob.glob(f"{IN}/scl/*/*scl_summary*.csv"):
        for r in csv.DictReader(open(f)):
            if r.get("gl") and r["gl"] != "UNMAPPED":
                cmap[r["charge_code"]] = r["gl"]

    def name(iid):
        r = items.get(iid) or upc_rows.get(iid) or {}
        return r.get("itemid", iid)

    def series(iid):
        r = items.get(iid) or upc_rows.get(iid) or {}
        return SERIES_ALIAS.get(r.get("itemid", ""), r.get("series", "")) or "(no series)"

    out = defaultdict(float)
    units = defaultdict(float)
    counted = set()
    tie = defaultdict(float)
    for month_dir in sorted(glob.glob(f"{IN}/scl/2026-*")):
        p = os.path.basename(month_dir)
        g = latest(f"{month_dir}/*scl_order_grain*.csv")
        for r in csv.DictReader(open(g)):
            amt = float(r["amount"]); ref = r["ref_id"].strip(); upc = r["ref_sku"].strip()
            gl = cmap.get(r["charge_code"], "UNMAPPED")
            lines = so.get(ref)
            cand = upc_items.get(upc, set())
            if lines and not upc:
                # Per-box charge with no SKU (rebuilt Myerstown OB208/OB24): one item -> it;
                # several -> split by GSV within the order (Brian's UPS rule, 11.05.2026).
                g = sum(v[0] for v in lines.values())
                parts = [(i, v[0] / g) for i, v in lines.items()] if g > 0 else []
                if parts:
                    for iid, sh in parts:
                        c1 = lines[iid][2]
                        ch = CANON.get(seg.get(c1, ""), seg.get(c1, f"cseg1 {c1}")) if c1 else "No channel on the NetSuite line"
                        out[(p, r["site"], ch, iid, gl, r["charge_code"])] += amt * sh
                        if (ref, iid) not in counted:
                            counted.add((ref, iid)); units[(p, r["site"], ch, iid)] += lines[iid][1]
                    tie[(p, "order level: per-box charge, on the order's items (GSV split if several)")] += amt
                    continue
            if lines:
                hit = [i for i in lines if i in cand]
                if len(hit) == 1:
                    iid = hit[0]; c1 = lines[iid][2]
                    ch = CANON.get(seg.get(c1, ""), seg.get(c1, f"cseg1 {c1}")) if c1 else "No channel on the NetSuite line"
                    out[(p, r["site"], ch, iid, gl, r["charge_code"])] += amt
                    tie[(p, "order level: resolved to the SO's item")] += amt
                    if (ref, iid) not in counted:
                        counted.add((ref, iid)); units[(p, r["site"], ch, iid)] += lines[iid][1]
                    continue
            if len(cand) == 1:
                iid = next(iter(cand))
                out[(p, r["site"], "UNMATCHED SO", iid, gl, r["charge_code"])] += amt
                tie[(p, "order level: SO not in NetSuite pull, item by UPC")] += amt
                continue
            out[(p, r["site"], "UNRESOLVED", "UNRESOLVED", gl, r["charge_code"])] += amt
            tie[(p, "order level: item not resolved")] += amt
        s = latest(f"{month_dir}/*scl_summary*.csv")
        for r in csv.DictReader(open(s)):
            if r["bucket"] != "order_level":
                tie[(p, f"not on orders: {r['bucket']}")] += float(r["amount"])

    with open(f"{OUT}/scl_sku_2026.csv", "w", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(["period", "site", "channel", "item_id", "item", "series", "gl", "charge_code", "amount", "units"])
        for k in sorted(out):
            p, site, ch, iid, gl, code = k
            u = units.get((p, site, ch, iid), 0.0)
            units[(p, site, ch, iid)] = 0.0  # write units once per item row group
            w.writerow([p, site, ch, iid, name(iid) if iid != "UNRESOLVED" else iid,
                        series(iid) if iid != "UNRESOLVED" else iid, gl, code, round(out[k], 4), round(u, 2)])
    for p, bill in BILL_TOTAL.items():
        got = sum(v for (pp, _), v in tie.items() if pp == p)
        tie[(p, "detail vs invoice difference (SCL query, not allocated)")] += round(bill - got, 2)
        tie[(p, "TOTAL SADDLE CREEK BILL")] = bill
    with open(f"{OUT}/scl_tieout_2026.csv", "w", newline="") as fh:
        w = csv.writer(fh); w.writerow(["period", "bucket", "amount"])
        for (p, b), v in sorted(tie.items()):
            w.writerow([p, b, round(v, 2)])
    print("wrote", OUT)


if __name__ == "__main__":
    main()
