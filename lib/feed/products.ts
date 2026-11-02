import { db } from "@/lib/db";
import { config } from "@/lib/config";
import { log } from "@/lib/log";
import { safeFetch } from "@/lib/net/safe-fetch";
import { normalizePriceHit, resultList, type PriceHit } from "@/lib/price-search/normalize";
import { displayText } from "@/lib/public/display";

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
export function feedRow(raw: unknown, now = Date.now(), maxAgeMs = config.productFeed.maxAgeDays() * 86_400_000): FeedRow | null {
  if (!isObj(raw)) return null;
  const hit = normalizePriceHit(raw, now); // requires the product photo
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
    category: displayText(raw.category)?.slice(0, 100) ?? null,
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

export type FeedRunResult = { status: string; reason?: string; fetched?: number; valid?: number; added?: number; updated?: number; skipped?: number; trigger?: string };

/** The job: fetch the deals feed, validate, upsert. Never throws for a feed problem (returns a status). */
export async function runProductFeed(trigger: string): Promise<FeedRunResult> {
  const key = config.productFeed.key();
  if (!key) return { status: "NOT_CONFIGURED", reason: "RIGHTPRICE_API_KEY is not set", trigger };
  const u = new URL(`${config.productFeed.base()}/deals`);
  u.searchParams.set("limit", String(config.productFeed.limit()));
  const res = await safeFetch(u.toString(), { headers: { Accept: "application/json", Authorization: `Bearer ${key}` }, timeoutMs: 60_000, maxRedirects: 2, readBody: true, maxBytes: 8_000_000 });
  if (!res.ok || res.body == null) return { status: res.status === 401 || res.status === 403 ? "AUTH_FAILED" : "FAILED", reason: res.error ? `${res.error.kind}: ${res.error.message}` : `HTTP ${res.status}`, trigger };
  let body: unknown;
  try {
    body = JSON.parse(res.body);
  } catch {
    return { status: "FAILED", reason: "the feed response was not JSON", trigger };
  }
  const raws = resultList(isObj(body) && Array.isArray(body.deals) ? { results: body.deals } : body);
  const now = Date.now();
  const seen = new Set<string>();
  const rows: FeedRow[] = [];
  for (const r of raws) {
    const row = feedRow(r, now);
    if (row && !seen.has(row.externalKey)) {
      seen.add(row.externalKey);
      rows.push(row);
    }
  }
  if (!rows.length) return { status: raws.length ? "FAILED" : "SKIPPED", reason: raws.length ? "none of the feed products passed validation" : "the feed returned no products", fetched: raws.length, valid: 0, trigger };
  const existing = new Set((await db.feedProduct.findMany({ where: { externalKey: { in: rows.map((r) => r.externalKey) } }, select: { externalKey: true } })).map((e) => e.externalKey));
  for (let i = 0; i < rows.length; i += 100) {
    await db.$transaction(rows.slice(i, i + 100).map((r) => db.feedProduct.upsert({ where: { externalKey: r.externalKey }, create: r, update: { ...r, externalKey: undefined } })));
  }
  const added = rows.filter((r) => !existing.has(r.externalKey)).length;
  log.info("product feed", { fetched: raws.length, valid: rows.length, added });
  return { status: "OK", fetched: raws.length, valid: rows.length, added, updated: rows.length - added, skipped: raws.length - rows.length, trigger };
}

const sinceDate = () => new Date(Date.now() - config.productFeed.maxAgeDays() * 86_400_000);

type StoredFeedProduct = { title: string; brand: string | null; store: string; price: number; listPrice: number | null; currency: string; url: string; lastSeenAt: Date; image: string | null; rating: number | null; reviews: number | null; category: string | null; inStock: boolean | null };

function toHit(p: StoredFeedProduct): PriceHit | null {
  return normalizePriceHit({ name: p.title, brand: p.brand, store: p.store, price: p.price, listPrice: p.listPrice, currency: p.currency, url: p.url, checkedAt: p.lastSeenAt.toISOString(), image: p.image, rating: p.rating, reviews: p.reviews, category: p.category, availability: p.inStock === null ? null : p.inStock ? "In stock" : "Out of stock" }, Date.now());
}

/** Feed products whose title contains every word of the query (newest first); [] when none or the table is unreachable. */
export async function searchFeedProducts(rawQuery: string, limit = 40): Promise<PriceHit[]> {
  const words = rawQuery.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 2).slice(0, 6);
  if (!words.length) return [];
  try {
    const rows = await db.feedProduct.findMany({
      where: { lastSeenAt: { gte: sinceDate() }, image: { not: null }, AND: words.map((w) => ({ OR: [{ title: { contains: w, mode: "insensitive" as const } }, { brand: { contains: w, mode: "insensitive" as const } }] })) },
      orderBy: [{ lastSeenAt: "desc" }, { reviews: { sort: "desc", nulls: "last" } }],
      take: limit,
    });
    return rows.flatMap((r) => toHit(r) ?? []);
  } catch (error) {
    log.warn("feed product search failed", { error });
    return [];
  }
}

/** The newest products for the Products page. */
export async function latestFeedProducts(limit = 120): Promise<Array<PriceHit & { addedAt: string }>> {
  const rows = await db.feedProduct.findMany({ where: { lastSeenAt: { gte: sinceDate() }, image: { not: null } }, orderBy: [{ firstSeenAt: "desc" }, { reviews: { sort: "desc", nulls: "last" } }], take: limit });
  return rows.flatMap((r) => {
    const h = toHit(r);
    return h ? [{ ...h, addedAt: r.firstSeenAt.toISOString() }] : [];
  });
}
