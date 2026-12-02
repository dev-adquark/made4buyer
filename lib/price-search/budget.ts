import { config } from "@/lib/config";
import { db } from "@/lib/db";
import { log } from "@/lib/log";
import { outboundBlocked, paidCallsBlocked } from "@/lib/net/outbound-block";
import { paidSpendToday, reserveDailySpend, settleDailySpend, type DailyReservation } from "@/lib/ops/daily-ledger";
import type { PriceHit } from "./normalize";

/**
 * Live price search's share of the daily spend ledger (lib/ops/daily-ledger.ts): every engine call
 * first reserves its worst case (results asked for × cost per result) from the ONE daily limit of
 * all paid APIs, and from live search's own limit when that is lower (PRICE_SEARCH_DAILY_CAP_USD).
 * After the call the difference to the real cost (results returned) is given back. At the limit
 * live search is off until the next business day; the last good answer saved per query is shown
 * instead, however old. If the ledger cannot be read or written, live search is treated as off.
 */

export { BUSINESS_TIMEZONE, businessDay } from "@/lib/ops/daily-ledger";

const round = (n: number) => Math.round(n * 1e6) / 1e6;
export const worstCaseCostUsd = () => round(config.priceSearch.maxResults() * config.priceSearch.costPerResultUsd());
export const actualCostUsd = (results: number) => round(Math.max(0, results) * config.priceSearch.costPerResultUsd());

export type SearchReservation = Extract<DailyReservation, { ok: true }>;

/** The reservation (the call may be made), or null: not allowed (a limit is reached, or the ledger is unavailable). */
export async function reserveSearchSpend(usd: number, now = Date.now()): Promise<SearchReservation | null> {
  if (outboundBlocked() || paidCallsBlocked()) return null;
  const r = await reserveDailySpend({ usd, api: "price-search", own: { name: "live-search", capUsd: config.priceSearch.dailyCapUsd() }, now });
  return r.ok ? r : null;
}

/** Gives back the part of a reservation that was not spent (or records what was spent above it). */
export const settleSearchSpend = (reservation: SearchReservation, actualUsd: number): Promise<void> => settleDailySpend(reservation, actualUsd);

/** Today's spend of ALL paid APIs (the shared ledger), for tests and Admin; capUsd is the total daily limit. */
export async function searchSpendToday(now = Date.now()): Promise<{ day: string; spentUsd: number; calls: number; capUsd: number }> {
  return paidSpendToday(now);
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
