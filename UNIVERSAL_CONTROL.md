# Universal Control connection

Status: code added locally. Not deployed, and not connected to any panel.

## Environment variables (Vercel, Production, server-only)
| Name | Value |
|---|---|
| `UNIVERSAL_CONTROL_URL` | `https://universal-control-engine.vercel.app` |
| `UNIVERSAL_SITE_ID` | shown by the panel for this website |
| `UNIVERSAL_API_KEY` | shown once by the panel; mark it Sensitive |
| `UNIVERSAL_ENVIRONMENT` | `production` |
| `CRON_SECRET` | required; Vercel sends it to cron routes |

Until the first three are set the connector does nothing. **No schedule was added to `vercel.json`:** this project's tests require every cron to run at most weekly. Until something calls `/api/cron/universal-control` every minute with the `CRON_SECRET` bearer token (an owner decision: change that rule for this one route, or use an outside scheduler), there is no heartbeat and no remote action; errors, cron results and spend are still reported.

## What the panel sees
Heartbeat, deployed commit, server errors (scrubbed, route pattern only), and success or failure of the cron jobs: `collect-scrapes`, `commerce-collect`, `commerce-direct-crawl`, `commerce-direct-crawl?pass=pm`, `commerce-discover`, `commerce-discover?pass=00`, `commerce-discover?pass=01`, `commerce-discover?pass=02`, `commerce-discover?pass=03`, `commerce-discover?pass=04`, `commerce-discover?pass=05`, `commerce-discover?pass=06`, `commerce-discover?pass=07`, `commerce-discover?pass=08`, `commerce-discover?pass=09`, `commerce-discover?pass=11`, `commerce-discover?pass=12`, `commerce-discover?pass=13`, `commerce-discover?pass=14`, `commerce-discover?pass=15`, `commerce-discover?pass=16`, `commerce-discover?pass=17`, `commerce-discover?pass=18`, `commerce-discover?pass=19`, `commerce-discover?pass=20`, `commerce-discover?pass=21`, `commerce-discover?pass=22`, `commerce-discover?pass=23`, `commerce-validate-links`, `commerce-verify`, `content-rewrite`, `daily-article`, `daily-products`, `data-audit`, `deal-price-recheck`, `deal-price-recheck?pass=2`, `deal-price-recheck?pass=3`, `deal-price-recheck?pass=4`, `deals-weekly-refresh`, `enrich-images`, `image-integrity`, `image-integrity?pass=night`, `maintenance`, `scrape-sources`, `weekly-content`, `weekly-publish`.
A run counts as failed when it throws or answers with HTTP 400 or higher; a failure reported inside a 200 answer is not detected.

## What the panel can do
`refresh-cache` only. Job payloads are ignored.

## API spend
Finished Apify runs with the amount Apify returned (when the site reads their status); other paid APIs through lib/ops/api-guard.ts as ESTIMATES. Calls that bypass both are not seen.

## Not checked
Database status, email service status, visitor data.

## Turning it off
Remove `UNIVERSAL_API_KEY` and redeploy.
