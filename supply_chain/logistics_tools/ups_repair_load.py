"""ups_repair_load.py — undo the 11.05.2026 double-counted UPS load and reload it once.

WHAT HAPPENED
  RUN UPS LOADER NOW (ups_watch -> ups_loader) loaded 725,489 rows into full.db.
  ups_loader skips an invoice already IN THE DATABASE, but not one it already
  read from ANOTHER FILE in the same run. "Raw UPS Files" holds the same weekly
  invoices in several zips, so each copy was loaded: 2026-01 jumped from
  ~$37K to $1,440,843.74 (raw files: ~$589K).

WHAT THIS DOES (one transaction: all of it happens, or none of it)
  1. Copies full.db to full.db.BACKUP_<date>_<time> first.
  2. Checks the database is exactly as that load left it:
       2,902,369 rows; the newest 725,489 rows net to 1,893,721.79 and sit
       only in ship months 2025-07 .. 2026-02.
     Any difference -> STOP, nothing changed.
  3. Deletes those newest 725,489 rows (and only those).
  4. Reads Raw UPS Files again (.csv and .csv inside .zip), takes each invoice
     ONCE (first file wins), skips invoices already in the database, and
     inserts the rest with the same columns and rules as ups_loader.
  5. Control: every reloaded invoice must foot to its stated total (UPS col 10).
     If any does not -> roll back, nothing changed.
  6. Prints the months touched, before and after.

DOUBLE-CLICK it from the folder that holds full.db and "Raw UPS Files".
Type YES when asked. Send Claude everything the window shows.
"""
from __future__ import annotations

import csv
import datetime as dt
import glob
import io
import os
import re
import shutil
import sqlite3
import sys
import zipfile
from collections import defaultdict

EXPECT_TOTAL = 2_902_369
EXPECT_NEW = 725_489
EXPECT_NEW_NET = 1_893_721.79
EXPECT_MONTHS = {"2025-07", "2025-09", "2025-11", "2025-12", "2026-01", "2026-02"}

# ---- same column map and rules as pnl/ups_loader.py -------------------------
COL = {
    "account": 1, "invoice_date": 4, "invoice_number": 5, "invoice_total": 10,
    "ship_date": 11, "tracking_number": 13, "so_raw": 15, "so_ref": 16,
    "ship_type": 34, "charge_category": 43, "charge_desc": 45,
    "gross_amount": 51, "net_amount": 52,
}
MIN_COLS = max(COL.values()) + 1
KNOWN_ACCTS = ["229R8R", "X993Y0", "9A83E7", "Y2286A", "2341X8", "2349EW", "Y473Y3"]
CANADA = {"229R8R", "X993Y0"}
_ISO = re.compile(r"^(\d{4})-(\d{2})-(\d{2})")
_US = re.compile(r"^(\d{1,2})[/-](\d{1,2})[/-](\d{4})")
_YMD = re.compile(r"^(\d{4})(\d{2})(\d{2})$")


def num(v):
    try:
        return float(str(v).replace(",", "").replace("$", "").strip())
    except (TypeError, ValueError):
        return None


def norm_date(raw):
    t = (raw or "").strip()
    for rx, f in ((_ISO, lambda m: f"{m[1]}-{m[2]}-{m[3]}"),
                  (_US, lambda m: f"{m[3]}-{int(m[1]):02d}-{int(m[2]):02d}"),
                  (_YMD, lambda m: f"{m[1]}-{m[2]}-{m[3]}")):
        m = rx.match(t)
        if m:
            return f(m)
    return None


def acct_short(account, existing):
    text = (account or "").strip()
    for code in KNOWN_ACCTS:
        if code in text:
            return existing.get(code, code)
    return text


def sources(folder):
    """(source key, file name, text stream) for every .csv, and every .csv in a .zip."""
    for p in sorted(glob.glob(os.path.join(folder, "**", "*"), recursive=True)):
        low = p.lower()
        if low.endswith(".csv"):
            with open(p, newline="", encoding="utf-8", errors="replace") as fh:
                yield p, os.path.basename(p), fh
        elif low.endswith(".zip"):
            with zipfile.ZipFile(p) as z:
                for n in sorted(z.namelist()):
                    if n.lower().endswith(".csv"):
                        with z.open(n) as raw:
                            yield f"{p}:{n}", os.path.basename(n), io.TextIOWrapper(
                                raw, encoding="utf-8", errors="replace", newline="")


def months_summary(cur, months):
    out = {}
    for per, n, net in cur.execute(
            "SELECT period, COUNT(*), ROUND(SUM(net_amount),2) FROM shipments "
            f"WHERE period IN ({','.join('?' * len(months))}) GROUP BY period ORDER BY period",
            sorted(months)):
        out[per] = (n, net)
    return out


def main() -> int:
    here = os.path.dirname(os.path.abspath(__file__))
    db = os.path.join(here, "full.db")
    raw = os.path.join(here, "Raw UPS Files")
    print("UPS repair: undo the 11.05.2026 double load, reload once")
    print(f"  database   {db}")
    print(f"  raw files  {raw}\n")
    if not os.path.isfile(db) or not os.path.isdir(raw):
        raise SystemExit("full.db or 'Raw UPS Files' not found beside this script.")

    con = sqlite3.connect(db)
    cur = con.cursor()
    total = cur.execute("SELECT COUNT(*) FROM shipments").fetchone()[0]
    maxid = cur.execute("SELECT MAX(rowid) FROM shipments").fetchone()[0]
    cut = maxid - EXPECT_NEW
    n_new, net_new = cur.execute(
        "SELECT COUNT(*), ROUND(SUM(net_amount),2) FROM shipments WHERE rowid > ?", (cut,)).fetchone()
    new_months = {r[0] for r in cur.execute(
        "SELECT DISTINCT period FROM shipments WHERE rowid > ?", (cut,))}
    print(f"  rows now {total:,} (expected {EXPECT_TOTAL:,})")
    print(f"  newest {n_new:,} rows net {net_new:,.2f} (expected {EXPECT_NEW:,} / {EXPECT_NEW_NET:,.2f})")
    print(f"  newest rows' months: {sorted(new_months)}")
    if (total != EXPECT_TOTAL or n_new != EXPECT_NEW or abs((net_new or 0) - EXPECT_NEW_NET) > 0.05
            or not new_months <= EXPECT_MONTHS):
        con.close()
        raise SystemExit("\nSTOP: the database is not exactly as the 11.05.2026 load left it "
                         "(another load may have run). NOTHING CHANGED. Send Claude this window.")

    if input("\nType YES to back up full.db and repair it: ").strip().upper() != "YES":
        con.close()
        raise SystemExit("Cancelled. Nothing changed.")
    con.close()
    stamp = dt.datetime.now().strftime("%Y%m%d_%H%M")
    backup = f"{db}.BACKUP_{stamp}"
    print(f"\n  backing up to {backup} ...")
    shutil.copy2(db, backup)

    con = sqlite3.connect(db)
    cur = con.cursor()
    months = EXPECT_MONTHS
    before = months_summary(cur, months)
    cols = [r[1] for r in cur.execute("PRAGMA table_info(shipments)")]
    write_cols = [c for c in list(COL) + ["acct_short", "period", "currency", "src_file"] if c in cols]
    existing_short = {}

    try:
        with con:  # ONE transaction: delete + reload land together, or not at all
            cur.execute("DELETE FROM shipments WHERE rowid > ?", (cut,))
            if cur.execute("SELECT COUNT(*) FROM shipments").fetchone()[0] != EXPECT_TOTAL - EXPECT_NEW:
                raise RuntimeError("row count after delete is not 2,176,880")
            have = {r[0] for r in cur.execute("SELECT DISTINCT invoice_number FROM shipments")}
            for (short,) in cur.execute("SELECT DISTINCT acct_short FROM shipments"):
                for code in KNOWN_ACCTS:
                    if short and code in short:
                        existing_short[code] = short
            owner, batch, check = {}, [], {}
            dup_lines = files = 0
            for key, name, fh in sources(raw):
                files += 1
                for row in csv.reader(fh):
                    if len(row) < MIN_COLS:
                        continue
                    inv = row[COL["invoice_number"]].strip()
                    if not inv or inv in have:
                        continue
                    if owner.setdefault(inv, key) != key:   # THE FIX: one copy per invoice
                        dup_lines += 1
                        continue
                    ship = norm_date(row[COL["ship_date"]])
                    if ship is None:
                        continue
                    short = acct_short(row[COL["account"]], existing_short)
                    v = {
                        "account": row[COL["account"]].strip(),
                        "invoice_date": norm_date(row[COL["invoice_date"]]) or "",
                        "invoice_number": inv,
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
                        "currency": "CAD" if short and any(c in short for c in CANADA) else "USD",
                        "src_file": name,
                    }
                    batch.append(tuple(v[c] for c in write_cols))
                    c = check.setdefault(inv, [v["invoice_total"], 0.0])
                    c[1] += v["net_amount"] or 0.0
            broken = [(i, s, round(t, 2)) for i, (s, t) in check.items()
                      if s is None or abs(s - t) > 0.01]
            print(f"\n  read {files} file(s); {len(check):,} new invoice(s), {len(batch):,} lines")
            print(f"  {dup_lines:,} duplicate line(s) from repeated files ignored")
            if broken:
                for i, s, t in broken[:10]:
                    print(f"    invoice {i}: stated {s}  lines sum to {t:,.2f}")
                raise RuntimeError(f"{len(broken)} invoice(s) do not foot to their stated total")
            print(f"  invoice control: all {len(check):,} invoice(s) foot to their stated total")
            cur.executemany(
                f"INSERT INTO shipments({','.join(write_cols)}) VALUES ({','.join('?' * len(write_cols))})",
                batch)
    except Exception as exc:  # noqa: BLE001 — any failure rolls back
        con.close()
        raise SystemExit(f"\nSTOPPED, ROLLED BACK — full.db unchanged ({exc}).\n"
                         f"The backup is still at {backup}. Send Claude this window.")

    after = months_summary(cur, months)
    total2 = cur.execute("SELECT COUNT(*) FROM shipments").fetchone()[0]
    con.close()
    print(f"\nREPAIRED. rows {EXPECT_TOTAL:,} -> {total2:,}")
    print("  month       before (lines / net)            after (lines / net)")
    for m in sorted(months):
        b = before.get(m, (0, 0.0)); a = after.get(m, (0, 0.0))
        print(f"  {m}   {b[0]:>9,} {b[1] or 0:>16,.2f}   {a[0]:>9,} {a[1] or 0:>16,.2f}")
    print(f"\n  Backup kept at {backup} — delete it once Claude confirms the numbers.")
    return 0


if __name__ == "__main__":
    code = 1
    try:
        code = main()
    except SystemExit as e:
        if e.code not in (0, None):
            print(e.code if isinstance(e.code, str) else f"exit {e.code}")
    except Exception:
        import traceback
        print("\nERROR — send Claude this text:")
        traceback.print_exc()
    input("\nPress Enter to close.")
    sys.exit(code)
