# Supply Chain portal — monthly refresh runbook

Run after the month's P&L close is **LOCKED** — always the newest locked file for the month, including any `RESTATED` one (`blueair_pnl/baseline/MM.DD.YYYY - PL by Channel & SKU - FINAL (LOCKED).xlsx`
in the finance build — repo `blueair-pnl-item-series` since 12.17.2026; earlier on Brian-blueair branch `pnl-finance-build`).
This repo (`UPS-Dashboard`, Brian 12.18.2026) does **not** link to the finance repo live: at each lock the Data Spine is
**copied in** as CSV (step 2.0), with the source commit logged in `inputs/INPUT_LOG.md`. About 15 minutes of Brian's time; Claude does the rest.
Every step has a tie-out; a step that does not tie stops the refresh.

## 1. Brian — on the Logistics machine (folder with `full.db`, `Raw UPS Files`)

| # | Do | Check |
|---|---|---|
| 1 | Download the month's UPS **billing data** files (CSV/ZIP, all 7 accounts: 9A83E7, Y2286A, Y473Y3, 2341X8, 2349EW, X993Y0, 229R8R) into `Raw UPS Files`. | Weekly invoices for every Saturday in the month, per account. |
| 2 | Let the watcher load them (hourly) or run **RUN UPS LOADER NOW**. The loader must be the patched one (prints "skipped: invoice already read from another file"). | No "DID NOT COMPLETE". |
| 3 | **CHECK UPS MONTH** → the month. | Month total in line with prior months. |
| 4 | **export by order** (`ups_by_order.py`) → the month. Send `ups_by_order_<M>.csv` + `ups_period_totals_<M>.csv`. | — |
| 5 | Double-click **`ups_zone_export_v5.py`**, Enter at both prompts. Zip and send all `ups_zone_by_order_*.csv`, `ups_zone_control.csv`, `ups_file_report.csv`, `ups_ref_diagnostic.csv`. | First line shows `v5`. |
| 6 | Send the Saddle Creek **Ontario** and **Myerstown** billing summaries (xlsx) for the month. | — |

## 2. Claude — in this repo

| # | Command | Tie-out (must hold) |
|---|---|---|
| 0 | From a read-only checkout of the finance repo: `python supply_chain/export_locked_spine.py "<locked.xlsx>"` → `inputs/pnl_spine/MM.DD.YYYY - data_spine.csv`; copy `blueair_pnl/secondary_inputs/<M>/spine.csv` → `inputs/pnl_spine/<M> spine.csv`. Log file + commit in `INPUT_LOG.md`. | Row count printed = Data Spine rows with a Period. |
| 1 | `python supply_chain/build_unit_cost.py "supply_chain/inputs/pnl_spine/MM.DD.YYYY - data_spine.csv" --check-csv supply_chain/inputs/pnl_spine/*spine.csv --overlay supply_chain/inputs/scl_sku/ppl_overlay.csv --source-ref "<repo> <branch> @ <commit>"` | Every month's units + 4 cost lines = locked spine CSV, diff ≤ $0.05 (script stops otherwise). |
| 2 | NetSuite pull of SO × item lines for the new invoice month (packed SuiteQL, one call; see `supply_chain/ns_so_lines_unpack.py`) + item master if new items. | Month GSV vs locked spine GSV within 1%. |
| 3 | Archive Brian's files under `supply_chain/inputs/` (`MM.DD.YYYY - name`), log them in `inputs/INPUT_LOG.md`. | Raw UPS invoices are never committed (consignee PII). |
| 4 | `python supply_chain/build_ups_zone_summary.py` | Coverage table: each month/currency "Complete" (zone files = full.db within 0.5%). |
| 5 | `python supply_chain/build_ups_sku.py` | Tie-out: allocated + unmatched + no GSV = UPS total, diff 0.00 (script stops otherwise). |
| 6 | (needs the finance repo's `blueair_pnl` checkout for `pnl/scl.py`, or copy its `scl_order_grain` / `scl_summary` close outputs into `inputs/scl/<M>/` as done for Nov) `python supply_chain/scl/run_scl_month.py --close <blueair_pnl> --period <M> --ontario <xlsx> --myerstown <xlsx> --out supply_chain/inputs/scl/<M>` then `python supply_chain/build_scl_sku.py` (if a site's Charge Details has no outbound rows, rebuild them with `supply_chain/scl/rebuild_myerstown_outbound.py <xlsx> <M> <out> <SITE>` — it stops unless it ties to the invoice; add the month's bill to `BILL_TOTAL`) | SCL invoice total = close's SCL figure; order-level resolved ≥ 99%; detail-vs-invoice breaks listed, not plugged. |
| 7 | `python supply_chain/build_so_match.py` (keys for the portal's NetSuite check) | Each month: UPS keyed + no-ref $ = the month's zone file total (script stops otherwise). |
| 8 | Upload the refreshed CSVs to the dashboard datasets; regenerate `data/supply-chain/*.json` for the web page; commit + push. | Dashboard check reads clean. |

## Refresh from NetSuite (portal tab "NetSuite check")
Any time, from the dashboard (`/supply-chain`): pick the UPS ship month, press **Refresh from NetSuite**. The server pulls live SO x item
lines for invoice months M-1..M+2 (same query as step 2) and flags where they do not match the UPS and Saddle Creek orders:
UPS order not in NetSuite · NetSuite order has no GSV · NetSuite lines changed since the portal split ($ that would move) ·
Saddle Creek order not in NetSuite · Saddle Creek UPC not on the order · units picked (OB25) ≠ NetSuite invoiced units.
Locked figures never change on Refresh; a flag that matters goes into the next rebuild (steps 2-8).
**No NetSuite token (Brian 12.08.2026: tokens cannot be issued) → Claude runs the check through the Claude <> NetSuite
connector:** Brian asks "run the NetSuite check for <month>". Claude pulls invoice months M-1..M+2 with the packed query
(connector), unpacks each with `supply_chain/ns_so_lines_unpack.py` into `supply_chain/inputs/ns_so_lines_live/`, runs
`bash supply_chain/ns_check/run.sh <M> supply_chain/inputs/ns_so_lines_live`, commits `data/supply-chain/so_check/<M>.json`;
the portal tab shows it once deployed. Same logic as the button (`lib/so-match.ts`).
If a token is ever issued — Azure app settings `NETSUITE_ACCOUNT_ID`, `NETSUITE_CONSUMER_KEY`, `NETSUITE_CONSUMER_SECRET`,
`NETSUITE_TOKEN_ID`, `NETSUITE_TOKEN_SECRET` (token on Brian's NetSuite user, Brian 12.08.2026) and
`SUPPLY_CHAIN_REFRESH_USERS` (emails allowed to press Refresh).

## Rules carried (Brian's rulings — do not change without a new ruling)
- UPS $ to SKU: multi-SKU orders split by **GSV** within the order (11.05.2026). Packages split the same way.
- Freight: Freight Out (5075), Freight In (5060), Return Ship (5077) shown separately; currency kept as billed, CAD→USD 0.71424 (Jan confirmed 11.06.2026).
- H1 Canada freight in the locked P&L: **leave** (11.06.2026).
- Saddle Creek fixed storage and inbound receiving: downstream on unit volume, DI at zero (close build rule).
- Nothing is forced to tie: unmatched / no-GSV / unresolved amounts stay visible in every tie-out.

## Known open items
- ~~12.17.2026: Nov 2026 UPS zone export not run~~ Done 12.17.2026 (full v5 rerun; Oct and Mar–Jun refreshed, Nov/Dec added).
- Jun −353.42 / Jul −424.80 vs full.db: 2341X8 weekly invoice dated 07/04/26 not in the raw folder.
- Canada UPS on FILTER CLUB - US SOs (20–38% of CAD UPS $ most months) and Apr 2026 blank cseg1 on NetSuite lines — awaiting Brian.
- Each month: run `build_ups_zone_summary.py --inprogress <current month>` and add the month's full.db totals to a new dated `ups_db_month_totals.csv`.
- Canada 10-digit UPS references are not SO numbers; only the zone export's reference search is valid for Canada.
- UPS 2341X8 weekly invoice 07/04/2026 not in `Raw UPS Files` (US Jun −353.42, Jul −356.61).
- Saddle Creek Aug 2026 bill (102,455.27) not in the locked Aug P&L PPL — Brian to rule.
- Saddle Creek Sep: Myerstown outbound rebuilt from Shippers + PCN tabs (`supply_chain/scl/rebuild_myerstown_outbound.py`, ties to invoice); Ontario detail vs invoice 4,112.55 reported, not allocated.
