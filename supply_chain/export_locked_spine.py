"""Copy the 'Data Spine' tab of a LOCKED close workbook into this repo as CSV.

Run once per month lock (the close build lives in repo blueair-pnl-item-series):

    python supply_chain/export_locked_spine.py "<MM.DD.YYYY - PL by Channel & SKU - FINAL (LOCKED).xlsx>"

Writes supply_chain/inputs/pnl_spine/<MM.DD.YYYY> - data_spine.csv with the columns
build_unit_cost.py reads (same header text as the tab) + "Source Row" (the tab's
row number, for tracing a figure back to the workbook). Values are copied as-is.
Also copy that month's blueair_pnl/secondary_inputs/YYYY-MM/spine.csv to
supply_chain/inputs/pnl_spine/"YYYY-MM spine.csv" (the tie check), and log both
in supply_chain/inputs/INPUT_LOG.md with the source commit.
"""
import csv, os, sys

import openpyxl

sys.path.insert(0, os.path.dirname(__file__))
from build_unit_cost import DIMS, HEADER_ROW, MEASURES, SHEET  # noqa: E402

OUT = "supply_chain/inputs/pnl_spine"


def main():
    src = sys.argv[1]
    name = os.path.basename(src)
    out = os.path.join(OUT, f"{name[:10]} - data_spine.csv")
    ws = openpyxl.load_workbook(src, read_only=True, data_only=True)[SHEET]
    cols = list(DIMS) + list(MEASURES)
    n = 0
    with open(out, "w", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(cols + ["Source Row", "Source File"])
        for r_idx, row in enumerate(ws.iter_rows(values_only=True), start=1):
            if r_idx < HEADER_ROW:
                continue
            if r_idx == HEADER_ROW:
                header = [str(c).strip() if c is not None else "" for c in row]
                idx = [header.index(c) for c in cols]
                continue
            vals = [row[i] for i in idx]
            if vals[cols.index("Period")] in (None, ""):
                continue
            w.writerow(["" if v is None else v for v in vals] + [r_idx, name if n == 0 else ""])
            n += 1
    print(n, "rows ->", out)


if __name__ == "__main__":
    main()
