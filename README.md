# UPS-Dashboard — Supply Chain Dashboard

UPS freight and Saddle Creek PPL (pick / pack / label) cost per unit, by item series × channel × month,
UPS zone heatmaps, and a NetSuite check that flags where sales-order data does not match the UPS and
Saddle Creek data. Next.js 15 app, Microsoft sign-in, deploys to Azure App Service.

| Where | What |
|---|---|
| `app/supply-chain`, `components/` | Web page (tabs: unit cost, UPS by item series & zone, Saddle Creek PPL, NetSuite check) |
| `app/api/supply-chain` | Data API (signed-in users only); `refresh` = NetSuite check |
| `data/supply-chain/*.json` | Data the page reads (built by the Python scripts) |
| `supply_chain/` | Build scripts, `RUNBOOK.md` (monthly refresh), `inputs/` + `inputs/INPUT_LOG.md` (every source file, dated and cited) |

**Source of P&L figures:** the LOCKED close workbook's Data Spine from the finance repo
(`blueair-pnl-item-series`), copied into `supply_chain/inputs/pnl_spine/` at each month lock. No live link.

## Run locally
```bash
npm ci
cp .env.example .env.local   # fill AUTH_SECRET + Entra values
npm run dev                  # http://localhost:3000
```

## Deploy (one-time, Azure)
1. Entra ID: new app registration "UPS Dashboard", single tenant (Blueair). Redirect URI
   `https://<app>.azurewebsites.net/api/auth/callback/microsoft-entra-id`. Create a client secret.
2. Azure: Linux App Service, Node 20 LTS, Startup Command `npm run start`.
3. App settings: every variable in `.env.example` (`AUTH_URL` = the app URL, tenant GUID, Entra id/secret, `AUTH_SECRET`).
4. Publish profile → GitHub secret `AZURE_WEBAPP_PUBLISH_PROFILE`; set `AZURE_WEBAPP_NAME` in
   `.github/workflows/azure-deploy.yml`; run the workflow (manual until enabled on push).

## History
Moved 12.18.2026 from `brianlepro-dev/Brian-blueair` (branch `claude/stoic-dijkstra-5406tk` @ c1446d5).
Git history of the supply-chain paths is kept; the controller-app files were not carried.
