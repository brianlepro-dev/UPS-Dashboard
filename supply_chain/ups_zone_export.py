"""ups_zone_export.py — UPS packages, zone and $ per sales order, from the RAW
UPS invoice CSVs (the files in "Raw UPS Files\\"). READ-ONLY: never touches
full.db or the raw files.

Why raw files: full.db does not store zone (ups_loader keeps 13 columns).
The existing ups_by_order export's "shipments" is COUNT(*) of charge lines
(freight + fuel + surcharges), not packages. This counts PACKAGES as distinct
tracking numbers.

Reads .csv files AND .csv files inside .zip files (as the UPS watcher does).
Months with no raw file are simply absent from the output; ups_zone_control.csv
shows exactly which months were covered.

DOUBLE-CLICK it (asks for the folder and months), or:
    python ups_zone_export.py --input "Raw UPS Files" --periods 2026-01 2026-10

Writes, per period:  ups_zone_by_order_<YYYY-MM>.csv
    period, so_ref, account, currency, ship_type, zone, packages, net_amount
and one control file:  ups_zone_control.csv  (per period x currency x
ship_type: lines, invoices, net total — to tie to ups_period_totals_*.csv)

Columns read (UPS Billing Data v2.1, 0-indexed; same map as pnl/ups_loader.py
plus zone):
    1 account · 5 invoice_number · 11 ship_date (PERIOD) · 13 tracking
    16 so_ref (falls back to 15/21-25 when 16 is not an SO, see REF_FIELDS) · 33 ZONE · 34 ship_type (SHP/RTN/ADJ/MIS) · 43 charge_category
    52 NET amount (never gross col 51)
Zone column verified 11.05.2026 on Invoice_000000Y2286A376_091226.csv:
PA->PA 002, PA->MA 004, PA->IL 005, PA->CA 008, HI 046, PR 045.

Rules kept from the close (BUILD_SPEC / DATABASE_NOTE):
  * net = col 52; period = ship-date month; Canada accounts are CAD (FX is
    applied downstream, not here).
  * Dedup on invoice_number: an invoice already read from another file is
    skipped ENTIRELY.
  * A line with no zone (ADJ / surcharge lines) takes the zone of its
    tracking number's freight line when one exists; otherwise zone = "NONE".
  * Output has NO names or addresses (raw files carry consignee PII).
"""
from __future__ import annotations

import argparse
import csv
import glob
import io
import os
import re
import zipfile
import sys
from collections import defaultdict

#: Reference fields searched for the NetSuite sales order number, in order.
#: Some shippers put a site code ("BLUE1") in field 17 (0-idx 16) and the SO in
#: the package references (0-idx 21/22) — found 11.05.2026 on the Sep Y2286A
#: invoice. First value that looks like "SO-<digits>" wins; else field 17 as is.
REF_FIELDS = (16, 15, 22, 21, 23, 24, 25)
VERSION = "2026-11-05 v5 (ref search + all date formats + diagnostic + file report)"
_SO = re.compile(r"SO-\d+")

C = {"account": 1, "invoice": 5, "ship_date": 11, "tracking": 13, "so_ref": 16,
     "zone": 33, "ship_type": 34, "charge_category": 43, "net": 52}
MIN_COLS = max(C.values()) + 1
CANADA = {"229R8R", "X993Y0"}


_ISO = re.compile(r"^(\d{4})-(\d{2})-(\d{2})")
_US = re.compile(r"^(\d{1,2})[/-](\d{1,2})[/-](\d{4})")
_YMD = re.compile(r"^(\d{4})(\d{2})(\d{2})$")


def norm_date(raw: str):
    """Same rule as pnl/ups_loader.norm_date: UPS has exported ISO, US
    (M/D/YYYY) and YYYYMMDD over the years. Unknown format -> None (counted
    and reported, never guessed)."""
    t = (raw or "").strip()
    m = _ISO.match(t)
    if m:
        return f"{m.group(1)}-{m.group(2)}-{m.group(3)}"
    m = _US.match(t)
    if m:
        return f"{m.group(3)}-{int(m.group(1)):02d}-{int(m.group(2)):02d}"
    m = _YMD.match(t)
    if m:
        return f"{m.group(1)}-{m.group(2)}-{m.group(3)}"
    return None


def so_ref_of(r) -> str:
    for i in REF_FIELDS:
        if i < len(r):
            m = _SO.search(r[i])
            if m:
                return m.group(0)
    return r[C["so_ref"]].strip()


def acct_short(raw: str) -> str:
    return raw.strip().lstrip("0") or raw.strip()


def num(s: str) -> float:
    try:
        return float(s.replace(",", "")) if s.strip() else 0.0
    except ValueError:
        return 0.0


def _csv_sources(folder: str):
    """Yield (name, text-stream) for every .csv in the folder and inside every
    .zip (the UPS watcher accepts both, so Raw UPS Files can hold either)."""
    paths = sorted(glob.glob(os.path.join(folder, "**", "*"), recursive=True))
    for f in paths:
        low = f.lower()
        if low.endswith(".csv"):
            with open(f, newline="", encoding="latin-1") as fh:
                yield os.path.basename(f), fh
        elif low.endswith(".zip"):
            with zipfile.ZipFile(f) as z:
                for n in sorted(z.namelist()):
                    if n.lower().endswith(".csv"):
                        with z.open(n) as raw:
                            yield f"{os.path.basename(f)}:{n}", io.TextIOWrapper(raw, encoding="latin-1", newline="")


FILE_REPORT = []  # (file, lines used, short/blank lines) — written to ups_file_report.csv


def read_lines(folder: str):
    owner: dict[str, str] = {}
    skipped = defaultdict(int)
    seen_any = False
    for name, fh in _csv_sources(folder):
        seen_any = True
        used = short = 0
        for row in csv.reader(fh):
            if len(row) < MIN_COLS or row[0].strip() in ("", "Version"):
                short += 1
                continue
            used += 1
            inv = row[C["invoice"]].strip()
            first = owner.setdefault(inv, name)
            if first != name:
                skipped[name] += 1
                continue
            yield row
        FILE_REPORT.append((name, used, short))
    if not seen_any:
        sys.exit(f"No .csv or .zip files under {folder}")
    for f, n in skipped.items():
        print(f"  dedup: {n:,} lines in {f} belong to invoices already read")


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--input", help='folder of raw UPS CSVs (e.g. "Raw UPS Files")')
    ap.add_argument("--periods", nargs="*", help="YYYY-MM months to write (default: all)")
    ap.add_argument("--out", default=".", help="output folder")
    ap.add_argument("--no-pause", action="store_true", help=argparse.SUPPRESS)
    a = ap.parse_args(argv)
    interactive = a.input is None
    here = os.path.dirname(os.path.abspath(__file__))
    print(f"UPS zone export  (read-only)  version {VERSION}")
    print(f"  script folder: {here}")
    if interactive:
        default_in = os.path.join(here, "Raw UPS Files")
        a.input = input(f"Folder of raw UPS files [{default_in}]: ").strip().strip('"') or default_in
        p = input("Months, e.g. 2026-01 2026-02 ... (blank = all months found): ").strip()
        a.periods = p.split() if p else None
        if a.out == ".":
            a.out = here
    if not os.path.isdir(a.input):
        raise SystemExit(f"Folder not found: {a.input}")
    n_files = sum(1 for f in glob.glob(os.path.join(a.input, "**", "*"), recursive=True)
                  if f.lower().endswith((".csv", ".zip")))
    print(f"  reading {n_files} .csv/.zip file(s) from {a.input} ...")
    others = defaultdict(int)
    for f in glob.glob(os.path.join(a.input, "**", "*"), recursive=True):
        ext = os.path.splitext(f)[1].lower()
        if os.path.isfile(f) and ext not in (".csv", ".zip"):
            others[ext or "(no extension)"] += 1
    if others:
        print(f"  NOT READ (only .csv and .zip are UPS billing data): {dict(others)}")

    rows = list(read_lines(a.input))
    # Pass 1: zone per tracking number, from lines that carry one.
    zone_of: dict[str, str] = {}
    for r in rows:
        z, t = r[C["zone"]].strip(), r[C["tracking"]].strip()
        if t and z and z != "000" and t not in zone_of:
            zone_of[t] = z

    bad_dates = defaultdict(int)
    acct_month = defaultdict(lambda: [0, 0.0])
    outside = defaultdict(int)
    print(f"  {len(rows):,} invoice lines read")
    no_so = defaultdict(lambda: [0, 0.0])
    diag = []
    agg = defaultdict(lambda: [set(), 0.0])  # key -> [tracking set, net]
    ctl = defaultdict(lambda: [0, set(), 0.0])
    for r in rows:
        iso = norm_date(r[C["ship_date"]])
        if not iso:
            bad_dates[r[C["ship_date"]].strip()[:20]] += 1
            continue
        period = iso[:7]
        if a.periods and period not in a.periods:
            outside[period] += 1
            continue
        acct = acct_short(r[C["account"]])
        am = acct_month[(acct, period)]; am[0] += 1; am[1] += num(r[C["net"]])
        cur = "CAD" if acct in CANADA else "USD"
        st = r[C["ship_type"]].strip() or "NONE"
        t = r[C["tracking"]].strip()
        z = r[C["zone"]].strip()
        if not z or z == "000":
            z = zone_of.get(t, z or "NONE")
        net = num(r[C["net"]])
        ref = so_ref_of(r)
        if not ref.startswith("SO-") and r[C["ship_type"]].strip() == "SHP":
            nk = (acct, ref[:12]); no_so[nk][0] += 1; no_so[nk][1] += net
            if len(diag) < 300:
                diag.append([period, acct, st] + [r[i] if i < len(r) else "" for i in range(14, 26)])
        k = (period, ref, acct, cur, st, z)
        if t:
            agg[k][0].add(t)
        agg[k][1] += net
        c = ctl[(period, cur, st)]
        c[0] += 1
        c[1].add(r[C["invoice"]].strip())
        c[2] += net

    print("\n  read by account / ship month (lines, net):")
    for (acct_, per_), (n_, v_) in sorted(acct_month.items()):
        print(f"    {acct_:<11} {per_}  {n_:>9,}  {v_:>14,.2f}")
    other = [n for n, u, sh in FILE_REPORT if u == 0]
    if other:
        print(f"\n  {len(other)} file(s) gave NO usable UPS lines (wrong format or not a UPS billing file), e.g. {other[:5]}")
    with open(os.path.join(a.out if a.out != "." else here, "ups_file_report.csv"), "w", newline="") as fh:
        w = csv.writer(fh); w.writerow(["file", "ups_lines_used", "other_lines_skipped"]); w.writerows(FILE_REPORT)
    print("  wrote ups_file_report.csv (every file read, and how many UPS lines it gave)")
    if bad_dates:
        print(f"  SKIPPED {sum(bad_dates.values()):,} lines with an unreadable ship date, e.g. {list(bad_dates)[:3]}")
    if outside:
        print("  lines in months you did not ask for:", dict(sorted(outside.items())))
    os.makedirs(a.out, exist_ok=True)
    by_period = defaultdict(list)
    for (period, so, acct, cur, st, z), (trk, net) in agg.items():
        by_period[period].append([period, so, acct, cur, st, z,
                                  len(trk) if st in ("SHP", "RTN") else 0, round(net, 2)])
    for period, out in sorted(by_period.items()):
        path = os.path.join(a.out, f"ups_zone_by_order_{period}.csv")
        with open(path, "w", newline="") as fh:
            w = csv.writer(fh)
            w.writerow(["period", "so_ref", "account", "currency", "ship_type", "zone",
                        "packages", "net_amount"])
            w.writerows(sorted(out))
        print(f"  wrote {path}  ({len(out):,} rows)")
    with open(os.path.join(a.out, "ups_zone_control.csv"), "w", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(["period", "currency", "ship_type", "lines", "invoices", "net_amount"])
        for (p, cur, st), (n, inv, net) in sorted(ctl.items()):
            w.writerow([p, cur, st, n, len(inv), round(net, 2)])
    print("  wrote ups_zone_control.csv — tie it to ups_period_totals_<month>.csv")
    with open(os.path.join(a.out, "ups_ref_diagnostic.csv"), "w", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(["period", "account", "ship_type"] + [f"field_{i + 1}" for i in range(14, 26)])
        w.writerows(diag)
    top = sorted(no_so.items(), key=lambda kv: -abs(kv[1][1]))[:5]
    if top:
        print("  outbound lines with no SO number (account, reference): ",
              "; ".join(f"{k[0]} {k[1]!r} {v[0]:,} lines {v[1]:,.0f}" for k, v in top))
        print("  wrote ups_ref_diagnostic.csv (reference fields 15-26 of up to 300 such lines; no names/addresses)")
    if not by_period:
        print("  NOTE: no rows matched those months. Check the months typed and the files' ship dates.")
    print(f"  output folder: {os.path.abspath(a.out)}")
    return 0


if __name__ == "__main__":
    # Double-clicked: keep the window open on success AND on any error,
    # so a failure is shown instead of the window just vanishing.
    pause = len(sys.argv) == 1
    code = 1
    try:
        code = main()
    except SystemExit as e:
        print(f"\nSTOPPED: {e}" if e.code not in (0, None) else "")
    except Exception:
        import traceback
        print("\nERROR — please send Claude this text:")
        traceback.print_exc()
    if pause:
        input("\nPress Enter to close.")
    sys.exit(code)
