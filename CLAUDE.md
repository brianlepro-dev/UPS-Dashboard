# UPS-Dashboard — working rules

- Owner: Brian (Controller). BLUF, concise. Never assume — ask before acting on anything not asked for.
- Cite sources and leave formulas (CSV exports carry live Excel formulas). Lightweight, scalable formulas.
- Big4 / PE formatting. **Blues and greys only (`sc-*` palette). Never red unless asked.**
- Do not delete inputs: archive and move (e.g. `superseded/`), and log every file in `supply_chain/inputs/INPUT_LOG.md`.
- Every build step has a tie-out; a step that does not tie stops. Nothing is forced to tie.
- **Never commit raw UPS invoices (consignee names / addresses = PII), secrets, or NetSuite tokens.**
- P&L figures come only from the LOCKED close (finance repo `blueair-pnl-item-series`), copied into
  `supply_chain/inputs/pnl_spine/` at each lock. Locked figures never change here.
- Monthly refresh: `supply_chain/RUNBOOK.md`. Brian's rulings: RUNBOOK "Rules carried".
