import { reportingCron } from "@/lib/universal-control/client";
import { NextResponse } from "next/server";
import { CRON_GROUPS } from "@/lib/jobs/cron-groups";
import { LockHeldError } from "@/lib/jobs/lock";
import { claimWeeklySlot, WEEKLY_GATE_MS } from "@/lib/jobs/weekly-gate";
import { isJobName, jobOutcome, runJob, type JobName } from "@/lib/jobs/registry";
import { log, redactString } from "@/lib/log";
import { audit, SYSTEM_ACTOR } from "@/lib/security/audit";
import { cronAuthorized } from "@/lib/security/request";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** A group does not start another job after this long, so no job is cut off by the 300 s limit. */
const GROUP_START_BUDGET_MS = 200_000;

const errorText = (error: unknown) => redactString(error instanceof Error ? error.message : String(error));

/** Vercel Cron entry point. Requires `Authorization: Bearer <CRON_SECRET>` (sent by Vercel automatically). */
async function runGET(req: Request, { params }: { params: Promise<{ job: string }> }) {
  if (!cronAuthorized(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { job } = await params;
  // Server-side: one cron entry runs at most once a week, however it is called (lib/jobs/weekly-gate.ts).
  const pass = new URL(req.url).searchParams.get("pass");
  if (Object.prototype.hasOwnProperty.call(CRON_GROUPS, job) || isJobName(job)) {
    let first: boolean;
    try {
      first = await claimWeeklySlot(job, pass);
    } catch (error) {
      // The gate could not be written: nothing runs (a run that cannot be recorded could be repeated).
      return NextResponse.json({ ok: false, error: `weekly gate unavailable: ${errorText(error)}` }, { status: 503, headers: { "Cache-Control": "no-store" } });
    }
    if (!first) {
      const reason = `not due: this cron entry already ran within the last ${Math.round(WEEKLY_GATE_MS / 86_400_000 * 10) / 10} days; scheduled runs are at most once a week`;
      return NextResponse.json({ ok: true, ran: false, results: { [job]: { status: "SKIPPED", reason } } }, { headers: { "Cache-Control": "no-store" } });
    }
  }
  const group = Object.prototype.hasOwnProperty.call(CRON_GROUPS, job) ? CRON_GROUPS[job] : null;
  if (group) return runGroup(job, group.filter(isJobName));
  if (!isJobName(job)) return NextResponse.json({ error: `Unknown job "${job}"` }, { status: 404 });
  const results: Record<string, unknown> = {};
  try {
    results[job] = await runJob(job, "cron");
    // Every scheduled run leaves a trace in Admin → Jobs, including runs that did nothing.
    await audit({ ...SYSTEM_ACTOR, actor: "cron" }, { action: `job.run.${job}`, entityType: "job", entityId: job, metadata: results[job] });
    // HTTP 200 either way (the request worked); `ran` says whether the job did its work.
    return NextResponse.json({ ok: true, ran: jobOutcome(results[job]).ran, results }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof LockHeldError) return NextResponse.json({ ok: false, error: error.message, results }, { status: 409 });
    log.error("cron job failed", { job, error });
    return NextResponse.json({ ok: false, error: errorText(error), results }, { status: 500 });
  }
}

/** Runs a cron group's jobs in order; a failing or locked job is reported and the next one still runs. */
async function runGroup(group: string, jobs: JobName[]) {
  const t0 = Date.now();
  const results: Record<string, unknown> = {};
  let ran = true;
  let failed = false;
  for (const j of jobs) {
    if (Date.now() - t0 > GROUP_START_BUDGET_MS) {
      results[j] = { status: "SKIPPED", reason: `cron group "${group}" ran out of time before this job; it runs at its next schedule or from Admin → Jobs` };
      log.warn("cron group job not started (time budget)", { group, job: j });
      ran = false;
      continue;
    }
    try {
      results[j] = await runJob(j, "cron");
      ran &&= jobOutcome(results[j]).ran;
      await audit({ ...SYSTEM_ACTOR, actor: "cron" }, { action: `job.run.${j}`, entityType: "job", entityId: j, metadata: results[j] });
    } catch (error) {
      ran = false;
      if (error instanceof LockHeldError) {
        results[j] = { status: "LOCK_HELD", error: error.message };
        continue;
      }
      failed = true;
      results[j] = { status: "FAILED", error: errorText(error) };
      log.error("cron job failed", { group, job: j, error });
    }
  }
  return NextResponse.json({ ok: !failed, ran, group, results }, { status: failed ? 500 : 200, headers: { "Cache-Control": "no-store" } });
}

export const GET = reportingCron(async (_req: Request, ctx: { params: Promise<{ job: string }> }) => (await ctx.params).job, runGET);
