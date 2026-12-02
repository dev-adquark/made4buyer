import { config } from "@/lib/config";
import { db } from "@/lib/db";
import { log } from "@/lib/log";

/**
 * The ONE daily spend ledger of every paid API (table price_search_usage, one row per business day).
 * Before a paid call its worst-case cost is added to today's row in a single atomic statement that
 * refuses when it would pass TOTAL_PAID_DAILY_CAP_USD (default and maximum $5): concurrent callers
 * (live search, cron jobs, Admin "Run now", scripts) cannot overshoot. Only a caller that reads the
 * real cost reliably gives the unused part back (settleDailySpend); everything else stays counted,
 * including failed calls. If the ledger cannot be read or written the call is refused (fail closed).
 * Free calls never touch it.
 *
 * Extra rows in the same table ("<day>#<name>") are not part of the total: live search's own lower
 * limit (PRICE_SEARCH_DAILY_CAP_USD), and what the Monday priority jobs have reserved.
 */

export const BUSINESS_TIMEZONE = "Asia/Kolkata";

/** The business day ("2026-11-17") a moment falls in. */
export function businessDay(now = Date.now()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: BUSINESS_TIMEZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(now));
}

const round = (n: number) => Math.round(n * 1e6) / 1e6;
const EPSILON = 1e-9;

/**
 * Monday headroom: the jobs the owner relies on run on Monday at 02:30 (daily-article) and 04:20 UTC
 * (daily-products), after visitors' live searches and, on a Monday 1st/15th, many commerce passes.
 * From the start of the Monday business day until 06:00 UTC every OTHER paid call is refused when it
 * would eat the part of the cap these jobs have not reserved yet. Afterwards it is free for all.
 */
export const PRIORITY_RELEASE_UTC = "06:00:00Z";
type Priority = { job: string; api: string; usd: () => number; configured: () => boolean };
const PRIORITY: Priority[] = [
  { job: "daily-article", api: "keyword-to-blog", usd: () => config.paid.keywordToBlogCallUsd(), configured: () => config.aiGuides.autoGenerate() && Boolean(config.aiGuides.url() && config.aiGuides.key()) },
  { job: "daily-products", api: "rightprice", usd: () => productFeedReservation().usd, configured: () => Boolean(config.productFeed.key()) },
];

/** How many results one product-feed run may ask for, and the worst-case cost reserved for it. */
export function productFeedReservation(): { limit: number; usd: number; perResultUsd: number } {
  const perResultUsd = config.productFeed.costPerResultUsd();
  const limit = Math.max(1, Math.min(config.productFeed.limit(), Math.floor(config.productFeed.maxRunUsd() / perResultUsd + EPSILON)));
  return { limit, usd: round(limit * perResultUsd), perResultUsd };
}

const holdingDay = (day: string, now: number) => new Date(`${day}T00:00:00Z`).getUTCDay() === 1 && now < Date.parse(`${day}T${PRIORITY_RELEASE_UTC}`);

const rowSpent = async (key: string) => (await db.priceSearchUsage.findUnique({ where: { day: key } }))?.spentUsd ?? 0;

/** The one atomic statement: adds `usd` to row `key` unless that (plus `held`) would pass `cap`. */
async function addWithin(key: string, usd: number, cap: number, held = 0): Promise<boolean> {
  const rows = await db.$queryRaw<Array<{ spentUsd: number }>>`
    INSERT INTO "price_search_usage" ("day", "spentUsd", "calls", "updatedAt")
    SELECT ${key}::text, ${usd}::double precision, 1, now() WHERE ${usd}::double precision + ${held}::double precision <= ${cap + EPSILON}::double precision
    ON CONFLICT ("day") DO UPDATE SET "spentUsd" = "price_search_usage"."spentUsd" + ${usd}::double precision, "calls" = "price_search_usage"."calls" + 1, "updatedAt" = now()
    WHERE "price_search_usage"."spentUsd" + ${usd}::double precision + ${held}::double precision <= ${cap + EPSILON}::double precision
    RETURNING "spentUsd"`;
  return rows.length > 0;
}

/** Moves a row by `delta` (never below 0). Used to give back, or to record a cost above the reservation. */
async function adjust(key: string, delta: number): Promise<void> {
  await db.$executeRaw`UPDATE "price_search_usage" SET "spentUsd" = GREATEST(0, "spentUsd" + ${delta}::double precision), "updatedAt" = now() WHERE "day" = ${key}::text`;
}

export type DailyReservation =
  | { ok: true; day: string; usd: number; subKey?: string }
  | { ok: false; code: "BUDGET_EXHAUSTED" | "BUDGET_UNVERIFIED"; reason: string };

export type ReserveRequest = {
  usd: number;
  api: string;
  /** The job making the call (a priority job is not held back by the Monday headroom). */
  job?: string;
  /** A lower limit of its own, inside the total (live search). */
  own?: { name: string; capUsd: number };
  now?: number;
};

export async function reserveDailySpend({ usd, api, job, own, now = Date.now() }: ReserveRequest): Promise<DailyReservation> {
  const cap = config.paid.totalDailyCapUsd();
  const day = businessDay(now);
  const refused = (reason: string, code: "BUDGET_EXHAUSTED" | "BUDGET_UNVERIFIED" = "BUDGET_EXHAUSTED"): DailyReservation => {
    log.warn("paid call refused by the daily limit", { stage: "API_GUARD", api, code, reason });
    return { ok: false, code, reason };
  };
  if (!Number.isFinite(usd) || usd < 0) return refused(`invalid cost estimate for ${api}`, "BUDGET_UNVERIFIED");
  try {
    const priority = PRIORITY.find((p) => p.job === job && p.api === api);
    let held = 0;
    if (!priority && holdingDay(day, now)) {
      for (const p of PRIORITY) if (p.configured()) held += Math.max(0, p.usd() - (await rowSpent(`${day}#${p.job}`)));
    }
    const subKey = own && own.capUsd < cap ? `${day}#${own.name}` : undefined;
    if (subKey && !(await addWithin(subKey, usd, own!.capUsd))) return refused(`today's $${own!.capUsd.toFixed(2)} ${own!.name} limit would be passed (~$${usd.toFixed(2)} for ${api})`);
    if (!(await addWithin(day, usd, cap, round(held)))) {
      if (subKey) await adjust(subKey, -usd);
      return refused(`today's $${cap.toFixed(2)} limit across all paid APIs would be passed (~$${usd.toFixed(2)} for ${api}${held > 0 ? `; $${held.toFixed(2)} is kept for Monday's article and product feed until 06:00 UTC` : ""}); next business day (${BUSINESS_TIMEZONE})`);
    }
    // Best effort: if this mark is lost the headroom stays held, which can only refuse more.
    if (priority) await addWithin(`${day}#${priority.job}`, usd, Number.MAX_SAFE_INTEGER).catch((error) => log.warn("priority reservation not marked", { error: String(error).slice(0, 160) }));
    return { ok: true, day, usd, subKey };
  } catch (error) {
    return refused(`the daily spend ledger cannot be read or written: paid calls are refused (${String(error).slice(0, 160)})`, "BUDGET_UNVERIFIED");
  }
}

/**
 * Replaces a reservation by the cost actually read from the provider: gives back what was not spent,
 * or records what was spent above it. Only call this with a reliable figure. Never throws (a failed
 * give-back leaves the larger amount counted).
 */
export async function settleDailySpend(r: Extract<DailyReservation, { ok: true }>, actualUsd: number): Promise<void> {
  if (!Number.isFinite(actualUsd) || actualUsd < 0) return;
  const delta = round(actualUsd - r.usd);
  if (!delta) return;
  try {
    await adjust(r.day, delta);
    if (r.subKey) await adjust(r.subKey, delta);
  } catch (error) {
    log.warn("daily spend settle failed", { stage: "API_GUARD", error: String(error).slice(0, 160) });
  }
}

/** Today's total across all paid APIs, for Admin and tests. `readable: false` means paid calls are being refused. */
export async function paidSpendToday(now = Date.now()): Promise<{ day: string; spentUsd: number; calls: number; capUsd: number; readable: boolean }> {
  const base = { day: businessDay(now), spentUsd: 0, calls: 0, capUsd: config.paid.totalDailyCapUsd() };
  try {
    const row = await db.priceSearchUsage.findUnique({ where: { day: base.day } });
    return { ...base, spentUsd: row?.spentUsd ?? 0, calls: row?.calls ?? 0, readable: true };
  } catch {
    return { ...base, readable: false };
  }
}
