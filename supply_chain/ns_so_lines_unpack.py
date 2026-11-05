"""Unpack a spilled NetSuite MCP result of the packed SO x item query into a CSV.

Query (one call per invoice month; ~120 order lines LISTAGG-packed per row so a
month fits in one page): revenue accounts 4002/4004/4009/4014, posting lines,
transactionline.createdfrom -> Sales Order, GSV = -tal.amount, units =
-tl.quantity, grouped by SO x item x cseg1. Same GSV basis as the close's
so_order_grain (pnl/ns_pull.py).

    python supply_chain/ns_so_lines_unpack.py <spill.txt> <YYYY-MM> <out.csv>
Fails if the packed count (sum of n) differs from the records unpacked, or if
the result had more than one page.
"""
import csv, json, sys

src, month, out = sys.argv[1:4]
d = json.loads(open(src).read())
if d.get("numberOfPages", 1) != 1 or d.get("hasNextPage"):
    sys.exit(f"{month}: result has more than one page - rerun with pageIndex")
rows, n = [], 0
for r in d["data"]:
    n += int(r["n"])
    for rec in (r["recs"] or "").split(";"):
        if not rec:
            continue
        so, cseg1, gsv, units = rec.rsplit("~", 3)
        rows.append([month, so, r["item_id"], cseg1, gsv, units])
if len(rows) != n:
    sys.exit(f"{month}: unpacked {len(rows)} != packed {n}")
with open(out, "w", newline="") as fh:
    w = csv.writer(fh)
    w.writerow(["inv_month", "so_ref", "item_id", "cseg1_id", "gsv", "units"])
    w.writerows(rows)
print(f"{month}: {len(rows):,} SO x item lines, GSV {sum(float(r[4]) for r in rows):,.2f} -> {out}")
