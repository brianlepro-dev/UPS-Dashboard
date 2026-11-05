# Logistics folder tools (copy into the folder that holds full.db)

| File | What | When |
|---|---|---|
| `ups_loader.py` | Close-build loader **patched 11.05.2026**: an invoice is loaded from ONE file per run (the same invoice sits in several zips in Raw UPS Files; the original loaded every copy). Drop-in replacement for the one beside `ups_watch.py`. | Replace now, before anything else runs. |
| `ups_repair_load.py` | One-off: backs up full.db, deletes exactly the 725,489 rows the 11.05.2026 load wrote (checks count, net 1,893,721.79 and months first), reloads those invoices once. One transaction; any failed check = nothing changed. | Once, after the loader is replaced. |
| `CHECK UPS MONTH.bat` | Same check, path quoted so "Monthly P&L" prints. | After the repair, month 2026-01. |
| `../ups_zone_export.py` | UPS zone/package export (v4). | When new raw files arrive. |

The close build (branch `claude/financial-close-setup-t7al79`, `blueair_pnl/pnl/ups_loader.py`) has the same bug and needs the same 8-line fix.
