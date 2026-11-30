/**
 * Connector to the Universal Control panel. SERVER ONLY (it holds the website's API key). See UNIVERSAL_CONTROL.md.
 * Rules: does nothing unless UNIVERSAL_CONTROL_URL, UNIVERSAL_SITE_ID and UNIVERSAL_API_KEY are all set; every call has a short
 * timeout; nothing here ever throws into the website. Self-contained on purpose (no "@/..." imports).
 */
const TIMEOUT_MS = 3000;

export type Config = { url: string; siteId: string; apiKey: string; environment: string; appVersion?: string };
export type JobHandler = () => Promise<{ ok: boolean; message: string }>;
type Env = Record<string, string | undefined>;

export function readConfig(env: Env = process.env): Config | null {
  const url = env.UNIVERSAL_CONTROL_URL?.trim().replace(/\/+$/, "");
  const siteId = env.UNIVERSAL_SITE_ID?.trim();
  const apiKey = env.UNIVERSAL_API_KEY?.trim();
  if (!url || !siteId || !apiKey) return null;
  // The key must never travel unencrypted. Plain http is accepted for a panel on this machine only.
  if (!/^https:\/\//.test(url) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(url)) return null;
  const sha = env.VERCEL_GIT_COMMIT_SHA || env.VERCEL_DEPLOYMENT_ID;
  return { url, siteId, apiKey, environment: env.UNIVERSAL_ENVIRONMENT?.trim() || "production", ...(sha ? { appVersion: sha.slice(0, 64) } : {}) };
}

export type CallResult = { ok: boolean; status: number; body: unknown };

export async function call(cfg: Config, path: string, body: unknown = {}, fetchImpl: typeof fetch = fetch): Promise<CallResult> {
  try {
    const res = await fetchImpl(`${cfg.url}/api/v1${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${cfg.apiKey}`, "x-site-id": cfg.siteId, "x-site-environment": cfg.environment },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      redirect: "error",
      cache: "no-store",
    });
    return { ok: res.ok, status: res.status, body: await res.json().catch(() => null) };
  } catch {
    return { ok: false, status: 0, body: null };
  }
}

/** Scheduled jobs whose failure means the website's data was not synchronised (name -> what was not synchronised). */
const SYNC_JOBS: Record<string, string> = {};

/** Tell the panel that one of the website's scheduled jobs ran. */
export async function reportCronRun(name: string, ok: boolean, cfg: Config | null = readConfig(), fetchImpl: typeof fetch = fetch): Promise<void> {
  if (!cfg) return;
  await call(cfg, "/telemetry/cron", { environment: cfg.environment, runs: [{ name, ranAt: new Date().toISOString(), status: ok ? "ok" : "failed" }] }, fetchImpl);
  const subject = SYNC_JOBS[name];
  if (subject) await call(cfg, "/telemetry/data-issues", { environment: cfg.environment, issues: [{ kind: "sync_failed", subject, resolved: ok, ...(ok ? {} : { detail: `The scheduled job ${name} failed.` }) }] }, fetchImpl);
}

/**
 * Report the cost of a paid API call. With only an amount it is the website's own ESTIMATE, labelled "<name> estimate" in the panel.
 * `billed` is for an amount the provider itself returned. `externalId` makes a repeated report count once.
 */
export async function reportSpend(provider: string, usd: number, opts: { billed?: boolean; externalId?: string; occurredAt?: string } = {}, cfg: Config | null = readConfig(), fetchImpl: typeof fetch = fetch): Promise<void> {
  const costUsd = Math.round(usd * 1e6) / 1e6;
  if (!cfg || !Number.isFinite(costUsd) || !(costUsd > 0)) return;
  const base = provider.replace(/[^A-Za-z0-9_. -]/g, "").replace(/^[^A-Za-z]+/, "").slice(0, 40) || "api";
  const externalId = (opts.externalId ?? crypto.randomUUID()).replace(/[^A-Za-z0-9_.:-]/g, "-").slice(0, 100);
  await call(cfg, "/telemetry/spend", { environment: cfg.environment, spend: [{ provider: opts.billed ? base : `${base} estimate`, costUsd, externalId, ...(opts.occurredAt ? { occurredAt: opts.occurredAt } : {}) }] }, fetchImpl);
}

/** A finished Apify run carries the amount Apify charged (`usageTotalUsd`): report it once per run. Anything else is ignored. */
export async function reportApifyRun(run: unknown, cfg: Config | null = readConfig(), fetchImpl: typeof fetch = fetch): Promise<void> {
  const r = run as { id?: unknown; status?: unknown; usageTotalUsd?: unknown; finishedAt?: unknown } | null | undefined;
  if (!r || typeof r.id !== "string" || typeof r.usageTotalUsd !== "number") return;
  if (!["SUCCEEDED", "FAILED", "TIMED-OUT", "ABORTED"].includes(String(r.status))) return;
  const at = typeof r.finishedAt === "string" ? Date.parse(r.finishedAt) : NaN;
  if (Number.isFinite(at) && Date.now() - at > 6 * 86_400_000) return; // the panel accepts one week back
  await reportSpend("apify", r.usageTotalUsd, { billed: true, externalId: `apify-${r.id}`, ...(Number.isFinite(at) && at <= Date.now() ? { occurredAt: new Date(at).toISOString() } : {}) }, cfg, fetchImpl);
}

/** Removes things that could identify a person or unlock something before an error leaves the website. */
export function scrub(text: string): string {
  return text
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'/]*@[^\s"']+/gi, "[connection]")
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[email]")
    .replace(/\?[^\s"')]+/g, "?[query]")
    .replace(/\b\d{1,3}(\.\d{1,3}){3}\b/g, "[ip]")
    .replace(/\b(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{20,}\b/g, "[redacted]");
}

let windowStart = 0;
let sentInWindow = 0;

/** At most 10 reports a minute per server instance, so a broken page cannot flood the panel. */
export async function reportError(error: unknown, where: string, cfg: Config | null = readConfig(), fetchImpl: typeof fetch = fetch): Promise<void> {
  if (!cfg) return;
  const now = Date.now();
  if (now - windowStart > 60_000) { windowStart = now; sentInWindow = 0; }
  if (++sentInWindow > 10) return;
  const e = error instanceof Error ? error : new Error("Non-error value thrown");
  const type = (e.name || "Error").slice(0, 120);
  // Database errors quote the failing values: send only their kind and code.
  const code = (e as { code?: unknown }).code;
  const message = type.startsWith("PrismaClient") ? `Database error${typeof code === "string" ? ` ${code}` : ""}` : scrub(e.message).slice(0, 500);
  const frames = (e.stack ?? "").split("\n").filter((l) => /^\s+at /.test(l)).slice(0, 15).join("\n");
  await call(cfg, "/telemetry/errors", { environment: cfg.environment, errors: [{ type, message: `${scrub(where).slice(0, 200)}: ${message}`, ...(frames ? { stack: scrub(frames) } : {}), severity: "error", ...(cfg.appVersion ? { appVersion: cfg.appVersion } : {}) }] }, fetchImpl);
}

export type CycleDeps = { jobs: Record<string, JobHandler>; checkDatabase?: () => Promise<boolean>; fetchImpl?: typeof fetch };
export type CycleResult = { heartbeat: number; database: "working" | "connection_failed" | "not_checked"; ran: Array<{ name: string; ok: boolean; reported: boolean }> };

/** One round: heartbeat (with the actions this website supports), database status, then run whatever the panel queued. */
export async function runCycle(cfg: Config, deps: CycleDeps): Promise<CycleResult> {
  const f = deps.fetchImpl ?? fetch;
  let database: CycleResult["database"] = "not_checked";
  if (deps.checkDatabase) {
    const up = await Promise.race([
      deps.checkDatabase().catch(() => false),
      new Promise<boolean>((resolve) => { const t = setTimeout(() => resolve(false), 5000); (t as { unref?: () => void }).unref?.(); }),
    ]);
    database = up ? "working" : "connection_failed";
  }
  const hb = await call(cfg, "/telemetry/heartbeat", { environment: cfg.environment, health: database === "connection_failed" ? "degraded" : "ok", jobs: Object.keys(deps.jobs), ...(cfg.appVersion ? { appVersion: cfg.appVersion } : {}) }, f);
  const result: CycleResult = { heartbeat: hb.status, database, ran: [] };
  if (!hb.ok) return result;
  if (database !== "not_checked") await call(cfg, "/telemetry/service-status", { environment: cfg.environment, services: [{ kind: "other", name: "Database", status: database }] }, f);
  const next = await call(cfg, "/jobs/next", {}, f);
  const jobs = (next.body as { jobs?: Array<{ id: string; name: string }> } | null)?.jobs ?? [];
  for (const job of jobs) {
    const id = encodeURIComponent(job.id);
    if (!(await call(cfg, `/jobs/${id}/ack`, {}, f)).ok) continue; // not ours to run; the panel will offer it again
    const handler = Object.prototype.hasOwnProperty.call(deps.jobs, job.name) ? deps.jobs[job.name] : undefined;
    let outcome: { ok: boolean; message: string };
    // Only the named actions above can run. Job payloads are never read or executed.
    if (!handler) outcome = { ok: false, message: "This website does not support that action." };
    else outcome = await handler().catch(() => ({ ok: false, message: "The action failed. See the website's server logs." }));
    const body = outcome.ok ? { status: "completed", result: { message: outcome.message.slice(0, 500) } } : { status: "failed", error: outcome.message.slice(0, 500), ...(handler ? {} : { retryable: false }) };
    const rep = await call(cfg, `/jobs/${id}/result`, body, f);
    result.ran.push({ name: job.name, ok: outcome.ok, reported: rep.ok });
  }
  return result;
}

/** Wraps one of the website's own cron handlers so the panel learns whether each run succeeded. Refused (unauthorised) calls are not runs. */
export function reportingCron<A extends unknown[], R extends Response>(name: string | ((...args: A) => Promise<string> | string), handler: (...args: A) => Promise<R>): (...args: A) => Promise<R> {
  return async (...args: A) => {
    const label = async () => (typeof name === "string" ? name : await Promise.resolve(name(...args)));
    let res: R;
    try { res = await handler(...args); }
    catch (error) { await reportCronRun(await label(), false); throw error; }
    if (![401, 403, 404, 405].includes(res.status)) await reportCronRun(await label(), res.status < 400);
    return res;
  };
}
