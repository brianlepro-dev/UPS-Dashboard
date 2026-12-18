# Supply Chain Unit Cost portal — Freight & PPL per unit

**What:** Freight Out (GL 5075), PPL / pick-pack-label (GL 5040), Freight In (GL 5060)
and Return Ship (GL 5077) in $ and $/unit, by **SKU × channel × month**.

**Where:**
- Web page: `/supply-chain` in this repo's app (UPS-Dashboard; Microsoft sign-in). Moved from Brian-blueair 12.18.2026.
- Shareable dashboard: claude.ai artifact "Supply Chain Unit Cost" (private until shared).

## Source (no new allocation logic)
`Data Spine` tab of the latest LOCKED close workbook
(`blueair_pnl/baseline/MM.DD.YYYY - PL by Channel & SKU - FINAL (LOCKED).xlsx`, finance repo
`blueair-pnl-item-series`), copied into `supply_chain/inputs/pnl_spine/` at each lock (RUNBOOK step 2.0). Every cost is read exactly as the
close allocated it under `blueair_pnl/docs/BUILD_SPEC.md`.

## Formula (one rule everywhere)
`$/unit = SUM(cost) / SUM(units)` at whatever grain is selected. Never an average
of rates. Units = 0 → `n/a`. CSV export writes live Excel formulas
(`=IF($E2=0,"n/a",F2/$E2)`) so every rate is traceable.

## Monthly refresh (after the month is LOCKED)
```bash
python supply_chain/build_unit_cost.py "<path>/MM.DD.YYYY - PL by Channel & SKU - FINAL (LOCKED).xlsx" \
  --check-csv <path>/secondary_inputs/YYYY-MM/spine.csv
```
The build fails if any period total differs from the locked spine CSV by > $0.05.
Commit `data/supply-chain/unit_cost.json`; the web page picks it up on deploy.

## Current tie-out (09.30.2026 locked file, Jan–Sep 2026)
Jul/Aug/Sep units + all four cost lines = locked monthly spine CSVs, diff $0.00.
1,290 of 9,378 spine rows dropped: zero units and zero on all four lines
(e.g. GL 5008 IEEPA JE-only rows).

## Known items
- Freight In H1 2026 is a net credit (per-non-DI-unit spread of GL actual).
- GL-vs-actual timing (accruals, cross-charges) is in the close's EXPLAINED
  VARIANCE, not on SKUs — totals tie to the allocated spine, not the GL balance.
- DI channels carry $0 PPL / Freight In by rule (BUILD_SPEC DI zero-cost).
