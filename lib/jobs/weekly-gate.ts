import { acquireLock } from "./lock";

/**
 * Server-side weekly gate for scheduled runs (app/api/cron/[job]/route.ts). Whatever vercel.json says,
 * and whoever calls the cron endpoint (Vercel, a manual request with the secret, a duplicate
 * trigger), one cron entry (the job plus its ?pass=) executes at most once per week: the first
 * call atomically writes a marker that lives 6.9 days (just under a week, so the next weekly
 * Monday slot is never blocked by clock jitter); every call while the marker lives is refused
 * before any work or any API call. The marker is written BEFORE the run and never released, so a
 * failed run is not retried automatically either: it waits for its next scheduled week.
 * Admin → Jobs "Run now" does not use this route and is a human action, so it is not gated.
 */
export const WEEKLY_GATE_MS = Math.round(6.9 * 86_400_000);

export const weeklyGateKey = (job: string, pass: string | null) => `cron-gate:${job}:${pass ?? ""}`;

/** true: this entry may run now (and is now marked); false: it already ran within the week. */
export async function claimWeeklySlot(job: string, pass: string | null): Promise<boolean> {
  return (await acquireLock(weeklyGateKey(job, pass), WEEKLY_GATE_MS)) !== null;
}
