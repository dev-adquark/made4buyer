/**
 * Cron groups: one vercel.json entry (/api/cron/<group>) runs these jobs one after another in a
 * single invocation, each under its own lock and JobRun record. Only database-bound jobs that share
 * a cadence are grouped, and each group's measured production runtime stays far below the 300 s
 * function limit (reclassify-content, the longest, ~95 s). A failing or locked job never stops the
 * next one. Plain names only (no imports): lib/ops/cron-schedule.ts reads this on Admin pages.
 */
export const CRON_GROUPS: Record<string, readonly string[]> = {
  // Monday 07:15 UTC: title years, then content classification.
  "weekly-content": ["fix-title-years", "reclassify-content"],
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
