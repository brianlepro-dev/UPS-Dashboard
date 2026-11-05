# Supply Chain portal — input log

| Date | File | What | Notes |
|---|---|---|---|
| 11.05.2026 | `ups_by_order/11.05.2026 - ups_by_order_2026-01..09.csv`, `ups_period_totals_2026-01..09.csv` | UPS by sales order, Jan–Sep 2026, exported from full.db by Brian (zip "SCL_Database.zip") | `shipments` = COUNT(*) of charge lines, NOT packages. **Jan USD SHP = 36,795 vs 497K–613K other months → US January bills look missing from full.db (OPEN).** |
| 11.05.2026 | Invoice_000000Y2286A376_091226.csv (raw UPS, NOT committed: consignee names/addresses) | Zone column located: field 34 (0-idx 33). Verified PA→PA 002 … PA→CA 008, HI 046, PR 045. | Derived sample in `ups_zone_sample/` (no PII). Ties to invoice total 79,456.61. |
| 11.05.2026 | — | Brian ruling: **"UPS cost to SKU - if an order has multi SKU, allocate the $ based on the GSV"** | Within each sales order only. |
| 11.05.2026 | — | Brian: "Oct is CLOSED" | 10.31 LOCKED workbook not yet in `blueair_pnl/baseline/` (OPEN). |
| 11.05.2026 | `ups_zone/11.05.2026 - ups_zone_by_order_2026-03..10.csv`, `ups_zone_control.csv` (zip "UPS - Zone Files.zip") | Brian ran `ups_zone_export.py` on the raw UPS files he has. | **Aug + Sep tie to full.db to the cent (100%). Jul partial: USD 88.8%, CAD 30.6%. Jan–Jun: no raw files (stray lines only). Oct: USD 522,073.62 + CAD 88,765.54; no full.db export for Oct yet.** Zones 2xx appear on Canada accounts only. Derived: `ups_zone_summary_2026.csv`, `ups_zone_coverage_2026.csv`. |
| 11.05.2026 | — | Brian: "OCT is not published yet - working on it" | Portal stays Jan–Sep until 10.31 LOCKED exists. |
