import { db } from "@/lib/db";
import { config } from "@/lib/config";
import { log } from "@/lib/log";
import { normalizePriceHit, type PriceHit } from "@/lib/price-search/normalize";
import { displayText } from "@/lib/public/display";
import { dedupeBy, inferTypes, matchItem, nameSellerKey, normaliseText, parseQuery, termVariants } from "@/lib/public/rank";
import { FEED_CANDIDATES, feedSearchWhere, rankFeedRows, textOf } from "./search";
import { feedCategoryIs } from "@/lib/public/filed";
import { CATEGORY_BY_SLUG, COMPUTER_CATEGORIES } from "@/lib/taxonomy/definitions";
import { APIFY_MAX_AGE_DAYS } from "./fallback";

/**
 * The stored products (table feed_products): what a visitor's own live search published (lib/feed/live-publish.ts)
 * and the products mirrored from the Apify commerce engine (lib/feed/fallback.ts). No code here calls the price API:
 * its key is used only for a visitor's manual search (lib/price-search/client.ts).
 * Same validation as live price results: a product without a name, a positive price in a real currency
 * and a public https link is skipped, never repaired.
 * Nothing is deleted: a product not seen for PRODUCT_FEED_MAX_AGE_DAYS stops being shown.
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
