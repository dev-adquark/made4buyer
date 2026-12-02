import { unstable_cache } from "next/cache";
import { after } from "next/server";
import { publishLiveHits } from "@/lib/feed/live-publish";
import { config } from "@/lib/config";
import { log } from "@/lib/log";
import { safeFetch } from "@/lib/net/safe-fetch";
import { priceMaxAgeMs } from "@/lib/public/offers";
import { actualCostUsd, relatedSavedAnswers, reserveSearchSpend, saveAnswer, savedAnswer, settleSearchSpend, worstCaseCostUsd, type SearchReservation } from "./budget";
import { normalizePriceResults, resultList, type PriceHit } from "./normalize";

/**
 * Price search: asks the owner's own price engine (PRICE_SEARCH_API_URL) for the prices matching a
 * visitor's query and returns only results that pass normalizePriceResults (a name, a positive price
 * in a real currency, a public https link; a stated check time inside the price window).
 *
 * Failure never breaks a page: not configured, a bad query, a timeout, an error status or an
 * unreadable body all return { status, hits: [] } and the site shows nothing for that group. A failed
 * call is not cached, so the next visitor asks again; a good answer is cached per query for
 * PRICE_SEARCH_CACHE_SECONDS (one engine call per distinct query).
 *
 * Spend limit (./budget.ts): every engine call first reserves its worst-case cost from the day's
 * limit of all paid APIs (TOTAL_PAID_DAILY_CAP_USD, $5; PRICE_SEARCH_DAILY_CAP_USD may only lower it for search); at the limit the call is not made and the last good answer
 * saved for the query is returned with status LIMIT_REACHED. Cache hits cost nothing.
 */

export const PRICE_SEARCH_TAG = "price-search";
export const MIN_QUERY_LENGTH = 2;
export const MAX_QUERY_LENGTH = 100;

export type PriceSearchResult =
  | { status: "OK"; query: string; hits: PriceHit[] }
  /** Today's live-search limit is reached: `hits` is the answer saved earlier for this query (possibly none). */
  | { status: "LIMIT_REACHED"; query: string; hits: PriceHit[]; reason: string }
  | { status: "NOT_CONFIGURED" | "BAD_QUERY" | "ERROR" | "NOT_LIVE"; query: string; hits: []; reason: string };

/** The query as it is sent and cached: trimmed, whitespace collapsed, at most 100 characters. */
export function cleanQuery(q: string): string {
  return q.replace(/\s+/g, " ").trim().slice(0, MAX_QUERY_LENGTH);
}

export function priceSearchConfigured(): boolean {
  return Boolean(config.priceSearch.url());
}

/** The request for one query: URL, method, headers and (POST) body. Exported for tests. */
export function buildRequest(query: string): { url: string; method: "GET" | "POST"; headers: Record<string, string>; body?: string } {
  const c = config.priceSearch;
  const base = c.url()!;
  const limit = String(c.maxResults());
  const headers: Record<string, string> = { Accept: "application/json" };
  const key = c.key();
  if (key) headers[c.authHeader()] = c.authScheme() ? `${c.authScheme()} ${key}` : key;
  if (c.method() === "POST") {
    headers["Content-Type"] = "application/json";
    return { url: base, method: "POST", headers, body: JSON.stringify({ [c.queryParam()]: query, [c.limitParam()]: Number(limit) }) };
  }
  const u = new URL(base);
  u.searchParams.set(c.queryParam(), query);
  u.searchParams.set(c.limitParam(), limit);
  return { url: u.toString(), method: "GET", headers };
}

class EngineError extends Error {
  name = "EngineError";
}
const isEngineError = (error: unknown) => error instanceof Error && error.name === "EngineError";
class LimitError extends Error {
  name = "LimitError";
}
const isLimitError = (error: unknown) => error instanceof Error && error.name === "LimitError";

/** Settles only when the response holds a result list: an unreadable shape keeps the whole reservation counted. */
async function settleBilled(reservation: SearchReservation, body: unknown): Promise<void> {
  const n = resultList(body).length;
  if (n > 0) await settleSearchSpend(reservation, actualCostUsd(n));
}

/** One live call to the engine. Throws EngineError on any failure (so a failure is never cached). */
async function callEngine(query: string, now = Date.now()): Promise<PriceHit[]> {
  const reservation = await reserveSearchSpend(worstCaseCostUsd(), now);
  if (!reservation) throw new LimitError("today's live search limit is reached");
  const req = buildRequest(query);
  const res = await safeFetch(req.url, { method: req.method, headers: req.headers, body: req.body, timeoutMs: config.priceSearch.timeoutMs(), maxRedirects: 2, readBody: true, maxBytes: 2_000_000 });
  if (!res.ok || res.body == null) throw new EngineError(res.error ? `${res.error.kind}: ${res.error.message}` : `HTTP ${res.status}`);
  let body: unknown;
  try {
    body = JSON.parse(res.body);
  } catch {
    throw new EngineError("the response was not JSON");
  }
  // The engine charges per result it returns: the unused part of the reservation is given back.
  await settleBilled(reservation, body);
  const hits = normalizePriceResults(body, { now, maxAgeMs: priceMaxAgeMs(), max: config.priceSearch.maxResults() });
  await saveAnswer(query, hits);
  return hits;
}

const cachedSearch = (query: string, onCall: () => void) =>
  unstable_cache(
    () => {
      onCall();
      return callEngine(query);
    },
    ["price-search-v2", query.toLowerCase()],
    { revalidate: Math.max(1, config.priceSearch.cacheSeconds()), tags: [PRICE_SEARCH_TAG] },
  )();

/**
 * After a real engine call: the validated hits are published (saved to the product table) once the
 * response has been sent. Never throws; outside a Next request (tests, scripts) it saves at once.
 */
async function publishAfterResponse(hits: PriceHit[]): Promise<void> {
  if (!hits.length) return;
  const run = () => publishLiveHits(hits).then(() => undefined, () => undefined);
  try {
    after(run);
  } catch {
    await run();
  }
}

/**
 * The prices matching a query (see the module comment). Never throws.
 * `live: false` (a crawler, a prefetch, a non-browser client: lib/price-search/guard.ts) never calls the engine
 * and so never spends the key; a good answer that is already cached is not served either (the caller shows stored products).
 * Only a call that really reached the engine publishes its hits; cached answers and saved answers do not.
 */
export async function searchPrices(rawQuery: string, opts: { live?: boolean } = {}): Promise<PriceSearchResult> {
  const query = cleanQuery(rawQuery);
  if (opts.live === false) return { status: "NOT_LIVE", query, hits: [], reason: "live search runs only for a visitor's own search" };
  if (!priceSearchConfigured()) return { status: "NOT_CONFIGURED", query, hits: [], reason: "PRICE_SEARCH_API_URL is not set" };
  if (query.length < MIN_QUERY_LENGTH) return { status: "BAD_QUERY", query, hits: [], reason: "the query is too short" };
  try {
    let hits: PriceHit[];
    let engineCalled = false;
    if (config.priceSearch.cacheSeconds() > 0) {
      let called = false;
      try {
        hits = await cachedSearch(query, () => (called = true));
        engineCalled = called;
      } catch (error) {
        // Never a second paid call: once the engine was asked, the failure is final.
        if (called || isEngineError(error) || isLimitError(error)) throw error;
        // The data cache itself is unavailable (outside a Next request, tests): ask the engine directly, once.
        log.debug("price search cache unavailable; calling the engine directly", { error: String(error).slice(0, 120) });
        hits = await callEngine(query);
        engineCalled = true;
      }
    } else {
      hits = await callEngine(query);
      engineCalled = true;
    }
    if (engineCalled) await publishAfterResponse(hits);
    // The price window is re-applied on read: a cached hit whose stated check time has since aged out is dropped.
    const now = Date.now();
    const maxAge = priceMaxAgeMs();
    return { status: "OK", query, hits: hits.filter((h) => !h.checkedAt || now - Date.parse(h.checkedAt) <= maxAge) };
  } catch (error) {
    if (isLimitError(error)) {
      // This query's own saved answer first, then answers saved for related queries.
      const saved = [...(await savedAnswer(query)), ...(await relatedSavedAnswers(query))].filter((h, i, all) => all.findIndex((x) => x.name.toLowerCase() === h.name.toLowerCase() && x.seller === h.seller) === i).slice(0, 80);
      return { status: "LIMIT_REACHED", query, hits: saved, reason: "today's live price search limit is reached; showing what was saved earlier" };
    }
    log.warn("price search failed", { error: String(error).slice(0, 200) });
    return { status: "ERROR", query, hits: [], reason: String(error instanceof Error ? error.message : error).slice(0, 200) };
  }
}

/**
 * One uncached call for the go-live check (Admin → Go-live): did the engine answer, with how many
 * valid results. Reports counts and the first result's name/price only, never the key.
 */
export async function probePriceSearch(query = "laptop"): Promise<{ ok: boolean; reason?: string; httpStatus?: number; valid: number; raw: number; sample: { name: string; priceText: string; seller: string } | null }> {
  const req = buildRequest(query);
  const reservation = await reserveSearchSpend(worstCaseCostUsd());
  if (!reservation) return { ok: false, reason: "BUDGET_EXHAUSTED: today's paid API limit is reached (or the spend ledger is unavailable); the engine was not called", valid: 0, raw: 0, sample: null };
  const res = await safeFetch(req.url, { method: req.method, headers: req.headers, body: req.body, timeoutMs: config.priceSearch.timeoutMs(), maxRedirects: 2, readBody: true, maxBytes: 2_000_000 });
  if (!res.ok || res.body == null) return { ok: false, httpStatus: res.status, reason: res.error ? `${res.error.kind}: ${res.error.message}` : `HTTP ${res.status}`, valid: 0, raw: 0, sample: null };
  let body: unknown;
  try {
    body = JSON.parse(res.body);
  } catch {
    return { ok: false, httpStatus: res.status, reason: "the response was not JSON", valid: 0, raw: 0, sample: null };
  }
  await settleBilled(reservation, body);
  const hits = normalizePriceResults(body, { maxAgeMs: priceMaxAgeMs(), max: config.priceSearch.maxResults() });
  const raw = resultList(body).length;
  return { ok: true, httpStatus: res.status, valid: hits.length, raw, sample: hits[0] ? { name: hits[0].name, priceText: hits[0].priceText, seller: hits[0].seller } : null };
}
