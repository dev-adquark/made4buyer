# Owner actions

Everything below needs a credential, an account or a decision that only the site owner has.
The code for each integration is complete and tested against local stubs: it stays
**BLOCKED_BY_ENVIRONMENT** (links plain, jobs skipped) until the variables are set, and turns
on with the next deploy after they are.

**Where to check:** Admin → **Integrations** (`/admin/integrations`) lists each integration as
READY / BLOCKED_BY_ENVIRONMENT / ERROR, with the last successful call and the exact names of the
variables still missing. It never shows a value. "Run live checks" makes one real call to each
configured provider.

**How to set a variable in production** (run these yourself, on your machine). `vercel env add`
asks for the value at a prompt, so it is not saved in your shell history:

```sh
npx vercel env add NAME production --scope team_nWHsBPLFeOoHpJYXLxPC3eF9      # paste the value at the prompt
npx vercel env rm  NAME production --scope team_nWHsBPLFeOoHpJYXLxPC3eF9      # remove a value
npx vercel deploy --prod --yes --scope team_nWHsBPLFeOoHpJYXLxPC3eF9          # redeploy so the new value is used
```

Mark secrets as **Sensitive** in the Vercel dashboard. Never put a secret in a `NEXT_PUBLIC_*`
variable. The `verify-*` scripts read variables from your shell or `.env.local`. They print
statuses and counts only, never values.

---

## 1. Rotate the Apify token (required: the old token was exposed)

1. Apify Console → **Settings → API & Integrations** → *Personal API tokens* → **Create new token**
   (or reset the default token). Copy it.
2. Put the new token in Vercel and redeploy:
   ```sh
   npx vercel env rm  APIFY_API_TOKEN production --scope team_nWHsBPLFeOoHpJYXLxPC3eF9
   npx vercel env add APIFY_API_TOKEN production --scope team_nWHsBPLFeOoHpJYXLxPC3eF9
   npx vercel deploy --prod --yes --scope team_nWHsBPLFeOoHpJYXLxPC3eF9
   ```
   Also update `.env.local` if you run scripts locally.
3. Back in Apify Console, **delete/revoke the old token**.
4. Verify locally (the old token is passed by the *name* of an env var, never on the command line):
   ```sh
   export APIFY_API_TOKEN=…            # new token (or keep it in .env.local)
   read -s OLD_APIFY_TOKEN && export OLD_APIFY_TOKEN   # paste the OLD token, nothing is echoed
   npx tsx scripts/verify-apify-token.ts --old-token-env OLD_APIFY_TOKEN
   unset OLD_APIFY_TOKEN
   ```
   Expected output: `current token ok (username …)` and `old token ok (revoked: HTTP 401)`.
   The script calls `GET https://api.apify.com/v2/users/me` and nothing else.

## 2. Sovrn (removed from the code): revoke the key

The Sovrn integration was removed. Sign in to the Sovrn Commerce dashboard, open the site's API
key settings (site API key / secret key) and **revoke or regenerate** the secret key, so the
exposed key stops working. No variable needs to be set. Delete `SOVRN_*` variables from Vercel if any are left:
`npx vercel env ls production --scope …`, then `npx vercel env rm SOVRN_… production --scope …`.

## 3. Secret scan

```sh
npm run build                                   # so the .next output is scanned too
npx tsx scripts/verify-no-secrets.ts            # working tree + .next + production HTML/JS
npx tsx scripts/verify-no-secrets.ts --skip-prod
npx tsx scripts/verify-no-secrets.ts --prod-url https://made4buyers.com --pages /,/deals,/reviews
```

Patterns: Apify `apify_api_…`, Sovrn keys by the prefixes `e9f9…` / `c668…`, Vercel `vcp_…`,
`sk-…` API keys, JWTs, Postgres URLs with a real password, private-key blocks. Only file:line
or URL and the pattern name are printed. Local `.env*` files (git-ignored) are skipped.

### Purge git history (only if you approve it)

A rotated/revoked secret is harmless even if it stays in history. Rewriting history is only
cosmetic hardening. It rewrites every commit hash and needs a force-push, so do it only if
you decide to:

```sh
pip install git-filter-repo
git clone --mirror <repo-url> m4b-mirror && cd m4b-mirror
printf 'regex:apify_api_[A-Za-z0-9]+==>REDACTED\n' > ../replacements.txt   # add one line per leaked literal
git filter-repo --replace-text ../replacements.txt
git push --force --mirror
```

Then everyone re-clones, open PRs are rebased, and GitHub support can purge cached views. Never
do this without the owner's explicit approval.

## 4. Content API (optional; reviews also come from Apify sources)

| Variable | Required | Example / meaning |
|---|---|---|
| `CONTENT_API_URL` | yes | `https://content.example.com/v1/reviews` (first page) |
| `CONTENT_API_KEY` | if the feed needs auth | Sensitive |
| `CONTENT_API_AUTH_HEADER` | no (default `Authorization`) | e.g. `X-API-Key` sends the raw key |
| `CONTENT_API_AUTH_SCHEME` | no (default `Bearer`) | prefix used with `Authorization` |
| `CONTENT_API_SOURCE_NAME` | no | stable source id (default: API host) |
| `CONTENT_API_SCHEMA_VERSION` | no (default `1`) | contract major version |

The feed must match [CONTENT_API_CONTRACT.md](CONTENT_API_CONTRACT.md) (v1: `id`, `title`,
`body` ≥ 120 chars, `publishedAt`; array or `items`/`results`/`data`/… plus `next` pagination).
Check: `npx tsx scripts/verify-content-api.ts` (prints counts only). A version or shape mismatch
fails the run with `CONTENT_API_SCHEMA_MISMATCH`, visible in Admin → Ingestion, Failures and
Integrations.

## 5. Affiliate links (optional; links stay plain until set)

Choose one or more with `AFFILIATE_PROVIDER` (comma list, tried in order, e.g. `amazon,skimlinks`).
Only destinations the provider supports are wrapped, every generated URL is verified, the plain
link is kept on any error, affiliate links get `rel="sponsored"`, and the disclosure page
switches to the affiliate wording (plus Amazon's required sentence when `amazon` is active).
Links are applied by the daily `commerce-collect` job, or right away with Admin → Jobs →
`affiliate-links`.

| Provider | `AFFILIATE_PROVIDER` | Variables | What you need first |
|---|---|---|---|
| Amazon Associates (US) | `amazon` | `AMAZON_ASSOCIATES_TAG` (e.g. `yourid-20`) | An approved Associates account. Only amazon.com product URLs that already contain an ASIN are wrapped (`https://www.amazon.com/dp/<ASIN>?tag=…`); nothing is looked up or invented. |
| Skimlinks | `skimlinks` | `SKIMLINKS_PUBLISHER_ID`, `SKIMLINKS_SITE_ID` (numeric, Publisher Hub), `SKIMLINKS_CLIENT_ID`, `SKIMLINKS_CLIENT_SECRET` (Hub → Toolbox → API) | An approved Skimlinks publisher account with made4buyers.com added as a site. A domain is wrapped only if the Skimlinks Merchant API lists the merchant. |
| impact.com | `impact` | `IMPACT_ACCOUNT_SID`, `IMPACT_AUTH_TOKEN` (partner account → Settings → API), `IMPACT_PROGRAMS` = `{"brand.com":"<programId>"}` | Approval in each brand's program. Only mapped domains are wrapped, via the Tracking Link API. |

Check: `npx tsx scripts/verify-affiliate.ts --url <a real product URL>` prints the status and the
generated link's host only. Setting `AFFILIATE_PROVIDER=none` (or removing it) removes every
stored affiliate link on the next run.

## 6. Google Search Console

1. **Verify the property.** The site's public host is `https://made4buyers.com` (www and the
   `vercel.app` alias redirect to it). Recommended: a **Domain** property `sc-domain:made4buyers.com`,
   verified by a DNS TXT record (Vercel → Domains → made4buyers.com → DNS records). Or a
   **URL-prefix** property `https://made4buyers.com/`, verified by one of:
   - **HTML tag**: copy the `content` value of the tag into `GOOGLE_SITE_VERIFICATION` and
     redeploy. The root layout needs this one-line change, owned by the layout maintainer:
     in `app/layout.tsx` add `import { gscVerificationMetadata } from "@/lib/gsc";` and add
     `...gscVerificationMetadata(),` inside `export const metadata: Metadata = { … }`.
   - **HTML file**: download Google's `google<token>.html` and commit it to `public/`, then redeploy.
2. **Google Cloud:** create (or pick) a project → *APIs & Services → Library* → enable **Google
   Search Console API** → *IAM & Admin → Service Accounts* → create a service account → *Keys →
   Add key → JSON* (download it once and keep it private).
3. **Search Console → Settings → Users and permissions → Add user:** the service account's
   `client_email`, permission **Full**. Restricted is enough for reading data, but sitemap
   submission needs Full.
4. Set in Vercel (Sensitive) and redeploy:
   - `GSC_SITE_URL` = `sc-domain:made4buyers.com` for the Domain property, or `https://made4buyers.com/`
     for a URL-prefix property (exactly the property, with the trailing slash)
   - `GSC_SERVICE_ACCOUNT_JSON` = the whole JSON key on one line
   - optional `GSC_SITEMAP_URL` (default `$NEXT_PUBLIC_SITE_URL/sitemap.xml`), `GSC_INSPECTIONS_PER_RUN` (default 50)
5. Check: `npx tsx scripts/verify-gsc.ts` (add `--submit-sitemap` to submit now). The daily
   `inspect-index` job then inspects URLs, submits the sitemap when it was not submitted in 7
   days, and records a 28-day clicks/impressions snapshot. All numbers come from Google; nothing
   is estimated.

## 6a1. Limits enforced by the server

- **One day, at most $5** across all paid APIs together (`TOTAL_PAID_DAILY_CAP_USD`, default and maximum 5; India business day, so it restarts at 18:30 UTC). Live search, cron jobs, Admin "Run now", go-live checks and scripts reserve each call's worst-case cost in one database ledger (`lib/ops/daily-ledger.ts`) before calling. A call that does not fit is not made; if the ledger cannot be read or written, no paid call is made. Free calls are unaffected. A blocked job shows `BUDGET_EXHAUSTED` (or `BUDGET_UNVERIFIED`) in Admin → Jobs, which also shows today's total. It is not retried: use Run now on a later day, or wait for its next week.
- **Reserved per call:** Apify run $0.25 (one brand), $0.50 per review source, $1 (many brands), sent as the run's `maxTotalChargeUsd` and never given back; live search $0.14 (given back down to the results returned); Keyword-to-Blog $0.50; rewrite $0.15; content API $0.05; image service $0.01. These are the app's estimates: compare them with the real invoices.
- **Monday:** until 06:00 UTC other calls leave $0.50 for `daily-article` (02:30). On other 1st/15th days the early commerce passes can use the whole day, so review scraping and rewrites may be blocked.
- **One run, at most $2** (`lib/ops/api-guard.ts`, `RUN_BUDGET_USD`): a call that would pass $2 is not made. No retries, no duplicate call for one unit of work.
- **Outside this limit:** anything not started by this deployment (Apify console schedules, other users of the same keys, a second deployment with its own database) and provider charges for storage or data transfer. Set a monthly usage limit in each provider's console too.
- **A cron entry runs at most once a week** (`lib/jobs/weekly-gate.ts`, in the cron route): a second call within 6.9 days is refused before any work, whoever calls it. A failed run is not retried; it waits for its next scheduled week.
- **No automatic retries:** the scheduled `retry-failed` does nothing; only Admin → Jobs → Run now retries.
- **Reclassification runs by itself:** `reclassify-content` has its own weekly cron entry (Monday 08:40 UTC) and is on by default (no stored switch means on; Admin → Automation → **Scheduled reclassification** pauses it, and an explicit off stays off). Image enrichment is likewise on by default.
- **New reviews find their official page by themselves:** the weekly `reviewed-price-check` first searches, free and without AI, the official page of each published review that has none (stored commerce products, the brand's sitemap, a Shopify `/products.json` when robots.txt allows), at most 8 reviews per run, and keeps a page only if it passes the same strict checks as every other page (exact name or identifier, the brand, the exact variant for a price, a loadable maker photo). Nothing found means nothing changes; it is retried the next week. Found pages are re-verified weekly and dropped when they stop passing. Your Owner list rows and Admin edits always win. A brand missing from the brand registry is resolved the same way, free: its official domain is taken only from the one fitting Wikidata entity or a strict guessed domain whose homepage verifiably names the brand (robots.txt and 403 respected, parking and lookalikes rejected), kept in a free-only store and, so its maker photo can show, a DISABLED registry brand marked free-only (the same mechanism as the Owner list: no paid crawl, discovery or Apify run can ever select it; an enabled registry brand of the same name always wins). It is re-verified weekly and withdrawn when it stops verifying. Ambiguous or unverified stays "no brand" in the job result.

### 6a1b. Live search daily limit
Live search (the search page and `/api/price-search`) counts towards the $5 daily limit of all paid APIs (section 6a1); `PRICE_SEARCH_DAILY_CAP_USD` (default $5) can give it a lower limit of its own, per business day (Asia/Kolkata). Each engine call first reserves its worst case (results asked × `PRICE_SEARCH_COST_PER_RESULT_USD`, default $0.0035) in the database in one atomic statement, then gives back what the engine did not return (an empty or unreadable answer stays counted). At the limit live search is off until the next day; the search page shows the answer saved for that query, answers saved for related queries, and the site's stored products that share a word with it. If the counter cannot be read, live search is treated as off. Cached repeats cost nothing.

## 6a2. Products published from visitors' searches

The price API key (`PRICE_SEARCH_API_KEY`) is used ONLY when a visitor submits a search. There is no schedule, cron job, Admin job or background task that calls it (the former `daily-products` job and its `RIGHTPRICE_API_KEY` are removed). Crawlers, link prefetches and non-browser clients never trigger a live call: they get stored products only. The Admin go-live check does not call the engine either (set `PRICE_SEARCH_PROBE=true` only if you deliberately want one probe).

After a real live search, the validated results (name, positive price in a real currency, https seller link, own product photo, price window) are saved in `feed_products` (at most 25 per search, 1,000 new rows a day), so they show on `/products` and in `/search` by the site's normal rules. The same seller link updates its price and check time instead of adding a row. The visitor's query text is never stored with them. A product not seen for 21 days (`PRODUCT_FEED_MAX_AGE_DAYS`) stops showing. Nothing is deleted. If the database save fails, the visitor still sees the live result.

## 6b. Price search engine (optional)

The site can ask your own price engine for prices whenever a visitor searches. Code:
`lib/price-search/` (client + validation), shown in `/search` ("Prices" group) and available as
`GET /api/price-search?q=…`.

1. Set in Vercel (Production): `PRICE_SEARCH_API_URL` (https endpoint) and, if it needs one,
   `PRICE_SEARCH_API_KEY`. Header name, scheme (`Bearer` or bare key), GET/POST, the query and
   limit parameter names are configurable (`.env.example`).
2. Admin → **Go-live** → run live checks: the `priceSearch` row calls the engine once with a sample
   query and reports how many results are valid.
3. Try it: `/search?q=laptop` or `/api/price-search?q=laptop`.

**What the engine must return.** JSON: a list (or `{ results | items | data | products | offers: [...] }`).
Each result needs a name (`name`/`title`), a positive price (`price`, number or "$29.99"), a currency
(`currency`, or a symbol in the price), and an https link (`url`/`link`). Optional: seller
(`seller`/`store`/`merchant`), brand, previous price (`list_price`/`original_price`, shown only when above
the price), availability, and a check time (`checked_at`/`updated_at`; a time older than the 8-day price
window hides the result). A result missing a required field is dropped, never repaired. If your field
names differ, tell us the response shape and the mapping in `lib/price-search/normalize.ts` is adjusted.

**Behaviour.** One engine call per distinct query (cached 15 min), at most 30 searches/minute per
visitor IP on the API. If the engine is slow (6 s), down or returns junk, the page simply shows no
price group; nothing breaks.

## 6c. Paid-API call guard (all paid / quota APIs)

Every call to Apify, Pexels, the image enrichment service, Keyword-to-Blog and the Content
API goes through `lib/ops/api-guard.ts`: **one call per unit of work per trigger** (a brand, a review
source, a run, a page, a search query) — no duplicate, no retry, no parallel call.

- **Before the call** it checks configuration and authentication, the request parameters, that the
  database is reachable and its schema matches this build, and the budget or quota. Then it writes an
  atomic idempotency marker (a duplicate trigger for the same unit finds it and does not call; writing
  it also proves the result can be saved). The first failing check skips the call and is logged as
  `api call skipped` with the exact `code` and `reason` (Vercel logs, stage `API_GUARD`).
- **After the call** the response is validated before anything is saved. A failed call is not retried;
  the unit is due again at its next scheduled trigger.
- **Reuse**: inside one job run, a run status, a dataset or a search result is fetched once and reused;
  a dataset already stored (raw records) is never downloaded again.
- **Budget**: an Apify start is refused when the recorded spend plus the expected cost of runs still in
  flight plus this run would pass `COMMERCE_MONTHLY_BUDGET_USD`. Keyword-to-Blog uses one key per attempt
  (the fallback key only for the next attempt after the primary is refused). Pexels is not called again
  after a 429 until its reset time.

## 7. Other integrations shown in Admin → Integrations

| Integration | Variables |
|---|---|
| Pexels images | `PEXELS_API_KEY` |
| Price search engine | `PRICE_SEARCH_API_URL` (optional `PRICE_SEARCH_API_KEY`; section 6b) |
| Keyword-to-Blog | `KEYWORD_TO_BLOG_API_URL`, `KEYWORD_TO_BLOG_API_KEY` (optional `KEYWORD_TO_BLOG_API_KEY_SECONDARY`) |
| Analytics | first-party events need only `DATABASE_URL`; optional `NEXT_PUBLIC_ANALYTICS_ID` (public) |
| Cron | `CRON_SECRET` (Vercel sends it automatically to `/api/cron/*`) |

## 8. Production admin check

```sh
export ADMIN_EMAIL=…                       # or keep both in .env.local
read -s ADMIN_PASSWORD && export ADMIN_PASSWORD
npx tsx scripts/verify-admin.ts            # default https://made4buyers.com; --base-url to override
```

Headless Chromium signs in, opens every admin page (dashboard, commerce engine, commerce
sources/products/deals/runs, sources, products, deals, schedules, data audit, images,
keywords, jobs, go-live, integrations), checks HTTP 200, no error boundary, the heading and
content, checks the session cookie (HttpOnly, Secure, SameSite=Strict, `__Host-` prefix), signs out
and prints a pass/fail table. Credentials are never printed. Needs `npx playwright install chromium`
once.
