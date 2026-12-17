"""UPS freight to SKU x channel x zone, on Brian's rule (11.05.2026):
"UPS cost to SKU - if an order has multi SKU, allocate the $ based on the GSV".

    python supply_chain/build_ups_sku.py --out supply_chain/inputs/ups_sku

Inputs (all archived under supply_chain/inputs/):
  ups_zone/*ups_zone_by_order_YYYY-MM.csv   UPS raw invoices by SO x zone (latest file per month)
  ns_so_lines/*so_item_lines_*.csv          NetSuite invoice lines by SO x item: GSV, units, cseg1
  ns_so_lines/*item_master.csv              item -> name, series
  ns_so_lines/*segment_names*.csv           cseg1 id -> leaf name

Rules (each one counted in the tie-out, nothing dropped):
  1. SO key: UPS ref as written. A 10-digit zero-padded ref (Canada accounts
     write 0000549219) is NetSuite SO-894006549219 — verified in NetSuite
     11.05.2026 on 0000549219 and 0000568938.
  2. GSV share = SKU line GSV / total GSV of that SO, over every invoice month
     pulled (Dec 2025 - Nov 2026), so a late invoice still counts.
  3. UPS $ and packages on the SO are split by that share. Packages therefore
     become fractional ("allocated packages").
  4. SO not found in NetSuite -> bucket "UNMATCHED". SO found but total GSV <= 0
     ($0 sales order): split by the order's UNITS instead (Brian 12.17.2026: "Yes"
     to "split their UPS freight across the order's items by units"), tagged
     basis = "units ($0 order)" so the GSV-split figures stay visible on their own.
     A $0 order with no units either -> bucket "NO GSV".
  5. Units for $/unit: an SO's SKU units are counted ONCE, in the month and zone
     that carry most of its outbound (SHP) UPS $ — so a two-shipment order
     does not double its units.
  6. Channel = line cseg1 -> canonical Category Segment (close's config/mapping
     CSEG1_CANON; "Filter Club - CA" -> "DTC : Filter Club - CA").
  7. Currency kept as billed (US accounts USD, Canada accounts CAD). No FX.

Outputs:
  ups_sku_zone_2026.csv   period, currency, ship_type, zone, channel, item, series, basis,
                          packages_alloc, ups_net, units
  ups_sku_tieout_2026.csv period, currency, ups_total, allocated, zero_gsv_by_units, unmatched, no_gsv, diff
"""
import argparse, csv, glob, os, re
from collections import defaultdict

IN = "supply_chain/inputs"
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
#: Close build config/mapping.SERIES_ALIAS_BY_ITEM (keyed by NetSuite item name),
#: so series here match the P&L: 109413 -> "211"; 113825/113828/113831 -> "DH5i".
SERIES_ALIAS = {"109413": "211", "113825": "DH5i", "113828": "DH5i", "113831": "DH5i"}
PAD10 = re.compile(r"^\d{10}$")
ZERO = "units ($0 order)"  # basis tag, Brian 12.17.2026


def latest_per_month(pattern):
    out = {}
    for f in sorted(glob.glob(pattern)):
        out[f[-11:-4]] = f
    return out


def key_of(ref):
    ref = ref.strip()
    if PAD10.match(ref):
        return f"SO-894006{int(ref):06d}"
    return ref


def main():
    ap = argparse.ArgumentParser(); ap.add_argument("--out", default=f"{IN}/ups_sku"); a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    seg = {}
    for f in glob.glob(f"{IN}/ns_so_lines/*segment_names*.csv"):
        for r in csv.DictReader(open(f)):
            if r["segment"] == "cseg1":
                seg[r["id"]] = r["name"]
    items = {r["item_id"]: r for f in glob.glob(f"{IN}/ns_so_lines/*item_master.csv") for r in csv.DictReader(open(f))}
    for r in items.values():
        r["series"] = SERIES_ALIAS.get(r["itemid"], r["series"]) or "(no series)"
    so = defaultdict(lambda: defaultdict(lambda: [0.0, 0.0]))  # so -> (item, cseg1) -> [gsv, units]
    for f in glob.glob(f"{IN}/ns_so_lines/*so_item_lines_*.csv"):
        for r in csv.DictReader(open(f)):
            x = so[r["so_ref"]][(r["item_id"], r["cseg1_id"])]
            x[0] += float(r["gsv"]); x[1] += float(r["units"])

    ups = []
    for p, f in sorted(latest_per_month(f"{IN}/ups_zone/*ups_zone_by_order_*.csv").items()):
        if p.startswith("2026"):  # 2026 portal; earlier ship months stay in the raw archive
            ups += list(csv.DictReader(open(f)))

    # Rule 5: the (period, zone) that carries most of each SO's outbound $.
    home = {}
    best = defaultdict(float)
    for r in ups:
        if r["ship_type"] == "SHP" and r["so_ref"]:
            k = key_of(r["so_ref"]); v = float(r["net_amount"])
            if v > best[k]:
                best[k] = v; home[k] = (r["period"], r["currency"], r["zone"])

    out = defaultdict(lambda: [0.0, 0.0, 0.0])
    tie = defaultdict(lambda: defaultdict(float))
    for r in ups:
        k = key_of(r["so_ref"]); net = float(r["net_amount"]); pk = float(r["packages"])
        t = tie[(r["period"], r["currency"])]; t["ups_total"] += net
        lines = so.get(k)
        base = (r["period"], r["currency"], r["ship_type"], r["zone"])
        if not lines:
            out[base + ("UNMATCHED", "UNMATCHED", "UNMATCHED", "")][1] += net
            out[base + ("UNMATCHED", "UNMATCHED", "UNMATCHED", "")][0] += pk
            t["unmatched"] += net; continue
        g = sum(v[0] for v in lines.values())
        if g <= 0:
            un = sum(v[1] for v in lines.values())
            if un <= 0:
                out[base + ("NO GSV", "NO GSV", "NO GSV", "")][1] += net
                out[base + ("NO GSV", "NO GSV", "NO GSV", "")][0] += pk
                t["no_gsv"] += net; continue
            for (item, c1), (_g, u) in lines.items():
                sh = u / un
                ch = CANON.get(seg.get(c1, ""), seg.get(c1, f"cseg1 {c1}"))
                o = out[base + (ch, item, items.get(item, {}).get("series", ""), ZERO)]
                o[0] += pk * sh; o[1] += net * sh
                t["zero_gsv_by_units"] += net * sh
            continue
        for (item, c1), (gsv, _u) in lines.items():
            sh = gsv / g
            ch = CANON.get(seg.get(c1, ""), seg.get(c1, f"cseg1 {c1}"))
            o = out[base + (ch, item, items.get(item, {}).get("series", ""), "GSV share")]
            o[0] += pk * sh; o[1] += net * sh
            t["allocated"] += net * sh
    for k, (p, cur, z) in home.items():
        lines = so.get(k)
        if not lines:
            continue
        zero = sum(v[0] for v in lines.values()) <= 0
        if zero and sum(v[1] for v in lines.values()) <= 0:
            continue
        for (item, c1), (_g, u) in lines.items():
            ch = CANON.get(seg.get(c1, ""), seg.get(c1, f"cseg1 {c1}"))
            out[(p, cur, "SHP", z, ch, item, items.get(item, {}).get("series", ""), ZERO if zero else "GSV share")][2] += u

    with open(f"{a.out}/ups_sku_zone_2026.csv", "w", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(["period", "currency", "ship_type", "zone", "channel", "item_id", "item", "series", "basis", "packages_alloc", "ups_net", "units"])
        for k in sorted(out):
            p, cur, st, z, ch, item, ser, basis = k
            pk, net, u = out[k]
            name = items.get(item, {}).get("itemid", item)
            w.writerow([p, cur, st, z, ch, item, name, ser, basis, round(pk, 4), round(net, 6), round(u, 4)])
    with open(f"{a.out}/ups_sku_tieout_2026.csv", "w", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(["period", "currency", "ups_total", "allocated", "zero_gsv_by_units", "unmatched", "no_gsv", "diff"])
        for (p, cur), t in sorted(tie.items()):
            d = t["ups_total"] - t["allocated"] - t["zero_gsv_by_units"] - t["unmatched"] - t["no_gsv"]
            w.writerow([p, cur, round(t["ups_total"], 2), round(t["allocated"], 2), round(t["zero_gsv_by_units"], 2),
                        round(t["unmatched"], 2), round(t["no_gsv"], 2), round(d, 2)])
            if abs(d) > 0.05:
                raise SystemExit(f"TIE FAILED {p} {cur}: {d}")
    print(f"rows={len(out):,} -> {a.out}")


if __name__ == "__main__":
    main()
