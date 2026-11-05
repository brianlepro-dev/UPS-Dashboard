#!/usr/bin/env python3
"""ups_loader.py — append UPS invoice bills to logistics.db, in place.

PATCHED 11.05.2026 (supply_chain/logistics_tools): one copy per invoice per run.

MONTHLY_PROCESS step 2. Runs LOCALLY, against the db on the SharePoint-synced
drive — the database is the one artefact that must never live anywhere else.

    python -m pnl.ups_loader --db database/logistics.db --input raw_ups/
    python -m pnl.ups_loader --db database/logistics.db --input raw_ups/ --dry-run

RULES (docs/BUILD_SPEC.md, "Freight Out" / DATA_DICTIONARY):
  * net = column 52, gross = column 51. Never gross.
  * Dedup on invoice_number: an invoice already in the db is skipped ENTIRELY,
    so the loader is idempotent and safe to re-run on the same folder.
  * period = the ship-date month, not the invoice month.
  * Canada accounts (X993Y0, 229R8R) are tagged CAD and converted downstream at
    the month's FX; every other account is USD.

Safety properties this loader is built around, because a freight database is
append-only and a silent error compounds every month:
  * It adapts to the columns the target table actually has, rather than
    assuming a schema.
  * It never partially writes: one transaction, all-or-nothing.
  * It normalises dates before deriving the period, so a change in UPS's export
    format cannot quietly produce garbage periods.
  * It reconciles what it read against what it wrote and prints the per-account
    per-period effect, so the append is auditable at a glance.
"""

from __future__ import annotations

import argparse
import csv
import glob
import os
import re
import sqlite3
import sys
import tempfile
import zipfile
from collections import defaultdict

#: 0-indexed CSV positions (docs/CONNECTIONS_AND_ENDPOINTS.md "UPS").
COL = {
    "account": 1, "invoice_date": 4, "invoice_number": 5, "invoice_total": 10,
    "ship_date": 11, "tracking_number": 13, "so_raw": 15, "so_ref": 16,
    "ship_type": 34, "charge_category": 43, "charge_desc": 45,
    "gross_amount": 51, "net_amount": 52,
}
MIN_COLS = max(COL.values()) + 1

KNOWN_ACCTS = ["229R8R", "X993Y0", "9A83E7", "Y2286A", "2341X8", "2349EW", "Y473Y3"]
CANADA = {"229R8R", "X993Y0"}

SCHEMA = """CREATE TABLE IF NOT EXISTS shipments(
 account TEXT, invoice_date TEXT, invoice_number TEXT, invoice_total REAL,
 ship_date TEXT, so_raw TEXT, so_ref TEXT, ship_type TEXT, charge_category TEXT,
 gross_amount REAL, net_amount REAL, acct_short TEXT, period TEXT, currency TEXT)"""

_ISO = re.compile(r"^(\d{4})-(\d{2})-(\d{2})")
_US = re.compile(r"^(\d{1,2})[/-](\d{1,2})[/-](\d{4})")
_YMD = re.compile(r"^(\d{4})(\d{2})(\d{2})$")


class LoadError(RuntimeError):
    pass


def num(value):
    try:
        return float(str(value).replace(",", "").replace("$", "").strip())
    except (TypeError, ValueError):
        return None


def norm_date(raw: str) -> str | None:
    """UPS has exported ISO, US and YYYYMMDD over the years. Normalise to ISO.

    Returning None rather than guessing matters: `period` is derived from this,
    and a mis-parsed date silently files freight in the wrong month.
    """
    text = (raw or "").strip()
    if not text:
        return None
    m = _ISO.match(text)
    if m:
        return f"{m.group(1)}-{m.group(2)}-{m.group(3)}"
    m = _US.match(text)
    if m:
        return f"{m.group(3)}-{int(m.group(1)):02d}-{int(m.group(2)):02d}"
    m = _YMD.match(text)
    if m:
        return f"{m.group(1)}-{m.group(2)}-{m.group(3)}"
    return None


def acct_short(account: str, existing: dict[str, str]) -> str:
    """Short account code, matching whatever form the db already stores.

    The seeded database holds Y473Y3 zero-padded as '0000Y473Y3'. Writing the
    bare code for new rows would split one UPS account across two identifiers.
    """
    text = (account or "").strip()
    for code in KNOWN_ACCTS:
        if code in text:
            return existing.get(code, code)
    return text


def table_columns(cur) -> list[str]:
    return [r[1] for r in cur.execute("PRAGMA table_info(shipments)")]


def iter_csv_paths(input_dir: str):
    """CSV paths under `input_dir`, extracting any .zip into a temp dir."""
    tempdirs = []
    for path in sorted(glob.glob(os.path.join(input_dir, "**", "*"), recursive=True)):
        low = path.lower()
        if low.endswith(".csv"):
            yield path
        elif low.endswith(".zip"):
            td = tempfile.mkdtemp(prefix="ups-")
            tempdirs.append(td)
            with zipfile.ZipFile(path) as z:
                z.extractall(td)
            for c in sorted(glob.glob(os.path.join(td, "**", "*.csv"), recursive=True)):
                yield c


def load(db_path: str, input_dir: str, dry_run: bool = False,
         allow_empty: bool = False) -> dict:
    if not os.path.isdir(input_dir):
        raise LoadError(f"input folder not found: {input_dir}")
    con = sqlite3.connect(db_path)
    cur = con.cursor()
    cur.execute(SCHEMA)
    con.commit()

    cols = table_columns(cur)
    # Only write columns this table actually has. The slim database drops
    # tracking_number / charge_desc / src_file; the full-detail one keeps them.
    write_cols = [c for c in (list(COL) + ["acct_short", "period", "currency",
                                           "src_file"]) if c in cols]
    missing = [c for c in ("invoice_number", "ship_date", "net_amount") if c not in cols]
    if missing:
        raise LoadError(f"{db_path}: table 'shipments' is missing {missing}")

    # An empty database is the one state this loader must not quietly accept.
    # It happened for real on 09.08.2026: full.db was found at 0 bytes after a
    # sync failure. Loading into it would have produced a database holding only
    # the invoices currently in the raw folder — which loads cleanly, foots to
    # its own totals, and passes the coverage control, because with no history
    # there is nothing to compare against. A history-less database that looks
    # correct is far more dangerous than one that refuses to run.
    existing = cur.execute("SELECT COUNT(*) FROM shipments").fetchone()[0]
    if existing == 0 and not allow_empty:
        con.close()
        raise LoadError(
            f"{db_path} holds no freight rows at all.\n"
            f"  This database is APPEND-ONLY, so an empty one means the file "
            f"is the wrong one, or the real one has been lost or truncated.\n"
            f"  Loading now would build a database with only the invoices in "
            f"the raw folder and none of the history — and it would look "
            f"perfectly healthy.\n"
            f"  Recover the database first. Pass --allow-empty only if you are "
            f"deliberately seeding a brand new one.")

    have = {r[0] for r in cur.execute("SELECT DISTINCT invoice_number FROM shipments")}
    existing_short = {}
    for (short,) in cur.execute("SELECT DISTINCT acct_short FROM shipments"):
        for code in KNOWN_ACCTS:
            if short and code in short:
                existing_short[code] = short

    batch: list[tuple] = []
    seen_new: set[str] = set()
    first_file: dict[str, str] = {}   # invoice -> the one file it is loaded from
    repeat_lines = 0
    #: invoice -> [stated total from col 10, running sum of net]. UPS states the
    #: invoice total on every line and it equals the sum of net — so this is a
    #: free, exact control that a file was received whole.
    invoice_check: dict[str, list] = {}
    skipped_invoices: set[str] = set()
    files = 0
    bad_rows = 0
    bad_dates: list[str] = []
    by_bucket: dict[tuple, list] = defaultdict(lambda: [0, 0.0])

    for path in iter_csv_paths(input_dir):
        files += 1
        src = os.path.basename(path)
        with open(path, newline="", encoding="utf-8", errors="replace") as fh:
            for row in csv.reader(fh):
                if len(row) < MIN_COLS:
                    continue
                invoice = row[COL["invoice_number"]].strip()
                if not invoice:
                    continue
                # An invoice already in the db is skipped whole — that, not a
                # per-line check, is what makes re-running safe. Every line of a
                # NEW invoice is kept: an invoice can carry 50,000 of them.
                if invoice in have:
                    skipped_invoices.add(invoice)
                    continue
                # FIX 11.05.2026: the same invoice is often in several zips in
                # "Raw UPS Files". `have` only knows the DATABASE, so every copy
                # read in this run was loaded (Jan 2026 went to 2.4x). Take each
                # invoice from the first file it appears in; ignore later copies.
                first = first_file.setdefault(invoice, path)
                if first != path:
                    repeat_lines += 1
                    continue
                ship = norm_date(row[COL["ship_date"]])
                if ship is None:
                    bad_rows += 1
                    if len(bad_dates) < 5:
                        bad_dates.append(row[COL["ship_date"]].strip()[:40])
                    continue
                account = row[COL["account"]].strip()
                short = acct_short(account, existing_short)
                values = {
                    "account": account,
                    "invoice_date": norm_date(row[COL["invoice_date"]]) or "",
                    "invoice_number": invoice,
                    "invoice_total": num(row[COL["invoice_total"]]),
                    "ship_date": ship,
                    "tracking_number": row[COL["tracking_number"]].strip(),
                    "so_raw": row[COL["so_raw"]].strip(),
                    "so_ref": row[COL["so_ref"]].strip(),
                    "ship_type": row[COL["ship_type"]].strip(),
                    "charge_category": row[COL["charge_category"]].strip(),
                    "charge_desc": row[COL["charge_desc"]].strip(),
                    "gross_amount": num(row[COL["gross_amount"]]),
                    "net_amount": num(row[COL["net_amount"]]),
                    "acct_short": short,
                    "period": ship[:7],
                    "currency": "CAD" if short and any(
                        c in short for c in CANADA) else "USD",
                    "src_file": src,
                }
                batch.append(tuple(values[c] for c in write_cols))
                seen_new.add(invoice)
                chk = invoice_check.setdefault(invoice, [values["invoice_total"], 0.0])
                chk[1] += values["net_amount"] or 0.0
                b = by_bucket[(short, ship[:7], values["currency"])]
                b[0] += 1
                b[1] += values["net_amount"] or 0.0

    before = cur.execute("SELECT COUNT(*) FROM shipments").fetchone()[0]
    print(f"read {files} file(s)")
    print(f"  {len(batch):,} new lines across {len(seen_new)} new invoice(s)")
    print(f"  {len(skipped_invoices)} invoice(s) already in the db — skipped whole")
    if repeat_lines:
        print(f"  {repeat_lines:,} line(s) skipped: invoice already read from another file in this run")
    if bad_rows:
        print(f"  {bad_rows:,} row(s) skipped: unparseable ship date "
              f"(e.g. {bad_dates}) — NOT loaded, review before relying on this month")

    if not batch:
        print("nothing to load.")
        con.close()
        return {"inserted": 0, "skipped": len(skipped_invoices), "bad_rows": bad_rows}

    # ---- control A: does each invoice foot to its own stated total?
    broken = []
    for invoice, (stated, summed) in sorted(invoice_check.items()):
        if stated is None:
            broken.append((invoice, None, round(summed, 2), "no stated total"))
        elif abs(stated - summed) > 0.01:
            broken.append((invoice, round(stated, 2), round(summed, 2),
                           f"off by {summed - stated:,.2f}"))
    if broken:
        print(f"\n  *** {len(broken)} INVOICE(S) DO NOT FOOT — file may be truncated ***")
        for inv, stated, summed, why in broken[:10]:
            print(f"    {inv:<20} stated {stated!s:>14}  net sums to {summed:>14,.2f}  {why}")
    else:
        print(f"\n  invoice control: all {len(invoice_check)} invoice(s) foot to "
              f"their stated total")

    # ---- control B: after this load, is any account-month light versus that
    # account's own history? Compares the RESULTING total, not the increment —
    # an increment is meaningless when the month is already partly loaded.
    hist: dict[tuple, int] = {}
    for a, per, n in cur.execute(
            "SELECT acct_short, period, COUNT(*) FROM shipments GROUP BY 1,2"):
        hist[(a, per)] = n
    for (a, per, _), (n, _) in by_bucket.items():
        hist[(a, per)] = hist.get((a, per), 0) + n

    touched = {(a, p) for (a, p, _) in by_bucket}
    all_periods = sorted({p for (_, p) in hist})
    # The latest month in the database is partial by definition — never warn on it.
    partial = all_periods[-1] if all_periods else None
    warnings = []
    for acct, period in sorted(touched):
        others = sorted(n for (a, p), n in hist.items()
                        if a == acct and p != period and p != partial and n > 0)
        if len(others) < 3 or period == partial:
            continue
        median = others[len(others) // 2]
        total = hist[(acct, period)]
        if median >= 100 and total < median * 0.5:
            warnings.append(f"{acct} {period}: {total:,} lines in total vs a typical "
                            f"{median:,} — {total / median:.0%}. A missing invoice "
                            f"looks exactly like this.")
    if warnings:
        print("\n  COVERAGE WARNINGS:")
        for w in warnings:
            print(f"    - {w}")
    else:
        print(f"  coverage: every account-month touched is in line with its history "
              f"({partial} excluded as the current partial month)")

    print("\n  by account / period:")
    for (short, period, ccy), (n, net) in sorted(by_bucket.items()):
        print(f"    {short:<12}{period}  {ccy}  {n:>8,} lines  net {net:>14,.2f}")

    if dry_run:
        print("\nDRY RUN — nothing written.")
        con.close()
        return {"inserted": 0, "skipped": len(skipped_invoices), "bad_rows": bad_rows}

    placeholders = ",".join("?" * len(write_cols))
    try:
        with con:      # one transaction: all rows land, or none do
            con.executemany(
                f"INSERT INTO shipments({','.join(write_cols)}) VALUES ({placeholders})",
                batch)
    except sqlite3.Error as exc:
        con.close()
        raise LoadError(f"insert failed, database unchanged: {exc}") from exc

    after = cur.execute("SELECT COUNT(*) FROM shipments").fetchone()[0]
    if after - before != len(batch):
        raise LoadError(f"row-count check failed: expected +{len(batch):,}, "
                        f"got +{after - before:,}")
    print(f"\nWROTE {len(batch):,} rows -> {db_path}")
    print(f"  total rows {before:,} -> {after:,}")
    dupes = cur.execute(
        "SELECT COUNT(*) FROM (SELECT invoice_number FROM shipments "
        "GROUP BY invoice_number HAVING COUNT(DISTINCT src_file) > 1)").fetchone()[0] \
        if "src_file" in cols else 0
    if dupes:
        print(f"  WARNING: {dupes} invoice(s) now span more than one source file")
    con.close()
    return {"inserted": len(batch), "skipped": len(skipped_invoices),
            "bad_rows": bad_rows}


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--db", required=True,
                    help="path to logistics.db on the SharePoint-synced drive")
    ap.add_argument("--input", required=True,
                    help="folder of raw UPS invoice .csv and/or .zip files")
    ap.add_argument("--dry-run", action="store_true",
                    help="parse and report, write nothing")
    ap.add_argument("--allow-empty", action="store_true",
                    help="permit loading into a database with no rows — only "
                         "when deliberately seeding a new one")
    args = ap.parse_args(argv)
    try:
        load(args.db, args.input, args.dry_run, args.allow_empty)
    except LoadError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
