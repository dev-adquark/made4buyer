import { config } from "@/lib/config";
import { db } from "@/lib/db";
import { log } from "@/lib/log";
import type { PriceHit } from "./normalize";

/**
 * Daily spend limit of live price search, enforced in the database. Before every engine call the
 * call's worst-case cost (results asked for × cost per result) is added to today's counter in ONE
 * atomic statement that refuses when it would pass the limit: concurrent searches cannot overshoot.
 * After the call the difference to the real cost (results returned) is given back. At the limit
 * live search is off until the next business day; the last good answer saved per query is shown
 * instead, however old. If the counter cannot be read or written, live search is treated as off.
 */

export const BUSINESS_TIMEZONE = "Asia/Kolkata";

/** The business day ("2026-11-17") a moment falls in. */
export function businessDay(now = Date.now()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: BUSINESS_TIMEZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(now));
}

const round = (n: number) => Math.round(n * 1e6) / 1e6;
export const worstCaseCostUsd = () => round(config.priceSearch.maxResults() * config.priceSearch.costPerResultUsd());
export const actualCostUsd = (results: number) => round(Math.max(0, results) * config.priceSearch.costPerResultUsd());

/** true: the amount is reserved and the call may be made; false: not allowed (limit reached, or the counter is unavailable). */
export async function reserveSearchSpend(usd: number, now = Date.now()): Promise<boolean> {
  const cap = config.priceSearch.dailyCapUsd();
  if (!(usd >= 0) || usd > cap) return false;
  try {
    const rows = await db.$queryRaw<Array<{ spentUsd: number }>>`
      INSERT INTO "price_search_usage" ("day", "spentUsd", "calls", "updatedAt") VALUES (${businessDay(now)}, ${usd}, 1, now())
      ON CONFLICT ("day") DO UPDATE SET "spentUsd" = "price_search_usage"."spentUsd" + ${usd}, "calls" = "price_search_usage"."calls" + 1, "updatedAt" = now()
      WHERE "price_search_usage"."spentUsd" + ${usd} <= ${cap}
      RETURNING "spentUsd"`;
    return rows.length > 0;
  } catch (error) {
    log.warn("price search spend counter unavailable: live search treated as off", { error: String(error).slice(0, 160) });
    return false;
  }
}

/** Gives back the part of a reservation that was not spent. */
export async function settleSearchSpend(reservedUsd: number, actualUsd: number, now = Date.now()): Promise<void> {
  const back = round(reservedUsd - actualUsd);
  if (back <= 0) return;
  await db.$executeRaw`UPDATE "price_search_usage" SET "spentUsd" = GREATEST(0, "spentUsd" - ${back}), "updatedAt" = now() WHERE "day" = ${businessDay(now)}`.catch((error) => log.warn("price search spend settle failed", { error: String(error).slice(0, 160) }));
}

/** Today's spend, for Admin and tests. */
export async function searchSpendToday(now = Date.now()): Promise<{ day: string; spentUsd: number; calls: number; capUsd: number }> {
  const row = await db.priceSearchUsage.findUnique({ where: { day: businessDay(now) } }).catch(() => null);
  return { day: businessDay(now), spentUsd: row?.spentUsd ?? 0, calls: row?.calls ?? 0, capUsd: config.priceSearch.dailyCapUsd() };
}

const queryKey = (query: string) => query.toLowerCase();

export async function saveAnswer(query: string, hits: PriceHit[]): Promise<void> {
  if (!hits.length) return;
  await db.priceSearchAnswer
    .upsert({ where: { queryKey: queryKey(query) }, create: { queryKey: queryKey(query), query, hits: hits as never }, update: { query, hits: hits as never, savedAt: new Date() } })
    .catch((error) => log.warn("price search answer not saved", { error: String(error).slice(0, 160) }));
}

/** The last good answer saved for the query (any age), or []. */
export async function savedAnswer(query: string): Promise<PriceHit[]> {
  const row = await db.priceSearchAnswer.findUnique({ where: { queryKey: queryKey(query) } }).catch(() => null);
  return Array.isArray(row?.hits) ? (row!.hits as unknown as PriceHit[]) : [];
}

const words = (q: string) => q.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3).slice(0, 6);

/** Answers saved for OTHER queries that share a word with this one (newest first), merged: related products searched before. */
export async function relatedSavedAnswers(query: string, take = 6): Promise<PriceHit[]> {
  const ws = words(query);
  if (!ws.length) return [];
  const rows = await db.priceSearchAnswer.findMany({ where: { queryKey: { not: queryKey(query) }, OR: ws.map((w) => ({ queryKey: { contains: w } })) }, orderBy: { savedAt: "desc" }, take }).catch(() => []);
  return rows.flatMap((r) => (Array.isArray(r.hits) ? (r.hits as unknown as PriceHit[]) : []));
}
