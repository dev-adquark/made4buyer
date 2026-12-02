import Link from "next/link";
import Flash from "@/components/flash";
import { ActionForm, Badge, CostBadge, when } from "@/components/admin-ui";
import { param, requireAdminPage, type SearchParams } from "@/lib/admin/guard";
import { integrationStatus } from "@/lib/config";
import { db } from "@/lib/db";
import { jobOutcome, JOBS } from "@/lib/jobs/registry";
import { apifyConfigured } from "@/lib/pipeline/apify";
import { paidSpendToday, productFeedReservation } from "@/lib/ops/daily-ledger";
import { affiliateCost, apifyCommerceCost, apifyReviewCost, contentApiCost, gscCost, keywordToBlogCost, pexelsCost, rewriteCost, type CostInfo } from "@/lib/ops/api-costs";

const FREE: CostInfo = { nature: "FREE", label: "Free", detail: "No external paid/quota API is called." };

/** Which external cost (lib/ops/api-costs.ts) each job's "Run now" can incur. Computed once per page load, not invented per job. */
function jobCosts(review: CostInfo, commerce: CostInfo, kwToBlog: CostInfo, pexels: CostInfo, gsc: CostInfo, contentApi: CostInfo, affiliate: CostInfo, rewrite: CostInfo): Record<keyof typeof JOBS, CostInfo> {
  return {
    "content-rewrite": rewrite,
    ingest: contentApi,
    "scrape-sources": review,
    "collect-scrapes": review,
    "retry-failed": FREE,
    "cleanup-cache": FREE,
    "publish-cycle": FREE,
    "fix-title-years": FREE,
    "enrich-products": FREE,
    "daily-article": kwToBlog,
    "reclassify-content": FREE,
    "enrich-images": pexels,
    "image-integrity": FREE,
    "detect-stale": FREE,
    "inspect-index": gsc,
    "commerce-discover": commerce,
    "commerce-collect": commerce,
    "affiliate-links": affiliate,
    "commerce-validate-links": FREE,
    "commerce-match-reviewed": FREE,
    "commerce-match-reviewed-apply": FREE,
    "commerce-official-verify": FREE,
    "reviewed-price-check": FREE,
    "reviewed-price-check-dry": FREE,
    "comparison-image-check": FREE,
    "commerce-classify-deals": FREE,
    "data-audit": FREE,
    "deals-weekly-refresh": commerce,
    "brand-logos": FREE,
    "commerce-direct-crawl": FREE,
    "deal-price-recheck": FREE,
    "daily-products": { nature: "PAID_UNTRACKED", label: `Paid · up to $${productFeedReservation().usd.toFixed(2)} per run`, detail: "One call to the price API, billed per result returned; reserved from the daily paid limit." },
    "product-feed-use-api": FREE,
    "commerce-multibrand-crawl": commerce,
  };
}

export const dynamic = "force-dynamic";
export const metadata = { title: "Jobs & runs" };

const DESCRIPTIONS: Record<keyof typeof JOBS, string> = {
  ingest: "Fetch the legacy Content API (skipped when not configured) and run all review stages.",
  "scrape-sources": "Start Apify Web Scraper runs for enabled review sources whose crawl interval has elapsed (robots.txt checked first).",
  "collect-scrapes": "Poll running Apify runs; fetch finished datasets, reject invalid pages with a reason, and ingest the rest; fresh items are published automatically.",
  "retry-failed": "Not run automatically (automatic retries are off): Run now retries the failed pipeline items that are due. A scheduled call does nothing.",
  "cleanup-cache": "Delete expired admin sessions, rate-limit buckets and stale locks.",
  "publish-cycle": "Publish QA-passing reviews automatically (pause it in Admin → Automation).",
  "fix-title-years": "Remove years from external titles that are newer than the source's own published/updated date (original kept in sourceData.originalTitle). Never changes slugs, bodies or Keyword-to-Blog posts; rebuilds live pages.",
  "enrich-products": "Enrich product facts field by field (review source, known manufacturer/retailer pages) with provenance; exact-product match required; never guesses.",
  "daily-article": "Once a week (Monday 08:00 Asia/Kolkata): publish one content post (the MORNING slot guide): next topic from the queue, duplicate checks, Keyword-to-Blog, content and SEO QA, unique image, then publish. Does nothing when no slot is due or it is already published. See Admin → Daily articles.",
  "reclassify-content": "Re-run entity extraction, content-kind detection (review / comparison / buying guide), product linking and categorization for existing content after rule or taxonomy changes. Never changes publish state; rebuilds live pages. The weekly scheduled run (Monday 08:40 UTC) is off until Admin → Automation → Scheduled reclassification is switched on.",
  "enrich-images": "Give published and QA reviews a verified photo of the exact product, else the Image unavailable placeholder (never a stock photo); guides and topic articles may get a labelled on-topic Pexels photo. Replaces broken images, never downgrades a good one, stops on a Pexels rate limit.",
  "image-integrity": "Re-check live hero images (IMAGE_INTEGRITY_PER_RUN, default 80; HEAD then a 1-byte GET, 400 ms apart; skips images checked in 20 h). Broken → FAILED so pages show the category image at once; unreachable twice in a row → FAILED; HTTP 429 skips that host for the run; a recovered URL is restored. Commons group shots (file names several products) are FAILED as not exact. Also fills missing deal-card product images from stored raw records. Audited; never deletes.",
  "detect-stale": "Flag published reviews whose source article is older than STALE_REVIEW_MONTHS (default 18) and AI guides older than STALE_GUIDE_MONTHS (default 12) as CONTENT_STALE in Failures. Nothing is unpublished automatically.",
  "inspect-index": "Inspect published URLs with the Search Console URL Inspection API, then submit /sitemap.xml when it was not submitted in 7 days and record a 28-day clicks/impressions snapshot (Admin → Integrations). Does nothing until GSC_SITE_URL and GSC_SERVICE_ACCOUNT_JSON are set.",
  "commerce-discover": "For due brands (COMMERCE_BRANDS_PER_RUN, default 10): discover product URLs on the official site and start one Apify Web Scraper run per brand (robots.txt respected; skipped when the monthly Apify budget is spent).",
  "commerce-collect": "Collect finished commerce runs: store raw records, normalize, match exactly to Made4Buyers products, write facts and offers with provenance; mark offers older than the public price window (PRODUCT_PRICE_MAX_AGE_HOURS) as stale. Then applies the affiliate provider (see affiliate-links).",
  "affiliate-links": "Apply the configured affiliate provider (AFFILIATE_PROVIDER: amazon, skimlinks, impact) to offers: store the provider-generated link only for destinations that provider supports, verified; any error keeps the plain link. With no provider configured, every affiliate link is removed so links stay plain.",
  "commerce-validate-links": "Check offer destination links not checked in 24 h (FRESH first; COMMERCE_LINK_CHECKS_PER_RUN, default 60; robots.txt respected, one request at a time per site). Broken, off-site and repeatedly unreachable links are hidden publicly; offers are never deleted.",
  "commerce-match-reviewed": "Dry run, not scheduled: matches stored commerce products that are not linked yet to the products of published reviews (exact GTIN, or brand + MPN/model, with exactly one candidate; a name-only match is listed as needing review). Reports how many reviewed products have a current, only a stale, or no offer. Writes nothing; no page is fetched, no API called.",
  "commerce-match-reviewed-apply": "Not scheduled, admin only. Run commerce-match-reviewed first: this attaches exactly those identifier matches, with the evidence in the match log. Safe to repeat. Prices stay hidden unless checked within the public freshness window; no page is fetched, no API called.",
  "reviewed-price-check": "Weekly (Monday, in the weekly-content group) and free: first applies the repository’s Owner list (database only; a URL an admin removed or saved is left as the admin set it), then reads each reviewed product's confirmed official page (Admin → Reviewed prices), or its already linked official page, once with a direct fetch (robots.txt respected, no retry), and stores the price and maker photo only on an exact identity. Prices show for the public price window (8 days) after the check. No paid API can be called.",
  "reviewed-price-check-dry": "Dry run of reviewed-price-check: fetches the same pages and reports the price and photo found, or why a page was rejected. Writes nothing.",
  "comparison-image-check": "Weekly (Monday, in the weekly-content group) and free: requests every official tool image of the comparison articles (data/commerce/comparison-images.csv). A broken one is replaced by the og:image of the row’s official source page only when that og:image named the file while it worked and the new one passes the same host rules and loads, else the tool shows a plain tile with its name. A refusal (403, 429, robots.txt, a bot check) or an unreachable host changes nothing.",
  "commerce-official-verify": "Label products VERIFIED only when an exact-matched page on the brand's official domain exists; otherwise MISMATCH (official page is another variant), NOT_FOUND (brand crawled in 30 days, no match) or unchecked.",
  "commerce-classify-deals": "Store each offer's deal status (ACTIVE, VERIFIED, EXPIRED, INVALID, BROKEN, CONFLICTING, UNVERIFIED) using the same decision /deals makes live. Writes only changes, each recorded as a verification event (into/out of ACTIVE also audited). /deals itself always decides live.",
  "data-audit": "Scan published content and commerce data for unverified, stale, conflicting, duplicate, broken and unsourced items (Admin → Data audit); the only fix is FRESH→STALE for offers past the public price window, audited. Never deletes or rewrites.",
  "deals-weekly-refresh": "Weekly deals refresh (slot set in Admin → Commerce; default Sunday 06:00 UTC). Called daily; runs once per week: collect runs → stale offers → price re-check runs for brands with deals → discovery for brands not crawled in 7 days → every offer link → official verification → data audit → summary. Resumable across invocations (hourly discover passes continue it); one brand failing never stops it. Run now forces a sweep.",
  "brand-logos": "Official brand logos for brands never checked, checked over 30 days ago or FAILED over a day ago (BRAND_LOGOS_PER_RUN, default 15; robots.txt respected, ≤ 1 request/s per site): the official home page's JSON-LD Organization logo, else its SVG / ≥ 96 px icons (on the brand's own domain only), else the Wikidata item with the brand's official website and name → its Commons logo (free licence). Every file is fetched and checked; nothing is guessed. Admin overrides (Sources) are never overwritten.",
  "daily-products": "Once a week (Monday 04:20 UTC; a scheduled run is skipped if the last one was under 6 days ago), free of Apify while the price API works: reads the product feed (RIGHTPRICE_API_KEY), in one call (the page is sized to PRODUCT_FEED_MAX_RUN_USD, $1.75 = 500 results, reserved from the daily paid limit) and adds every valid product with a photo to the Products page, to search and to Find my match (categories without reviews). Nothing is deleted; products the feed stops listing disappear after a week. Three runs in a row with no valid product switch the feed to Apify mode: the API is no longer called, one Apify commerce run is started (existing budget and switches), and the products that engine scrapes are mirrored every day.",
  "product-feed-use-api": "Not scheduled. Run now puts the product feed back on the price API after it switched to Apify mode (three daily runs in a row with no valid product). There is no automatic way back.",
  "deal-price-recheck": "Four passes, every Monday (each cron entry runs once a week), free (no Apify): re-reads the current price of every deal (list price above price) last checked over 20 hours ago, straight from the brand's own product page (robots.txt respected), most deals first, within a 230 s budget. A price that moved is updated, an ended deal stops showing, and a live one stays inside the public price window. Never changes a brand's discovery schedule.",
  "commerce-direct-crawl": "Two passes, every Monday (each cron entry runs once a week), no Apify: for up to COMMERCE_DIRECT_BRANDS_PER_RUN (15) due brands per pass, discovers product URLs the same way commerce-discover does (sitemap, robots.txt respected), then fetches each page directly (a plain HTTP GET) and runs it through the same normalize/match/offer pipeline. No budget, no cloud actor, no cost. Independent of commerce-discover/commerce-collect; a brand crawled by either keeps the same next-crawl schedule.",
  "commerce-multibrand-crawl": "One Apify call for every due brand (up to COMMERCE_BRANDS_PER_RUN) instead of one call per brand: the page function resolves each page's own brand by hostname. Admin-triggered only (no cron entry yet); a brand with a permanent error (an Apify account/permission block) or nothing to crawl is left out of the call, not retried.",
  "content-rewrite": "Biweekly (1st/15th): rewrites up to REWRITE_PER_RUN_LIMIT published reviews still on EXCERPT rights (scraped third-party reviews, including the one-time backfill of already-published ones) into original wording via the Claude API, every factual claim preserved — budget-capped (REWRITE_MONTHLY_BUDGET_USD). A rewrite sharing too much phrasing with the source is rejected and retried later, up to REWRITE_MAX_ATTEMPTS. A successful rewrite publishes in full as Made4Buyers' own content, with no third-party name or link.",
};

export default async function JobsPage({ searchParams }: { searchParams: SearchParams }) {
  await requireAdminPage();
  const sp = await searchParams;
  const [locks, runs, lastRuns, review, commerce, kwToBlog, rewrite, today] = await Promise.all([
    db.jobLock.findMany(),
    db.revalidationRun.findMany({ orderBy: { startedAt: "desc" }, take: 30 }),
    db.auditLog.findMany({ where: { entityType: "job", action: { startsWith: "job.run." } }, orderBy: { createdAt: "desc" }, distinct: ["entityId"], select: { entityId: true, actor: true, createdAt: true, metadata: true } }),
    apifyReviewCost(),
    apifyCommerceCost(),
    keywordToBlogCost(),
    rewriteCost(),
    paidSpendToday(),
  ]);
  const integrations = integrationStatus();
  const costs = jobCosts(review, commerce, kwToBlog, pexelsCost(), gscCost(), contentApiCost(), affiliateCost(), rewrite);
  const blocked: Partial<Record<keyof typeof JOBS, string | undefined>> = {
    ingest: integrations.contentApi !== "READY" ? "CONTENT_API_URL not configured" : undefined,
    "inspect-index": integrations.gsc !== "READY" ? "Search Console not configured" : undefined,
    "scrape-sources": apifyConfigured() ? undefined : "APIFY_API_TOKEN not configured",
    "collect-scrapes": apifyConfigured() ? undefined : "APIFY_API_TOKEN not configured",
    "content-rewrite": rewrite.nature === "PAID_UNTRACKED" && rewrite.label.includes("not configured") ? "OPENROUTER_API_KEY / ANTHROPIC_API_KEY not configured" : undefined,
  };
  return (
    <>
      <h1>Jobs &amp; runs</h1>
      <Flash ok={param(sp, "ok")} error={param(sp, "error")} />
      <p className="muted">Scheduled daily via Vercel Cron (vercel.json) and hourly or six-hourly via the GitHub Actions workflow, both at /api/cron/&lt;job&gt; (Bearer CRON_SECRET — {integrations.cron}). Every job holds a DB lock; stale locks expire automatically.</p>
      <p data-testid="paid-today">
        Paid APIs today ({today.day}, India time):{" "}
        {today.readable ? (
          <>
            <strong>
              ${today.spentUsd.toFixed(2)} of ${today.capUsd.toFixed(2)}
            </strong>{" "}
            reserved or spent in {today.calls} paid call{today.calls === 1 ? "" : "s"}. <Badge value={today.spentUsd >= today.capUsd ? "BUDGET_EXHAUSTED" : "within limit"} tone={today.spentUsd >= today.capUsd ? "warn" : "ok"} />
          </>
        ) : (
          <>
            <Badge value="BUDGET_UNVERIFIED" tone="warn" /> the spend ledger cannot be read: paid calls are refused.
          </>
        )}
      </p>
      <p className="small muted">
        Cost (lib/ops/api-costs.ts): Free · Paid with a real tracked $ budget (basis: {review.basis === "estimated" || commerce.basis === "estimated" ? "includes an estimate for runs Apify has not reported yet" : "Apify-reported actual"}) · a paid plan this app cannot price per request (a quota is shown instead) · or unavailable. Full provider list and $ figures: <Link href="/admin/integrations">Integrations</Link>.
      </p>
      <div className="table-wrap">
        <table className="table responsive">
          <thead>
            <tr>
              <th scope="col">Job</th>
              <th scope="col">What it does</th>
              <th scope="col">Cost</th>
              <th scope="col">Last run</th>
              <th scope="col">Lock</th>
              <th scope="col">Run</th>
            </tr>
          </thead>
          <tbody>
            {(Object.keys(JOBS) as Array<keyof typeof JOBS>).map((name) => {
              const last = lastRuns.find((r) => r.entityId === name);
              const outcome = last ? jobOutcome(last.metadata) : undefined;
              const lock = locks.find((l) => l.name === (name === "ingest" ? "ingestion" : `job:${name}`));
              const cost = costs[name];
              return (
                <tr key={name}>
                  <td data-label="Job">
                    <code>{name}</code>
                  </td>
                  <td data-label="What it does" className="small">{DESCRIPTIONS[name]}</td>
                  <td data-label="Cost">
                    <CostBadge cost={cost} />
                  </td>
                  <td data-label="Last run" className="small">
                    {last && outcome ? (
                      <>
                        <Badge value={outcome.status} tone={outcome.ran ? "ok" : "warn"} /> {when(last.createdAt)} by {last.actor}
                        {outcome.reason && <div className="muted">{outcome.reason}</div>}
                      </>
                    ) : (
                      "No run recorded"
                    )}
                  </td>
                  <td data-label="Lock">{lock ? <Badge value={lock.expiresAt > new Date() ? `held until ${when(lock.expiresAt)}` : "stale (will be recovered)"} tone="warn" /> : "free"}</td>
                  <td data-label="Run">
                    <ActionForm
                      action="/api/admin/jobs"
                      fields={{ job: name }}
                      label="Run now"
                      returnTo="/admin/jobs"
                      disabledReason={blocked[name]}
                      confirm={cost.nature === "PAID_TRACKED" && cost.exhausted ? `${cost.label}: this month's budget is used up — the job will refuse to spend more. Run it anyway?` : cost.nature === "PAID_TRACKED" || cost.nature === "PAID_UNTRACKED" ? `${name} is paid (${cost.label}). Run it now?` : undefined}
                    />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <h2>Recent runs</h2>
      <div className="table-wrap">
        <table className="table responsive">
          <thead>
            <tr>
              <th scope="col">Started</th>
              <th scope="col">Type</th>
              <th scope="col">Trigger</th>
              <th scope="col" className="num">Checked</th>
              <th scope="col" className="num">OK</th>
              <th scope="col" className="num">Failed</th>
              <th scope="col">Reasons</th>
              <th scope="col">Status</th>
            </tr>
          </thead>
          <tbody>
            {runs.map((r) => (
              <tr key={r.id}>
                <td data-label="Started">{when(r.startedAt)}</td>
                <td data-label="Type">{r.type}</td>
                <td data-label="Trigger">{r.trigger}</td>
                <td data-label="Checked" className="num">{r.checkedCount}</td>
                <td data-label="OK" className="num">{r.successCount}</td>
                <td data-label="Failed" className="num">{r.failureCount}</td>
                <td data-label="Reasons" className="small">
                  {r.reasonBreakdown ? Object.entries(r.reasonBreakdown as Record<string, number>).map(([k, v]) => `${k}: ${v}`).join(", ") : "—"}
                  {r.errorMessage && <div className="muted">{r.errorMessage}</div>}
                </td>
                <td data-label="Status">
                  <Badge value={r.status} />
                </td>
              </tr>
            ))}
            {!runs.length && (
              <tr>
                <td colSpan={8}>No runs yet.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}
