import { reportSpend } from "@/lib/universal-control/client";
import { config } from "@/lib/config";
import { outboundBlocked, paidCallsBlocked } from "@/lib/net/outbound-block";
import { AsyncLocalStorage } from "node:async_hooks";
import crypto from "node:crypto";
import { db } from "@/lib/db";
import { acquireLock, releaseLock } from "@/lib/jobs/lock";
import { log } from "@/lib/log";
import { productFeedReservation, reserveDailySpend, settleDailySpend } from "./daily-ledger";
import { checkSchema } from "./schema-check";

/**
 * Guard for every call to a PAID / QUOTA API (Apify, Pexels, the image enrichment service,
 * Keyword-to-Blog, the Content API). Rule: one call per unit of work per trigger — no duplicate, no
 * retry, no parallel call — and every call is validated before it is made and after it returns.
 *
 * guardedApiCall() runs, in order, and skips the call (logging the exact reason) at the first failure:
 *   1. configuration and authentication checks (caller-supplied: key/URL present, switch on, …)
 *   2. request parameters (caller-supplied validator)
 *   3. database reachable and its schema matching this build (cached 10 min per process)
 *   4. budget / quota checks (caller-supplied)
 *   5. idempotency: an atomic database marker for (api, unit) — a second trigger for the same unit
 *      finds it and does not call. Writing the marker is also the write-readiness check: when the
 *      database cannot be written, nothing is called (a result could not be saved).
 * then makes exactly ONE call (no retry), and validates the response before the caller saves it.
 *
 * Inside one job invocation (withApiInvocation, wrapped around every scheduled job by runJob),
 * onceInInvocation() returns the first result for a key to every later caller (status polls,
 * dataset downloads, search queries), so downstream steps reuse a result instead of calling again.
 * serial() makes calls to one API one at a time (no parallel calls) within the process.
 */

export type PaidApi = "apify" | "pexels" | "image-service" | "keyword-to-blog" | "content-api" | "rewrite" | "rightprice";

/**
 * One job run may spend at most RUN_BUDGET_USD across ALL paid APIs together, and all callers
 * together at most the daily limit (./daily-ledger.ts). Every paid call reserves its worst-case cost
 * against both before it is made; a call that would pass either is skipped (RUN_BUDGET_REACHED /
 * BUDGET_EXHAUSTED / BUDGET_UNVERIFIED). There is no retry and no second call for the same unit (see
 * the idempotency marker below). An Apify start reserves exactly the `maxTotalChargeUsd` it sends
 * (apifyRunQuery) and is never settled downwards: the run finishes later, outside this call.
 */
export const RUN_BUDGET_USD = 2;
/** Worst-case cost of one call per API (USD) when the caller states none. Reads and free APIs are 0. */
function defaultCallCostUsd(api: PaidApi): number {
  switch (api) {
    case "keyword-to-blog":
      return config.paid.keywordToBlogCallUsd();
    case "rewrite":
      return config.paid.rewriteCallUsd();
    case "content-api":
      return config.paid.contentApiCallUsd();
    case "image-service":
      return config.paid.imageServiceCallUsd();
    case "rightprice":
      return productFeedReservation().usd;
    default:
      return 0; // pexels: free tier. apify: status and dataset reads (a run start states its maximum).
  }
}
export type GuardFailure = { code: string; reason: string };
export type PreflightCheck = () => GuardFailure | null | Promise<GuardFailure | null>;

export type GuardResult<T> =
  | { status: "OK"; value: T }
  | { status: "SKIPPED"; code: string; reason: string }
  | { status: "INVALID_RESPONSE"; code: string; reason: string; value: T };

export type GuardedCall<T> = {
  api: PaidApi;
  /** The unit of work, e.g. "start:brand:<id>" — one call per unit. */
  unit: string;
  /**
   * Idempotency basis: what makes this call the NEXT legitimate one for the unit (e.g. the id of the
   * unit's previous run, or the time of its last fetch). Two triggers that see the same basis are
   * duplicates: only the first calls. Omit to skip the database marker (cheap reads).
   */
  idempotencyBasis?: string;
  /** How long the marker is kept (it only needs to outlive concurrent duplicates). Default 7 days. */
  markerTtlMs?: number;
  trigger: string;
  config?: PreflightCheck[];
  params?: PreflightCheck;
  budget?: PreflightCheck[];
  /** Worst-case cost of this call in USD, reserved against the run budget and the daily limit before the call (default: defaultCallCostUsd). */
  estimatedUsd?: number;
  /** Skip the database/schema check (callers already inside a DB transaction of their own). */
  skipDbCheck?: boolean;
  call: () => Promise<T>;
  validate?: (value: T) => GuardFailure | null;
};

const SCHEMA_TTL_MS = 10 * 60_000;
let schemaCache: { at: number; failure: GuardFailure | null } | null = null;

/** Test hook: forget the cached schema verdict. */
export function resetApiGuardCache(): void {
  schemaCache = null;
}

async function databaseReady(): Promise<GuardFailure | null> {
  if (schemaCache && Date.now() - schemaCache.at < SCHEMA_TTL_MS) return schemaCache.failure;
  let failure: GuardFailure | null = null;
  try {
    const report = await checkSchema(db);
    if (!report.ok) failure = { code: "SCHEMA_MISMATCH", reason: `database schema does not match this build (missing: ${[...report.missingTables, ...report.missingColumns, ...report.missingEnumValues].slice(0, 5).join(", ")})` };
  } catch (error) {
    failure = { code: "DATABASE_UNAVAILABLE", reason: `database not reachable: ${String(error).slice(0, 160)}` };
  }
  schemaCache = { at: Date.now(), failure };
  return failure;
}

function skipped<T>(api: PaidApi, unit: string, trigger: string, f: GuardFailure): GuardResult<T> {
  log.warn("api call skipped", { stage: "API_GUARD", api, unit, trigger, code: f.code, reason: f.reason });
  return { status: "SKIPPED", code: f.code, reason: f.reason };
}

/** The idempotency marker key for (api, unit, basis): stable, bounded length. */
export function apiMarkerKey(api: PaidApi, unit: string, basis: string): string {
  return `api:${api}:${crypto.createHash("sha256").update(`${unit}\u0000${basis}`).digest("hex").slice(0, 40)}`;
}


/** The run's spend so far and what is left. */
export function runBudget(): { limitUsd: number; spentUsd: number; remainingUsd: number } {
  const spent = invocation.getStore()?.spentUsd ?? 0;
  return { limitUsd: RUN_BUDGET_USD, spentUsd: spent, remainingUsd: Math.max(0, RUN_BUDGET_USD - spent) };
}

/**
 * Query of an Apify run start: `maxTotalChargeUsd` is the run's maximum (the amount reserved for it),
 * and the timeout is shortened so that compute alone cannot cost more than 80% of that maximum.
 */
export function apifyRunQuery(maxChargeUsd: number, timeoutSecs: number): URLSearchParams {
  const memory = config.apify.memoryMb();
  const affordableSecs = Math.floor(((maxChargeUsd * 0.8) / ((memory / 1024) * config.apify.usdPerComputeUnit())) * 3600);
  return new URLSearchParams({ timeout: String(Math.max(1, Math.min(timeoutSecs, affordableSecs))), memory: String(memory), maxTotalChargeUsd: String(maxChargeUsd) });
}

function overBudget(api: PaidApi, usd: number): GuardFailure | null {
  const b = runBudget();
  return usd > 0 && b.spentUsd + usd > RUN_BUDGET_USD + 1e-9 ? { code: "RUN_BUDGET_REACHED", reason: `this run's $${RUN_BUDGET_USD.toFixed(2)} limit across all APIs would be passed ($${b.spentUsd.toFixed(2)} spent + ~$${usd.toFixed(2)} for ${api}); stopped` } : null;
}
function spend(usd: number): void {
  const inv = invocation.getStore();
  if (inv) inv.spentUsd += usd;
}

/** Today's limit (or an unreadable ledger) refused a call of this job run: remembered for the job's recorded status. */
async function reserveToday(api: PaidApi, usd: number) {
  const inv = invocation.getStore();
  const r = await reserveDailySpend({ usd, api, job: inv?.job });
  if (inv) {
    if (r.ok) inv.paidCalls++;
    else inv.dailyBlock = { code: r.code, reason: r.reason };
  }
  return r;
}

export type PaidReservation = { ok: true; settle: (actualUsd: number) => Promise<void> } | ({ ok: false } & GuardFailure);

/**
 * For a paid call that does not go through guardedApiCall (a plain fetch to the price API, a go-live
 * probe): reserves `usd` against the run budget and today's limit. On a refusal nothing is reserved
 * and the call must not be made. `settle` takes a cost read reliably from the provider's answer.
 */
export async function reservePaidCall(api: PaidApi, usd = defaultCallCostUsd(api)): Promise<PaidReservation> {
  if (outboundBlocked()) return { ok: false, code: "OUTBOUND_BLOCKED", reason: "outside calls are blocked while a data API request is answered" };
  if (paidCallsBlocked()) return { ok: false, code: "FREE_ONLY", reason: "this job may not call a paid API" };
  const over = overBudget(api, usd);
  if (over) return { ok: false, ...over };
  spend(usd); // before any await: parallel calls of one run cannot both pass
  const r = await reserveToday(api, usd);
  if (!r.ok) {
    spend(-usd);
    return { ok: false, code: r.code, reason: r.reason };
  }
  if (api !== "apify") void reportSpend(api, usd);
  return { ok: true, settle: (actualUsd) => settleDailySpend(r, actualUsd) };
}

/** Preflight → one call → response validation. Errors thrown by `call` propagate (no retry). */
export async function guardedApiCall<T>(o: GuardedCall<T>): Promise<GuardResult<T>> {
  // A data API request may only read the database: no paid or outside call is ever made inside it.
  if (outboundBlocked()) return skipped(o.api, o.unit, o.trigger, { code: "OUTBOUND_BLOCKED", reason: "outside calls are blocked while a data API request is answered" });
  if (paidCallsBlocked()) return skipped(o.api, o.unit, o.trigger, { code: "FREE_ONLY", reason: "this job may not call a paid API" });
  for (const check of o.config ?? []) {
    const f = await check();
    if (f) return skipped(o.api, o.unit, o.trigger, f);
  }
  if (o.params) {
    const f = await o.params();
    if (f) return skipped(o.api, o.unit, o.trigger, { code: f.code || "INVALID_PARAMS", reason: f.reason });
  }
  if (!o.skipDbCheck) {
    const f = await databaseReady();
    if (f) return skipped(o.api, o.unit, o.trigger, f);
  }
  for (const check of o.budget ?? []) {
    const f = await check();
    if (f) return skipped(o.api, o.unit, o.trigger, f);
  }
  const cost = o.estimatedUsd ?? defaultCallCostUsd(o.api);
  // A run start without a stated maximum would be uncounted spending.
  if (o.api === "apify" && o.unit.startsWith("start:") && !(cost > 0)) return skipped(o.api, o.unit, o.trigger, { code: "INVALID_PARAMS", reason: "an Apify run start must state its maximum cost" });
  const over = overBudget(o.api, cost);
  if (over) return skipped(o.api, o.unit, o.trigger, over);
  spend(cost); // before any await: parallel calls of one run cannot both pass
  let marker: { key: string; owner: string } | null = null;
  if (o.idempotencyBasis !== undefined) {
    const key = apiMarkerKey(o.api, o.unit, o.idempotencyBasis);
    let owner: string | null;
    try {
      owner = await acquireLock(key, o.markerTtlMs ?? 7 * 86_400_000);
    } catch (error) {
      spend(-cost);
      return skipped(o.api, o.unit, o.trigger, { code: "DATABASE_NOT_WRITABLE", reason: `cannot record the call before making it: ${String(error).slice(0, 160)}` });
    }
    if (!owner) {
      spend(-cost);
      return skipped(o.api, o.unit, o.trigger, { code: "DUPLICATE_CALL", reason: `${o.unit} was already called for this trigger (basis ${o.idempotencyBasis})` });
    }
    marker = { key, owner };
  }
  if (cost > 0) {
    const today = await reserveToday(o.api, cost);
    if (!today.ok) {
      spend(-cost);
      // Nothing was called: the unit may be called again once the limit allows.
      if (marker) await releaseLock(marker.key, marker.owner).catch(() => undefined);
      return skipped(o.api, o.unit, o.trigger, { code: today.code, reason: today.reason });
    }
  }
  if (o.api !== "apify") await reportSpend(o.api, cost); // Apify reports its real charge when the run finishes
  log.info("api call", { stage: "API_GUARD", api: o.api, unit: o.unit, trigger: o.trigger, estimatedUsd: cost });
  const value = await o.call();
  const bad = o.validate?.(value) ?? null;
  if (bad) {
    log.warn("api response rejected", { stage: "API_GUARD", api: o.api, unit: o.unit, trigger: o.trigger, code: bad.code, reason: bad.reason });
    return { status: "INVALID_RESPONSE", code: bad.code, reason: bad.reason, value };
  }
  return { status: "OK", value };
}

// ── One result per key within a job invocation ───────────────────────────

type Invocation = { id: string; results: Map<string, Promise<unknown>>; spentUsd: number; job?: string; paidCalls: number; dailyBlock?: GuardFailure };
const invocation = new AsyncLocalStorage<Invocation>();

/** Runs `fn` as one job invocation: onceInInvocation() results are shared inside it. `job` names it for the daily ledger. */
export function withApiInvocation<T>(fn: () => Promise<T>, job?: string): Promise<T> {
  return invocation.run({ id: crypto.randomUUID(), results: new Map(), spentUsd: 0, paidCalls: 0, job }, fn);
}

/**
 * A job result as it is recorded: when the daily limit refused a call, the status says so
 * (BUDGET_EXHAUSTED, or BUDGET_UNVERIFIED for an unreadable ledger). A run that still made a paid
 * call keeps its status and carries the block in its reason. Call inside the invocation.
 */
export function withBudgetStatus(result: unknown): unknown {
  const inv = invocation.getStore();
  const block = inv?.dailyBlock;
  if (!block) return result;
  const r = (result && typeof result === "object" ? result : {}) as { reason?: unknown };
  if (!inv.paidCalls) return { ...r, status: block.code, reason: block.reason };
  return { ...r, reason: `${block.code} (some paid calls were not made): ${block.reason}` };
}

/**
 * The first call for `key` in this invocation is made; every later call for the same key gets the
 * same result (or the same error). Outside an invocation (tests, scripts) it simply calls.
 */
export function onceInInvocation<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const inv = invocation.getStore();
  if (!inv) return fn();
  const hit = inv.results.get(key) as Promise<T> | undefined;
  if (hit) {
    log.debug("api result reused", { stage: "API_GUARD", key });
    return hit;
  }
  const p = fn();
  inv.results.set(key, p);
  return p;
}

// ── No parallel calls to one API ─────────────────────────────────────────

const tails = new Map<PaidApi, Promise<unknown>>();

/** Queues `fn` behind every earlier call to the same API in this process (one in flight at a time). */
export function serial<T>(api: PaidApi, fn: () => Promise<T>): Promise<T> {
  const prev = tails.get(api) ?? Promise.resolve();
  const run = prev.then(fn, fn);
  tails.set(
    api,
    run.catch(() => undefined),
  );
  return run;
}
