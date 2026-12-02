import { db } from "@/lib/db";
import { gscConfigured, inspectUrl } from "@/lib/gsc";
import { recordFailure, resolveFailures } from "@/lib/pipeline/failures";
import { runCollectScrapes, runScrapeSources } from "@/lib/pipeline/apify";
import { runIngestion } from "@/lib/pipeline/ingest";
import { reviewUrl } from "@/lib/pipeline/render-model";
import { config } from "@/lib/config";
import { withApiInvocation, withBudgetStatus } from "@/lib/ops/api-guard";
import { LockHeldError, withLock } from "./lock";
import { errorSummary, finishJobRun, recordJobRun, runStatusFor, startJobRun } from "./run-log";
import { runDataAudit } from "@/lib/ops/data-audit";
import { runCommerceCollect, runCommerceDirectCrawl, runCommerceDiscover, runDealPriceRecheck, runMultiBrandCrawl } from "@/lib/commerce/pipeline";
import { runLinkValidation } from "@/lib/commerce/link-check";
import { runOfficialVerify } from "@/lib/commerce/official";
import { runClassifyDeals } from "@/lib/commerce/classify";
import { runBrandLogos } from "@/lib/commerce/brand-logos";
import { runMatchReviewedProducts } from "@/lib/commerce/match-reviewed";
import { runReviewedPriceCheck } from "@/lib/commerce/reviewed-price/check";
import { publishReviewedPrices } from "@/lib/commerce/reviewed-price/publish";
import { log } from "@/lib/log";
import { runAutoDiscovery } from "@/lib/commerce/reviewed-price/auto-discovery";
import { runWeeklyOwnerList } from "@/lib/commerce/reviewed-price/owner-list";
import { runContentRewrite } from "@/lib/pipeline/rewrite";
import { pruneVerificationEvents } from "@/lib/commerce/verification-events";
import { continueWeeklyRefresh, runWeeklyRefresh } from "@/lib/commerce/weekly-refresh";
import { allowed, type SwitchKey } from "@/lib/automation/settings";
import { runDailyArticle } from "@/lib/automation/daily-article";
import { runImageBackfillWithCorrection } from "@/lib/images/hero-correction";
import { runImageIntegrity } from "@/lib/images/integrity";
import { runComparisonImageCheck } from "@/lib/images/comparison-image-check";
import { runAffiliateLinks } from "@/lib/affiliate/apply";
import { runGscMaintenance } from "@/lib/gsc";
import { runReclassify } from "./reclassify";
import { runStaleContentDetection } from "./stale-content";
import { runTitleYearFix } from "./title-years";
import { runCacheCleanup, runFailedRetry, runPublishCycleJob, runProductEnrichment } from "./revalidation";

/**
 * Scheduled jobs exposed at /api/cron/<name>. Every job runs under a DB lock (concurrent
 * invocations get HTTP 409) and is idempotent: re-running only re-checks due work.
 */

async function runIndexInspection(trigger: string) {
  if (!gscConfigured()) return { status: "NOT_AVAILABLE_IN_ENVIRONMENT", inspected: 0 };
  const cutoff = new Date(Date.now() - 7 * 24 * 3_600_000);
  const reviews = await db.normalizedReview.findMany({
    where: { status: "PUBLISHED", indexChecks: { none: { checkedAt: { gte: cutoff } } } },
    orderBy: { publishedAt: "asc" },
    take: config.gsc.inspectionsPerRun(),
    select: { id: true, slug: true },
  });
  let inspected = 0;
  let errors = 0;
  for (const r of reviews) {
    const url = reviewUrl(r.slug);
    try {
      const result = await inspectUrl(url);
      await db.searchIndexCheck.create({ data: { normalizedReviewId: r.id, url, verdict: result.verdict, coverageState: result.coverageState, lastCrawlTime: result.lastCrawlTime } });
      await resolveFailures({ stage: "INDEX_INSPECTION", entityType: "search_index", entityId: r.id });
      inspected++;
    } catch (error) {
      errors++;
      await db.searchIndexCheck.create({ data: { normalizedReviewId: r.id, url, verdict: "ERROR", error: String(error).slice(0, 500) } });
      await recordFailure({ stage: "INDEX_INSPECTION", code: "GSC_INSPECTION_FAILED", message: String(error), entityType: "search_index", entityId: r.id, normalizedReviewId: r.id });
    }
  }
  return { status: "OK", inspected, errors, trigger };
}

/** The repository's Owner list first (database only; admin removals and edits win), then the free price check. A list that cannot be applied never stops the check. */
async function runOwnerListThenCheck(trigger: string) {
  const ownerList = await runWeeklyOwnerList().catch((error: unknown) => {
    log.error("weekly owner list failed", { stage: "COMMERCE", trigger, error: String(error).slice(0, 300) });
    return { error: String(error).slice(0, 200) };
  });
  // Then, for each published review that still has no official page, an automatic and free search (stored products, the brand's sitemap, a Shopify catalogue) whose every candidate must pass the check's strict page judgement. Bounded; never stops the check.
  const autoDiscovery = await runAutoDiscovery(trigger).catch((error: unknown) => {
    log.error("weekly auto discovery failed", { stage: "COMMERCE", trigger, error: String(error).slice(0, 300) });
    return { error: String(error).slice(0, 200) };
  });
  const check = await runReviewedPriceCheck(trigger, { publish: publishReviewedPrices });
  const found = "found" in autoDiscovery ? ` Auto discovery: ${autoDiscovery.found} found of ${autoDiscovery.attempted} tried (${autoDiscovery.deferred} deferred, ${autoDiscovery.noBrand} without a registry brand).` : "";
  return { ...check, reason: `${check.reason}${found}`.slice(0, 1200), ownerList, autoDiscovery };
}

/** The dry run also reports what the automatic discovery would find (it saves nothing). */
async function dryCheckWithDiscovery(trigger: string) {
  const autoDiscovery = await runAutoDiscovery(trigger, { dryRun: true }).catch((error: unknown) => ({ error: String(error).slice(0, 200) }));
  return { ...(await runReviewedPriceCheck(trigger, { dryRun: true })), autoDiscovery };
}

export const JOBS = {
  // The legacy Content API feed is optional now that editorial reviews come from Apify sources.
  ingest: { lockTtlMs: 20 * 60_000, run: (trigger: string) => (config.contentApi.url() ? runIngestion({ trigger }) : Promise.resolve({ status: "SKIPPED", reason: "CONTENT_API_URL not configured; reviews come from Apify sources" })), locked: false },
  "scrape-sources": { lockTtlMs: 10 * 60_000, run: (trigger: string) => runScrapeSources(trigger), locked: true },
  "collect-scrapes": { lockTtlMs: 20 * 60_000, run: (trigger: string) => runCollectScrapes(trigger), locked: true },
  // No automatic retries: a scheduled run does nothing; failed items are retried only by a person (Admin → Jobs → Run now).
  "retry-failed": {
    lockTtlMs: 15 * 60_000,
    run: (trigger: string) => (trigger.startsWith("admin:") ? runFailedRetry({ trigger }) : Promise.resolve({ status: "SKIPPED", reason: "automatic retries are off; retry failed items from Admin → Jobs → Run now" })),
    locked: true,
  },
  // Also prunes commerce verification events older than 90 days (the latest per entity + kind is always kept).
  "cleanup-cache": {
    lockTtlMs: 10 * 60_000,
    run: async (trigger: string) => {
      const r = await runCacheCleanup({ trigger });
      // Data API request log: 30 days.
      await db.dataApiRequest.deleteMany({ where: { at: { lt: new Date(Date.now() - 30 * 86_400_000) } } }).catch(() => null);
      const pruned = await pruneVerificationEvents(90).catch((error: unknown) => ({ deleted: 0, error: String(error).slice(0, 200) }));
      return { ...r, verificationEventsPruned: pruned.deleted, ...("error" in pruned ? { verificationEventsPruneError: pruned.error } : {}) };
    },
    locked: true,
  },
  "publish-cycle": { lockTtlMs: 10 * 60_000, run: (trigger: string) => runPublishCycleJob({ trigger }), locked: true },
  // 08:00 and 19:00 Asia/Kolkata. Idempotent: acts only when a slot is due and not done.
  "daily-article": { lockTtlMs: 6 * 60_000, run: (trigger: string) => runDailyArticle(trigger), locked: true },
  "reclassify-content": { lockTtlMs: 20 * 60_000, run: (trigger: string) => runReclassify(trigger), locked: true },
  "fix-title-years": { lockTtlMs: 10 * 60_000, run: (trigger: string) => runTitleYearFix(trigger), locked: true },
  "enrich-images": { lockTtlMs: 20 * 60_000, run: (trigger: string) => runImageBackfillWithCorrection(trigger, { limit: 60, pauseMs: 250 }), locked: true },
  // Image integrity (lib/images/integrity.ts): broken hero images fall back to the placeholder, recovered ones are restored; never deletes.
  "image-integrity": { lockTtlMs: 15 * 60_000, run: (trigger: string) => runImageIntegrity(trigger), locked: true },
  "detect-stale": { lockTtlMs: 10 * 60_000, run: (trigger: string) => runStaleContentDetection(trigger), locked: true },
  // URL inspection, then sitemap submission (when due) and a search-analytics snapshot (lib/gsc.ts).
  "inspect-index": {
    lockTtlMs: 20 * 60_000,
    run: async (trigger: string) => {
      const inspection = await runIndexInspection(trigger);
      if (inspection.status !== "OK") return inspection;
      return { ...inspection, maintenance: await runGscMaintenance().catch((error: unknown) => ({ status: "ERROR", error: String(error).slice(0, 200) })) };
    },
    locked: true,
  },
  "enrich-products": { lockTtlMs: 20 * 60_000, run: (trigger: string) => runProductEnrichment({ trigger }), locked: true },
  // Commerce intelligence engine (Apify, budget-capped): discover → start runs; collect → match → offers.
  // Each discover pass first collects finished product runs, so the hourly passes keep
  // collection current without relying on any other scheduler.
  "commerce-discover": {
    lockTtlMs: 15 * 60_000,
    run: async (trigger: string) => {
      const t0 = Date.now();
      const collected = await runCommerceCollect(trigger);
      const discover = await runCommerceDiscover(trigger);
      // Carries an in-progress weekly deals sweep on with the time this invocation has left (≤ 90 s; one settings read when idle).
      const weekly = await continueWeeklyRefresh(trigger, { budgetMs: Math.min(90_000, 250_000 - (Date.now() - t0)) });
      return { ...discover, collected: { checked: collected.checked, collected: collected.collected, staleOffers: collected.staleOffers }, weekly: { status: weekly.status, ...(weekly.reason ? { reason: weekly.reason } : {}) } };
    },
    locked: true,
  },
  // Also applies the configured affiliate provider to offers (lib/affiliate/apply.ts; a no-op revert-to-plain when none is configured).
  "commerce-collect": {
    lockTtlMs: 20 * 60_000,
    run: async (trigger: string) => {
      const collected = await runCommerceCollect(trigger);
      const affiliate = await runAffiliateLinks(trigger).catch((error: unknown) => ({ status: "ERROR", error: String(error).slice(0, 200) }));
      return { ...collected, affiliate };
    },
    locked: true,
  },
  // Affiliate links on demand (Admin → Jobs / `npm run job -- affiliate-links`).
  "affiliate-links": { lockTtlMs: 10 * 60_000, run: (trigger: string) => runAffiliateLinks(trigger), locked: true },
  // Direct crawl (lib/commerce/direct-crawl.ts): no Apify, no cloud actor, no budget, no cost. A plain
  // HTTP GET per page (robots.txt checked first), reusing the same sitemap discovery and
  // normalize/match/offer pipeline Apify-sourced pages use. Independent of commerce-discover/collect.
  "commerce-direct-crawl": { lockTtlMs: 20 * 60_000, run: (trigger: string) => runCommerceDirectCrawl(trigger), locked: true },
  // Free deal price re-check (lib/commerce/pipeline.ts runDealPriceRecheck): several times a day,
  // re-reads every deal's price from the brand's own page so live deals stay inside the public price window.
  "deal-price-recheck": { lockTtlMs: 6 * 60_000, run: (trigger: string) => runDealPriceRecheck(trigger), locked: true },
  // One Apify call for every due brand at once (lib/commerce/pipeline.ts startMultiBrandRun), instead
  // of one call per brand. Admin-triggered only (no cron entry yet): run it from Admin → Commerce
  // once you've verified it against a few brands.
  "commerce-multibrand-crawl": { lockTtlMs: 20 * 60_000, run: (trigger: string) => runMultiBrandCrawl(trigger), locked: true },
  // Stored commerce products → reviewed products (lib/commerce/match-reviewed.ts): database only, not
  // scheduled. The first job only reports; the second writes, and only when a person runs it.
  "commerce-match-reviewed": { lockTtlMs: 10 * 60_000, run: (trigger: string) => runMatchReviewedProducts(trigger), locked: true },
  "commerce-match-reviewed-apply": {
    lockTtlMs: 10 * 60_000,
    run: (trigger: string) => (trigger.startsWith("admin:") ? runMatchReviewedProducts(trigger, { apply: true }) : Promise.resolve({ status: "SKIPPED", reason: "applying matches is admin-only: Admin → Jobs → Run now" })),
    locked: true,
  },
  // Admin-confirmed official pages of reviewed products (lib/commerce/reviewed-price): free direct
  // fetches only, once a week in the weekly-content cron group. The dry run only reports.
  "reviewed-price-check": { lockTtlMs: 6 * 60_000, run: (trigger: string) => runOwnerListThenCheck(trigger), locked: true },
  "reviewed-price-check-dry": { lockTtlMs: 6 * 60_000, run: (trigger: string) => dryCheckWithDiscovery(trigger), locked: true },
  // Official tool images of the comparison articles (lib/images/comparison-image-check.ts): free direct
  // requests only, once a week in the weekly-content cron group.
  "comparison-image-check": { lockTtlMs: 5 * 60_000, run: (trigger: string) => runComparisonImageCheck(trigger), locked: true },
  // Commerce verification: offer destination checks (robots.txt respected, ≤ COMMERCE_LINK_CHECKS_PER_RUN) and official-source status.
  "commerce-validate-links": { lockTtlMs: 10 * 60_000, run: (trigger: string) => runLinkValidation(trigger), locked: true },
  "commerce-official-verify": { lockTtlMs: 10 * 60_000, run: (trigger: string) => runOfficialVerify(trigger), locked: true },
  // Persisted deal status (lib/commerce/classify.ts): the /deals decision stored per offer for Admin and history.
  "commerce-classify-deals": { lockTtlMs: 10 * 60_000, run: (trigger: string) => runClassifyDeals(trigger), locked: true },
  // Data-integrity audit (lib/ops/data-audit.ts): flags only, plus two safe audited status fixes.
  "data-audit": { lockTtlMs: 10 * 60_000, run: (trigger: string) => runDataAudit(trigger), locked: true },
  // Weekly deals refresh (lib/commerce/weekly-refresh.ts): called daily; sweeps once per configured weekly slot, resumable.
  "deals-weekly-refresh": { lockTtlMs: 10 * 60_000, run: (trigger: string) => runWeeklyRefresh(trigger), locked: true },
  // Official brand logos (lib/commerce/brand-logos.ts): official site JSON-LD/icons, then Wikidata P154 → Commons; bounded, polite.
  "brand-logos": { lockTtlMs: 10 * 60_000, run: (trigger: string) => runBrandLogos(trigger), locked: true },
  // Content rewrite (lib/pipeline/rewrite.ts): Claude API rewrites EXCERPT-rights reviews into
  // original wording (budget-capped), so they publish with no third-party attribution. Covers the
  // backfill of already-published reviews too, a batch per run.
  "content-rewrite": { lockTtlMs: 15 * 60_000, run: (trigger: string) => runContentRewrite(trigger), locked: true },
} as const;

export type JobName = keyof typeof JOBS;

export function isJobName(name: string): name is JobName {
  return Object.prototype.hasOwnProperty.call(JOBS, name);
}

/** Admin switches that govern each scheduled job (the master switch always applies). */
export const JOB_SWITCHES: Partial<Record<string, SwitchKey[]>> = {
  ingest: ["external_ingestion"],
  "scrape-sources": ["external_ingestion"],
  "collect-scrapes": ["external_ingestion"],
  "daily-article": ["keyword_to_blog", "scheduled_publishing"],
  "publish-cycle": ["scheduled_publishing"],
  "enrich-images": ["image_enrichment"],
  "retry-failed": ["retries"],
  "enrich-products": ["product_enrichment"],
  "commerce-discover": ["commerce_engine"],
  "commerce-collect": ["commerce_engine"],
  "commerce-direct-crawl": ["commerce_engine"],
  "deal-price-recheck": ["commerce_engine"],
  "commerce-multibrand-crawl": ["commerce_engine"],
  "affiliate-links": ["commerce_engine"],
  "commerce-validate-links": ["commerce_engine"],
  "commerce-match-reviewed": ["commerce_engine"],
  "commerce-match-reviewed-apply": ["commerce_engine"],
  "commerce-official-verify": ["commerce_engine"],
  "reviewed-price-check": ["commerce_engine"],
  "reviewed-price-check-dry": ["commerce_engine"],
  "comparison-image-check": ["image_enrichment"],
  "commerce-classify-deals": ["commerce_engine"],
  "deals-weekly-refresh": ["commerce_engine"],
  "brand-logos": ["commerce_engine"],
  "content-rewrite": ["content_rewrite"],
  // Opt-in (default off): a deploy alone never re-files stored content.
  "reclassify-content": ["scheduled_reclassify"],
};

const DID_NOT_RUN = new Set(["PAUSED", "BLOCKED_BY_ENVIRONMENT", "NOT_AVAILABLE_IN_ENVIRONMENT", "NOT_CONFIGURED", "DISABLED", "SKIPPED", "FAILED", "AUTH_FAILED", "NOT_DUE", "BLOCKED", "RETRYING", "REJECTED", "BUDGET_EXHAUSTED", "BUDGET_UNVERIFIED"]);

/** Whether a job's result means it actually did its work, so callers never report a no-op as success. */
export function jobOutcome(result: unknown): { ran: boolean; status: string; reason?: string } {
  const r = (result ?? {}) as { status?: unknown; reason?: unknown };
  const status = typeof r.status === "string" ? r.status : "OK";
  return { ran: !DID_NOT_RUN.has(status), status, reason: typeof r.reason === "string" ? r.reason : undefined };
}

/**
 * Runs a job under its lock. Ingestion manages its own lock inside runIngestion. Every execution
 * (including paused, overlapping and failed ones) is recorded as one JobRun row (lib/jobs/run-log.ts).
 */
export async function runJob(name: JobName, trigger: string): Promise<unknown> {
  // Scheduled runs respect the admin switches; a manual "Run now" from Admin always runs.
  if (!trigger.startsWith("admin:")) {
    const gate = await allowed(...(JOB_SWITCHES[name] ?? []));
    if (!gate.ok) {
      await recordJobRun(name, trigger, { status: "PAUSED", outcome: "PAUSED", reason: gate.reason });
      return { status: "PAUSED", reason: gate.reason };
    }
  }
  const job = JOBS[name];
  const run = job.run as (trigger: string) => Promise<unknown>;
  const record = await startJobRun(name, trigger);
  try {
    // One invocation: a paid-API result fetched once is reused by every later step (lib/ops/api-guard.ts).
    const result = await withApiInvocation(async () => withBudgetStatus(await (job.locked ? withLock(`job:${name}`, job.lockTtlMs, () => run(trigger)) : run(trigger))), name);
    const outcome = jobOutcome(result);
    await finishJobRun(record, { status: runStatusFor(outcome), outcome: outcome.status, reason: outcome.reason });
    return result;
  } catch (error) {
    await finishJobRun(record, error instanceof LockHeldError ? { status: "LOCK_HELD", error: error.message } : { status: "FAILED", error: errorSummary(error) });
    throw error;
  }
}
