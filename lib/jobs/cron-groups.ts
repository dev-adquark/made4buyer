/**
 * Cron groups: one vercel.json entry (/api/cron/<group>) runs these jobs one after another in a
 * single invocation, each under its own lock and JobRun record. Only database-bound jobs (or free,
 * time-limited direct fetches) that share a cadence are grouped, and each group's runtime stays below the 300 s
 * function limit. reclassify-content (the longest, ~95 s measured) is not grouped: it has its own weekly
 * entry, and its scheduled run is on unless the owner switches it off. A failing or locked job never stops the
 * next one. Plain names only (no imports): lib/ops/cron-schedule.ts reads this on Admin pages.
 */
export const CRON_GROUPS: Record<string, readonly string[]> = {
  // Monday 07:15 UTC: the reviewed-product price check first, so it is never skipped for lack of time
  // (free direct fetches of confirmed official pages, stops itself after 60 s), then the comparison
  // articles' official images (free requests, 60 s), then title years (database only).
  "weekly-content": ["reviewed-price-check", "comparison-image-check", "fix-title-years"],
  // Monday 07:50 UTC: product facts, failure retries, then the publish cycle (last, so it sees both).
  "weekly-publish": ["enrich-products", "retry-failed", "publish-cycle"],
  // 1st and 15th, 03:00 UTC: housekeeping, stale-content flags and brand logos.
  maintenance: ["cleanup-cache", "detect-stale", "brand-logos"],
  // 1st and 15th, 12:40 UTC: official-source status, then the stored deal status.
  "commerce-verify": ["commerce-official-verify", "commerce-classify-deals"],
};

/** The jobs a /api/cron/<name> entry runs: the group's jobs, or the name itself. */
export function cronJobsFor(name: string): readonly string[] {
  return Object.prototype.hasOwnProperty.call(CRON_GROUPS, name) ? CRON_GROUPS[name] : [name];
}
