"""build_so_match.py — the sales-order keys the portal's Refresh button checks
against live NetSuite.

    python supply_chain/build_so_match.py

Brian 12.08.2026: "Sales-order lines on a Refresh button ... ADD IT NOW - BUT FLAG
WHEN THE SO DATA DOES NOT MATCH TO THE UPS AND SCL DATA".

Writes data/supply-chain/so_match/<YYYY-MM>.json for every 2026 month the portal
carries. Read on the server only (app/api/supply-chain/refresh); never sent whole
to the browser. No consignee / address data: sales-order numbers, UPCs, $ and qty.

  ups   {so: [currency, ups_net, packages]}       same rows build_ups_sku.py allocates
                                                  (latest ups_zone_by_order file per month)
  ups_noref  {currency: net}                      UPS $ with no SO reference (cannot be checked)
  scl   {so: {upc: [amount, ob25_qty]}}           Saddle Creek order-level charges
                                                  (latest scl_order_grain per month; "" = per-box, no UPC)
  snap  {so: {item_id: [gsv, units]}}             the NetSuite lines the portal split used
                                                  (all pulled invoice months pooled, as build_ups_sku.py)
  meta  sources + totals (tie-out: ups + ups_noref = month's ups_zone file total)

Also data/supply-chain/so_match/upc_items.json  {upc: [item_id, ...]} (NetSuite item.upccode).
Stops if a month's UPS keyed + no-ref $ differs from its file total by more than $0.05.
"""
import csv, glob, json, os, re
from collections import defaultdict

IN = "supply_chain/inputs"
OUT = "data/supply-chain/so_match"
PAD10 = re.compile(r"^\d{10}$")


def key_of(ref):  # same rule as build_ups_sku.py
    ref = ref.strip()
    return f"SO-894006{int(ref):06d}" if PAD10.match(ref) else ref


def latest_per_month(pattern):
    out = {}
    for f in sorted(glob.glob(pattern)):
        out[f[-11:-4]] = f
    return out


def main():
    os.makedirs(OUT, exist_ok=True)
    snap_all = defaultdict(lambda: defaultdict(lambda: [0.0, 0.0]))
    line_files = sorted(glob.glob(f"{IN}/ns_so_lines/*so_item_lines_*.csv"))
    for f in line_files:
        for r in csv.DictReader(open(f)):
            x = snap_all[r["so_ref"]][r["item_id"]]
            x[0] += float(r["gsv"]); x[1] += float(r["units"])

    upc = defaultdict(set)
    upc_file = sorted(glob.glob(f"{IN}/scl/*upc_item_map.csv"))[-1]
    for r in csv.DictReader(open(upc_file)):
        upc[r["upccode"]].add(r["item_id"])
    json.dump({k: sorted(v) for k, v in sorted(upc.items())}, open(f"{OUT}/upc_items.json", "w"),
              separators=(",", ":"))

    ups_files = {p: f for p, f in latest_per_month(f"{IN}/ups_zone/*ups_zone_by_order_*.csv").items()
                 if p.startswith("2026")}
    scl_files = {os.path.basename(d): sorted(glob.glob(f"{d}/*scl_order_grain*.csv"))[-1]
                 for d in sorted(glob.glob(f"{IN}/scl/2026-*"))}
    for m in sorted(set(ups_files) | set(scl_files)):
        ups = {}; noref = defaultdict(float); file_total = 0.0
        if m in ups_files:
            for r in csv.DictReader(open(ups_files[m])):
                net = float(r["net_amount"]); file_total += net
                if not r["so_ref"].strip():
                    noref[r["currency"]] += net; continue
                k = key_of(r["so_ref"])
                x = ups.setdefault(k, [r["currency"], 0.0, 0.0])
                x[1] += net; x[2] += float(r["packages"])
            got = sum(v[1] for v in ups.values()) + sum(noref.values())
            if abs(got - file_total) > 0.05:
                raise SystemExit(f"STOP {m}: UPS keyed+no-ref {got:,.2f} != file {file_total:,.2f}")
        scl = defaultdict(lambda: defaultdict(lambda: [0.0, 0.0]))
        scl_total = 0.0
        if m in scl_files:
            for r in csv.DictReader(open(scl_files[m])):
                a = float(r["amount"]); scl_total += a
                x = scl[r["ref_id"].strip()][r["ref_sku"].strip()]
                x[0] += a
                if r["charge_code"] == "OB25":  # per-unit pick = shipped qty
                    x[1] += float(r["qty"])
        sos = set(ups) | set(scl)
        snap = {s: {i: [round(g, 2), round(u, 2)] for i, (g, u) in snap_all[s].items()}
                for s in sorted(sos) if s in snap_all}
        doc = {
            "meta": {
                "month": m,
                "ups_file": os.path.basename(ups_files[m]) if m in ups_files else None,
                "scl_file": os.path.basename(scl_files[m]) if m in scl_files else None,
                "ns_line_files": [os.path.basename(f) for f in line_files],
                "upc_file": os.path.basename(upc_file),
                "ups_total": round(file_total, 2),
                "scl_order_level_total": round(scl_total, 2),
            },
            "ups": {k: [c, round(n, 6), round(p, 4)] for k, (c, n, p) in sorted(ups.items())},
            "ups_noref": {c: round(v, 2) for c, v in sorted(noref.items())},
            "scl": {s: {u: [round(a, 6), q] for u, (a, q) in d.items()} for s, d in sorted(scl.items())},
            "snap": snap,
        }
        path = f"{OUT}/{m}.json"
        json.dump(doc, open(path, "w"), separators=(",", ":"))
        print(f"{m}: UPS {len(ups):,} orders {file_total:,.2f} (no ref {sum(noref.values()):,.2f}) | "
              f"SCL {len(scl):,} orders {scl_total:,.2f} | {os.path.getsize(path)/1e6:.1f} MB -> {path}")


if __name__ == "__main__":
    main()
