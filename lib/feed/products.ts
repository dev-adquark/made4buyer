import { db } from "@/lib/db";
import { reservePaidCall } from "@/lib/ops/api-guard";
import { productFeedReservation } from "@/lib/ops/daily-ledger";
import { config } from "@/lib/config";
import { log } from "@/lib/log";
import { safeFetch } from "@/lib/net/safe-fetch";
import { normalizePriceHit, resultList, type PriceHit } from "@/lib/price-search/normalize";
import { displayText } from "@/lib/public/display";
import { dedupeBy, inferTypes, matchItem, nameSellerKey, normaliseText, parseQuery, termVariants } from "@/lib/public/rank";
import { FEED_CANDIDATES, feedSearchWhere, rankFeedRows, textOf } from "./search";
import { feedCategoryIs } from "@/lib/public/filed";
import { CATEGORY_BY_SLUG, COMPUTER_CATEGORIES } from "@/lib/taxonomy/definitions";
import { APIFY_MAX_AGE_DAYS, getFeedHealth, MIN_DAYS_BETWEEN_RUNS, mirrorApifyProducts, recordApiRun, startApifyFallback } from "./fallback";

/**
 * Daily product feed (job "daily-products"): reads the owner's price API deals feed once a day and
 * keeps every valid product in feed_products, so the site grows by new products every day and a
 * search finds them. Same validation as live price results: a product without a name, a positive
 * price in a real currency and a public https link is skipped, never repaired.
 * Nothing is deleted: a product the feed has not listed for PRODUCT_FEED_MAX_AGE_DAYS stops being shown.
 */

const STORE_NAMES: Record<string, string> = { bestbuy: "Best Buy", johnlewis: "John Lewis", mediamarkt: "MediaMarkt", pccomponentes: "PcComponentes", elcorteingles: "El Corte Inglés", ebay: "eBay" };
const storeName = (s: string) => STORE_NAMES[s.toLowerCase()] ?? s.charAt(0).toUpperCase() + s.slice(1);

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const num = (v: unknown, min: number, max: number) => (typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? v : null);

export type FeedRow = {
  externalKey: string;
  store: string;
  market: string;
  title: string;
  brand: string | null;
  category: string | null;
  categorySlug?: string | null;
  image: string;
  url: string;
  price: number;
  listPrice: number | null;
  currency: string;
  rating: number | null;
  reviews: number | null;
  inStock: boolean | null;
  lastSeenAt: Date;
};

/** One raw feed deal → a row to store, or null when it cannot be shown truthfully. */
export function feedRow(raw: unknown, now = Date.now(), maxAgeMs = config.productFeed.maxAgeDays() * 86_400_000, from?: { lastSeen: string; categorySlug: string }): FeedRow | null {
  if (!isObj(raw)) return null;
  // A search answer states no per-product time: the time the API answered stands for it.
  const hit = normalizePriceHit(from ? { ...raw, lastSeen: from.lastSeen } : raw, now); // requires the product photo
  const store = displayText(raw.store);
  const key = displayText(raw.productKey ?? raw.id);
  if (!hit || !store || !key || !hit.checkedAt) return null;
  const lastSeenAt = new Date(hit.checkedAt);
  if (now - lastSeenAt.getTime() > maxAgeMs || lastSeenAt.getTime() > now + 3_600_000) return null;
  const market = displayText(raw.market) ?? "US";
  return {
    externalKey: `${store.toLowerCase()}:${market.toUpperCase()}:${key}`.slice(0, 200),
    store: storeName(store),
    market: market.toUpperCase().slice(0, 4),
    title: hit.name.slice(0, 300),
    brand: hit.brand?.slice(0, 100) ?? null,
    category: from ? (CATEGORY_BY_SLUG.get(from.categorySlug)?.name ?? null) : (displayText(raw.category)?.slice(0, 100) ?? null),
    categorySlug: from?.categorySlug,
    image: hit.image,
    url: hit.url,
    price: hit.price,
    listPrice: hit.listPrice,
    currency: hit.currency,
    rating: num(raw.rating, 0, 5),
    reviews: num(raw.reviews, 0, 100_000_000),
    inStock: typeof raw.inStock === "boolean" ? raw.inStock : null,
    lastSeenAt,
  };
}

export type FeedRunResult = { status: string; reason?: string; fetched?: number; valid?: number; added?: number; updated?: number; skipped?: number; categories?: { queries: number; products: number; added: number; failed: number; notReached: number }; trigger?: string };

const authed = (key: string) => ({ Accept: "application/json", Authorization: `Bearer ${key}` });

/** A stored product's price is refreshed at most every 14 days (13 with slack for the weekly slot); new products are added every run. */
const REFRESH_AFTER_MS = 13 * 86_400_000;

/** Adds new products; refreshes an existing one only when its stored data is two weeks old. Returns the counts. */
async function saveRows(rows: FeedRow[]): Promise<{ added: number; updated: number }> {
  if (!rows.length) return { added: 0, updated: 0 };
  const stored = new Map((await db.feedProduct.findMany({ where: { externalKey: { in: rows.map((r) => r.externalKey) } }, select: { externalKey: true, lastSeenAt: true } })).map((e) => [e.externalKey, e.lastSeenAt.getTime()]));
  const now = Date.now();
  const due = rows.filter((r) => {
    const seen = stored.get(r.externalKey);
    return seen === undefined || now - seen >= REFRESH_AFTER_MS;
  });
  for (let i = 0; i < due.length; i += 100) {
    await db.$transaction(due.slice(i, i + 100).map((r) => db.feedProduct.upsert({ where: { externalKey: r.externalKey }, create: r, update: { ...r, externalKey: undefined } })));
  }
  const added = due.filter((r) => !stored.has(r.externalKey)).length;
  return { added, updated: due.length - added };
}

function dedupe(raws: unknown[], toRow: (r: unknown) => FeedRow | null): FeedRow[] {
  const seen = new Set<string>();
  const rows: FeedRow[] = [];
  for (const r of raws) {
    const row = toRow(r);
    if (row && !seen.has(row.externalKey)) {
      seen.add(row.externalKey);
      rows.push(row);
    }
  }
  return rows;
}

/**
 * The weekly job (Monday; scheduled runs are at least 6 days apart). API mode: the price API (deals feed, then every category), counting runs that bring
 * no valid product; three in a row switch to Apify mode (lib/feed/fallback.ts). Apify mode: the API is
 * not called; the products the Apify commerce engine scraped are mirrored instead.
 */
export async function runProductFeed(trigger: string): Promise<FeedRunResult & { mode?: string; fallback?: unknown }> {
  const key = config.productFeed.key();
  if (!key) return { status: "NOT_CONFIGURED", reason: "RIGHTPRICE_API_KEY is not set", trigger };
  const health = await getFeedHealth();
  if (health.mode === "APIFY") {
    const mirrored = await mirrorApifyProducts();
    return { status: "OK", mode: "APIFY", reason: `price API switched off since ${health.switchedAt} (${health.lastError ?? "failed 3 runs in a row"}); products come from the Apify engine. Admin → Jobs → product-feed-use-api returns to the API.`, fallback: mirrored, trigger };
  }
  if (trigger === "cron" && health.lastRunAt && Date.now() - Date.parse(health.lastRunAt) < MIN_DAYS_BETWEEN_RUNS * 86_400_000) return { status: "SKIPPED", mode: "API", reason: `not due: the last run was ${health.lastRunAt}; the feed runs once a week`, trigger };
  const result = await runApiFeed(key, trigger);
  // Not called for lack of budget: not a failure of the price API (never counts towards the Apify switch).
  if (result.notCalled) return { ...result, mode: "API" };
  const ok = result.status === "OK";
  const counted = await recordApiRun(ok, ok ? null : (result.reason ?? result.status), trigger);
  if (counted.switched) return { ...result, mode: "APIFY", fallback: { switched: true, apify: await startApifyFallback(trigger), mirrored: await mirrorApifyProducts() } };
  return { ...result, mode: "API", ...(ok ? {} : { fallback: { consecutiveFailures: counted.failures, switchesAt: 3 } }) };
}

async function runApiFeed(key: string, trigger: string): Promise<FeedRunResult & { notCalled?: true }> {
  // ONE call per run: the deals feed at its largest page. Every product of the week comes from it.
  const u = new URL(`${config.productFeed.base()}/deals`);
  // The page is sized so that even a full answer cannot cost more than what is reserved for it.
  const { limit, usd, perResultUsd } = productFeedReservation();
  u.searchParams.set("limit", String(limit));
  const paid = await reservePaidCall("rightprice", usd);
  if (!paid.ok) return { status: paid.code.startsWith("BUDGET_") ? paid.code : "SKIPPED", reason: paid.reason, trigger, notCalled: true };
  const res = await safeFetch(u.toString(), { headers: authed(key), timeoutMs: 60_000, maxRedirects: 2, readBody: true, maxBytes: 8_000_000 });
  if (!res.ok || res.body == null) return { status: res.status === 401 || res.status === 403 ? "AUTH_FAILED" : "FAILED", reason: res.error ? `${res.error.kind}: ${res.error.message}` : `HTTP ${res.status}`, trigger };
  let body: unknown;
  try {
    body = JSON.parse(res.body);
  } catch {
    return { status: "FAILED", reason: "the feed response was not JSON", trigger };
  }
  const raws = resultList(isObj(body) && Array.isArray(body.deals) ? { results: body.deals } : body);
  // Billed per result returned. An empty or unreadable answer keeps the whole reservation counted.
  if (raws.length) await paid.settle(raws.length * perResultUsd);
  const now = Date.now();
  const rows = dedupe(raws, (r) => feedRow(r, now));
  const saved = await saveRows(rows);
  if (!rows.length) return { status: raws.length ? "FAILED" : "SKIPPED", reason: raws.length ? "none of the feed products passed validation" : "the feed returned no products", fetched: raws.length, valid: 0, trigger };
  log.info("product feed", { fetched: raws.length, valid: rows.length, added: saved.added });
  return { status: "OK", fetched: raws.length, valid: rows.length, added: saved.added, updated: saved.updated, skipped: raws.length - rows.length, trigger };
}

const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000);
/** Products shown: API products seen within the feed window, Apify products within the (longer) Apify window. */
const visibleWhere = () => ({ OR: [{ source: "API", lastSeenAt: { gte: daysAgo(config.productFeed.maxAgeDays()) } }, { source: "APIFY", lastSeenAt: { gte: daysAgo(APIFY_MAX_AGE_DAYS) } }] });

type StoredFeedProduct = { title: string; brand: string | null; store: string; price: number; listPrice: number | null; currency: string; url: string; lastSeenAt: Date; image: string | null; rating: number | null; reviews: number | null; category: string | null; inStock: boolean | null };

function toHit(p: StoredFeedProduct): PriceHit | null {
  return normalizePriceHit({ name: p.title, brand: p.brand, store: p.store, price: p.price, listPrice: p.listPrice, currency: p.currency, url: p.url, checkedAt: p.lastSeenAt.toISOString(), image: p.image, rating: p.rating, reviews: p.reviews, category: p.category, availability: p.inStock === null ? null : p.inStock ? "In stock" : "Out of stock" }, Date.now());
}

/** Feed products matching every word of the query, best first; [] when none or the table is unreachable. */
export async function searchFeedProducts(rawQuery: string, limit = 40): Promise<PriceHit[]> {
  const q = parseQuery(rawQuery);
  if (!q.terms.length) return [];
  try {
    const rows = await db.feedProduct.findMany({
      // Search is the price API's: only products it supplied (the Apify engine's weekly products are not searched).
      where: { source: "API", lastSeenAt: { gte: daysAgo(config.productFeed.maxAgeDays()) }, image: { not: null }, AND: feedSearchWhere(q) },
      orderBy: [{ lastSeenAt: "desc" }, { reviews: { sort: "desc", nulls: "last" } }],
      take: FEED_CANDIDATES,
    });
    return rankFeedRows(q, rows)
      .flatMap((r) => toHit(r) ?? [])
      .slice(0, limit);
  } catch (error) {
    log.warn("feed product search failed", { error });
    return [];
  }
}

/** Products synced for one site category (most reviewed first); the Find my match page shows these when the category has no reviews. */
export async function feedProductsForCategory(slug: string, limit = 60): Promise<PriceHit[]> {
  try {
    const rows = await db.feedProduct.findMany({ where: { ...visibleWhere(), ...feedCategoryIs(slug), image: { not: null } }, orderBy: [{ reviews: { sort: "desc", nulls: "last" } }, { lastSeenAt: "desc" }], take: limit });
    return rows.flatMap((r) => toHit(r) ?? []);
  } catch (error) {
    log.warn("feed category lookup failed", { error });
    return [];
  }
}

/** The newest products for the Products page. */
export async function latestFeedProducts(limit = 120): Promise<Array<PriceHit & { addedAt: string }>> {
  const rows = await db.feedProduct.findMany({ where: { ...visibleWhere(), image: { not: null } }, orderBy: [{ firstSeenAt: "desc" }, { reviews: { sort: "desc", nulls: "last" } }], take: limit });
  return rows.flatMap((r) => {
    const h = toHit(r);
    return h ? [{ ...h, addedAt: r.firstSeenAt.toISOString() }] : [];
  });
}

/**
 * Stored products related to a query, used when live search is off: when the query names a product
 * type, only products of that type; otherwise ones holding any of its words (most words first).
 */
export async function relatedFeedProducts(rawQuery: string, limit = 40): Promise<PriceHit[]> {
  const q = parseQuery(rawQuery);
  const words = q.type ? q.type.terms : q.terms.filter((w) => w.length >= 3);
  if (!words.length) return [];
  try {
    const rows = await db.feedProduct.findMany({
      where: {
        source: "API",
        lastSeenAt: { gte: daysAgo(config.productFeed.maxAgeDays()) },
        image: { not: null },
        OR: [...words.flatMap((w) => termVariants(w).flatMap((v) => [{ title: textOf(v) }, { brand: textOf(v) }])), ...(q.type ? [{ categorySlug: { in: q.type.targets.map((t) => t.category) } }] : [])],
      },
      orderBy: [{ lastSeenAt: "desc" }],
      take: FEED_CANDIDATES,
    });
    // The type words alone, so a product of the type qualifies whatever else the query asked for.
    const typed = q.type && { normalized: q.type.phrase, terms: q.type.terms, type: q.type };
    const score = (title: string, brand: string | null) => q.terms.filter((w) => normaliseText(`${title} ${brand ?? ""}`).includes(w)).length;
    const related = rows.filter((r) => {
      if (!typed) return score(r.title, r.brand) > 0;
      return matchItem(typed, { name: r.title, types: inferTypes(r.title, r.categorySlug, r.category, r.brand) })?.tier === 3;
    });
    return dedupeBy(
      related.sort((a, b) => score(b.title, b.brand) - score(a.title, a.brand) || b.lastSeenAt.getTime() - a.lastSeenAt.getTime()),
      (r) => nameSellerKey(r.title, r.store),
    )
      .flatMap((r) => toHit(r) ?? [])
      .slice(0, limit);
  } catch (error) {
    log.warn("related feed products failed", { error });
    return [];
  }
}

/** How many stored products each category holds (database only: no API call). Empty when the table is unreachable. */
export async function feedCategoryCounts(): Promise<Map<string, number>> {
  try {
    const rows = await db.feedProduct.groupBy({ by: ["categorySlug"], where: { ...visibleWhere(), image: { not: null }, categorySlug: { not: null } }, _count: { _all: true } });
    const counts = new Map(rows.map((r) => [r.categorySlug!, r._count._all]));
    // Computer categories are counted by the filter their listing uses.
    for (const slug of COMPUTER_CATEGORIES) if (counts.has(slug)) counts.set(slug, await db.feedProduct.count({ where: { ...visibleWhere(), ...feedCategoryIs(slug), image: { not: null } } }));
    for (const [slug, n] of counts) if (!n) counts.delete(slug);
    return counts;
  } catch (error) {
    log.warn("feed category counts failed", { error });
    return new Map();
  }
}
