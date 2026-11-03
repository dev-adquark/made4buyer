import { db } from "@/lib/db";
import { chargeRunBudget } from "@/lib/ops/api-guard";
import { config } from "@/lib/config";
import { log } from "@/lib/log";
import { safeFetch } from "@/lib/net/safe-fetch";
import { normalizePriceHit, resultList, type PriceHit } from "@/lib/price-search/normalize";
import { displayText } from "@/lib/public/display";
import { CATEGORY_BY_SLUG } from "@/lib/taxonomy/definitions";
import { CATEGORY_QUERIES } from "./categories";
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

/** Validates and upserts rows (one product per feed identity); returns how many were new. */
async function saveRows(rows: FeedRow[]): Promise<{ added: number; updated: number }> {
  if (!rows.length) return { added: 0, updated: 0 };
  const existing = new Set((await db.feedProduct.findMany({ where: { externalKey: { in: rows.map((r) => r.externalKey) } }, select: { externalKey: true } })).map((e) => e.externalKey));
  for (let i = 0; i < rows.length; i += 100) {
    await db.$transaction(rows.slice(i, i + 100).map((r) => db.feedProduct.upsert({ where: { externalKey: r.externalKey }, create: r, update: { ...r, externalKey: undefined } })));
  }
  const added = rows.filter((r) => !existing.has(r.externalKey)).length;
  return { added, updated: rows.length - added };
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

/** Category products: one price search per query of CATEGORY_QUERIES, least recently synced category first, within a time budget. */
async function syncCategories(key: string, budgetMs: number) {
  const out = { queries: 0, products: 0, added: 0, failed: 0, notReached: 0 };
  const last = new Map((await db.feedProduct.groupBy({ by: ["categorySlug"], where: { categorySlug: { not: null } }, _max: { updatedAt: true } })).map((g) => [g.categorySlug!, g._max.updatedAt?.getTime() ?? 0]));
  const jobs = Object.entries(CATEGORY_QUERIES)
    .sort((a, b) => (last.get(a[0]) ?? 0) - (last.get(b[0]) ?? 0))
    .flatMap(([slug, queries]) => queries.map((query) => ({ slug, query })));
  const t0 = Date.now();
  for (const [i, { slug, query }] of jobs.entries()) {
    if (Date.now() - t0 > budgetMs) {
      out.notReached = jobs.length - i;
      break;
    }
    const u = new URL(`${config.productFeed.base()}/search`);
    u.searchParams.set("q", query);
    u.searchParams.set("limit", "24");
    // The run's $2 limit across all APIs: the search that would pass it is not made, nor any after it.
    const over = chargeRunBudget("rightprice");
    if (over) {
      out.notReached = jobs.length - i;
      log.warn("category product sync stopped", { code: over.code, reason: over.reason });
      break;
    }
    out.queries++;
    const res = await safeFetch(u.toString(), { headers: authed(key), timeoutMs: 30_000, maxRedirects: 2, readBody: true, maxBytes: 4_000_000 });
    try {
      if (!res.ok || res.body == null) throw new Error(res.error ? res.error.kind : `HTTP ${res.status}`);
      const body = JSON.parse(res.body) as unknown;
      const answered = isObj(body) && typeof body.checkedAt === "string" && Number.isFinite(Date.parse(body.checkedAt)) ? body.checkedAt : new Date().toISOString();
      const now = Date.now();
      const rows = dedupe(resultList(body), (r) => feedRow(r, now, undefined, { lastSeen: answered, categorySlug: slug }));
      const saved = await saveRows(rows);
      out.products += rows.length;
      out.added += saved.added;
    } catch (error) {
      out.failed++;
      log.warn("category product sync failed", { category: slug, query, error: String(error).slice(0, 200) });
    }
    await new Promise((r) => setTimeout(r, config.productFeed.queryDelayMs())); // the API allows 60 searches a minute
  }
  return out;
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
  const ok = result.status === "OK";
  const counted = await recordApiRun(ok, ok ? null : (result.reason ?? result.status), trigger);
  if (counted.switched) return { ...result, mode: "APIFY", fallback: { switched: true, apify: await startApifyFallback(trigger), mirrored: await mirrorApifyProducts() } };
  return { ...result, mode: "API", ...(ok ? {} : { fallback: { consecutiveFailures: counted.failures, switchesAt: 3 } }) };
}

async function runApiFeed(key: string, trigger: string): Promise<FeedRunResult> {
  const started = Date.now();
  const u = new URL(`${config.productFeed.base()}/deals`);
  u.searchParams.set("limit", String(config.productFeed.limit()));
  const over = chargeRunBudget("rightprice");
  if (over) return { status: "SKIPPED", reason: over.reason, trigger };
  const res = await safeFetch(u.toString(), { headers: authed(key), timeoutMs: 60_000, maxRedirects: 2, readBody: true, maxBytes: 8_000_000 });
  if (!res.ok || res.body == null) return { status: res.status === 401 || res.status === 403 ? "AUTH_FAILED" : "FAILED", reason: res.error ? `${res.error.kind}: ${res.error.message}` : `HTTP ${res.status}`, trigger };
  let body: unknown;
  try {
    body = JSON.parse(res.body);
  } catch {
    return { status: "FAILED", reason: "the feed response was not JSON", trigger };
  }
  const raws = resultList(isObj(body) && Array.isArray(body.deals) ? { results: body.deals } : body);
  const now = Date.now();
  const rows = dedupe(raws, (r) => feedRow(r, now));
  const saved = await saveRows(rows);
  const categories = await syncCategories(key, Math.max(0, 200_000 - (Date.now() - started)));
  if (!rows.length && !categories.products) return { status: raws.length ? "FAILED" : "SKIPPED", reason: raws.length ? "none of the feed products passed validation" : "the feed returned no products", fetched: raws.length, valid: 0, categories, trigger };
  log.info("product feed", { fetched: raws.length, valid: rows.length, added: saved.added, categories });
  return { status: "OK", fetched: raws.length, valid: rows.length, added: saved.added, updated: saved.updated, skipped: raws.length - rows.length, categories, trigger };
}

const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000);
/** Products shown: API products seen within the feed window, Apify products within the (longer) Apify window. */
const visibleWhere = () => ({ OR: [{ source: "API", lastSeenAt: { gte: daysAgo(config.productFeed.maxAgeDays()) } }, { source: "APIFY", lastSeenAt: { gte: daysAgo(APIFY_MAX_AGE_DAYS) } }] });

type StoredFeedProduct = { title: string; brand: string | null; store: string; price: number; listPrice: number | null; currency: string; url: string; lastSeenAt: Date; image: string | null; rating: number | null; reviews: number | null; category: string | null; inStock: boolean | null };

function toHit(p: StoredFeedProduct): PriceHit | null {
  return normalizePriceHit({ name: p.title, brand: p.brand, store: p.store, price: p.price, listPrice: p.listPrice, currency: p.currency, url: p.url, checkedAt: p.lastSeenAt.toISOString(), image: p.image, rating: p.rating, reviews: p.reviews, category: p.category, availability: p.inStock === null ? null : p.inStock ? "In stock" : "Out of stock" }, Date.now());
}

/** Feed products whose title contains every word of the query (newest first); [] when none or the table is unreachable. */
export async function searchFeedProducts(rawQuery: string, limit = 40): Promise<PriceHit[]> {
  const words = rawQuery.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 2).slice(0, 6);
  // "laptops" also finds "laptop": a plural is matched by its singular.
  const forms = (w: string) => (w.length > 3 && w.endsWith("s") ? [w, w.slice(0, -1)] : [w]);
  if (!words.length) return [];
  try {
    const rows = await db.feedProduct.findMany({
      where: { ...visibleWhere(), image: { not: null }, AND: words.map((w) => ({ OR: forms(w).flatMap((f) => [{ title: { contains: f, mode: "insensitive" as const } }, { brand: { contains: f, mode: "insensitive" as const } }]) })) },
      orderBy: [{ lastSeenAt: "desc" }, { reviews: { sort: "desc", nulls: "last" } }],
      take: limit,
    });
    return rows.flatMap((r) => toHit(r) ?? []);
  } catch (error) {
    log.warn("feed product search failed", { error });
    return [];
  }
}

/** Products synced for one site category (most reviewed first); the Find my match page shows these when the category has no reviews. */
export async function feedProductsForCategory(slug: string, limit = 60): Promise<PriceHit[]> {
  try {
    const rows = await db.feedProduct.findMany({ where: { ...visibleWhere(), categorySlug: slug, image: { not: null } }, orderBy: [{ reviews: { sort: "desc", nulls: "last" } }, { lastSeenAt: "desc" }], take: limit });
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
