"""rebuild_myerstown_outbound.py — put Saddle Creek Myerstown outbound charges back
on their orders when 'Charge Details' carries none (September 2026).

Brian 11.06.2026: "map what you can".

The Myerstown workbook bills OB208 / OB24 / OB25 on 'Charge Validation' with no
order rows in 'Charge Details'. Two other tabs of the same workbook rebuild them:
  * 'Shippers'  one row per shipper (box): Ref Order # (the NetSuite SO),
                Charge Code (OB208 overpack / OB24 SPS per order) and Rate.
                -> OB208 and OB24 per order. Sep 2026: 16,248.74 and 4,631.22,
                   equal to the invoice lines to the cent.
  * 'Outbnd Details by PCN w. Inners'  one row per order x SKU: Ref Order #,
                Sku (= UPC), Shipped Qty, Sku Group9.
                -> OB25 per item at the invoice's two rates, by SCL's own SKU
                   group: ACCESSORY at the lower rate, UNIT / FILTER at the
                   higher. Sep 2026: 2,239 x 0.44 + 27,612 x 0.61 = 17,828.48,
                   equal to the invoice.
The script STOPS if any rebuilt code differs from its invoice line by > $0.05.

OB208 / OB24 rows carry no SKU (they are per box); build_scl_sku.py places them
on the order's single item, or splits a multi-item order by GSV — the rule Brian
set for UPS on 11.05.2026.

    python supply_chain/scl/rebuild_myerstown_outbound.py <site.xlsx> <period> <out.csv> [SITE]
"""
import csv, sys
from collections import defaultdict

import openpyxl


def rows(wb, name):
    r = list(wb[name].iter_rows(values_only=True))
    return [str(c).strip() if c is not None else "" for c in r[0]], r[1:]


def main():
    path, period, out = sys.argv[1:4]
    site = sys.argv[4] if len(sys.argv) > 4 else "MYERSTOWN"
    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    _, cv = rows(wb, "Charge Validation")
    invoice = defaultdict(float)
    ob25_rates = []
    for r in cv:
        code = str(r[3] or "").strip()
        if str(r[0] or "").strip().upper() == "YES" and code in ("OB208", "OB24", "OB25"):
            invoice[code] += float(r[8] or 0)
            if code == "OB25" and r[6]:
                ob25_rates.append((float(r[6]), float(r[7])))
    out_rows = []
    h, sh = rows(wb, "Shippers")
    i_so, i_code, i_rate, i_date = h.index("Ref Order #"), h.index("Charge Code"), h.index("Rate"), h.index("Ship Date")
    rebuilt = defaultdict(float)
    for r in sh:
        if not r[i_so]:
            continue
        code = str(r[i_code]).strip(); amt = float(r[i_rate] or 0)
        out_rows.append([site, str(r[i_so]).strip(), code, r[i_date], "", 1, amt, round(amt, 4)])
        rebuilt[code] += amt
    h, pcn = rows(wb, "Outbnd Details by PCN w. Inners")
    i_so, i_sku, i_q, i_g, i_d = (h.index("Ref Order #"), h.index("Sku"), h.index("Shipped Qty"),
                                  h.index("Sku Group9"), h.index("Closed Date"))
    qty_by_group = defaultdict(float)
    for r in pcn:
        if r[i_so]:
            qty_by_group[str(r[i_g]).strip().upper()] += float(r[i_q] or 0)
    # Match each invoice OB25 tier to the SKU group whose shipped qty equals the tier qty.
    rate_of = {}
    for q, rate in ob25_rates:
        g = [k for k, v in qty_by_group.items() if abs(v - q) < 0.5]
        if len(g) != 1:
            sys.exit(f"STOP: OB25 tier {q} @ {rate} matches no single SKU group {dict(qty_by_group)}")
        rate_of[g[0]] = rate
    for r in pcn:
        if not r[i_so]:
            continue
        g = str(r[i_g]).strip().upper(); q = float(r[i_q] or 0)
        amt = q * rate_of[g]
        sku = str(r[i_sku]).strip()
        if sku.endswith(".0"):
            sku = sku[:-2]
        out_rows.append([site, str(r[i_so]).strip(), "OB25", r[i_d], sku, q, rate_of[g], round(amt, 4)])
        rebuilt["OB25"] += amt
    bad = {c: (round(rebuilt[c], 2), round(invoice[c], 2)) for c in invoice if abs(rebuilt[c] - invoice[c]) > 0.05}
    if bad:
        sys.exit(f"STOP: rebuilt vs invoice differ {bad}")
    with open(out, "w", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(["site", "ref_id", "charge_code", "ref_date", "ref_sku", "qty", "rate", "amount"])
        w.writerows(out_rows)
    print(f"{period} {site} outbound rebuilt to the invoice:",
          {c: round(v, 2) for c, v in rebuilt.items()}, "total", round(sum(rebuilt.values()), 2), "->", out)


if __name__ == "__main__":
    main()
