import { revalidatePath } from "next/cache";
import { config } from "@/lib/config";
import { db } from "@/lib/db";
import { log } from "@/lib/log";
import { normalizePriceHit, type PriceHit } from "@/lib/price-search/normalize";
import { sha256 } from "@/lib/util/text";
import type { FeedRow } from "./products";

/**
 * Publishing what a visitor's own live search found: the validated hits are saved in feed_products,
 * the table the product feed publishes from (/products, search, the Data API), so they show on the
 * site by its normal rules (the price only while recently checked, the seller's own link as the
 * engine gave it, the seller's own product photo, nothing the engine did not state).
 *
 * Only called after a real engine call for a real visitor's search (lib/price-search/client.ts).
 * The visitor's query text is never stored here. At most MAX_SAVED_PER_SEARCH hits per search and
 * MAX_NEW_ROWS_PER_DAY new rows a day; a repeat (same seller link) updates the price and check time
 * instead of adding a row. A database failure is logged and swallowed: it never breaks the live answer.
 */

export const MAX_SAVED_PER_SEARCH = 25;
export const MAX_NEW_ROWS_PER_DAY = 1000;
const KEY_PREFIX = "live:";

const TRACKING_PARAM = /^(utm_|gclid$|fbclid$|msclkid$|ref$|ref_$|tag$|aff|clickid$|cmpid$|campaign)/i;

/** The seller link without fragment, tracking parameters and trailing slash: one product page, one key. */
export function canonicalSellerUrl(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:") return null;
    const params = [...u.searchParams.entries()].filter(([k]) => !TRACKING_PARAM.test(k)).sort(([a], [b]) => a.localeCompare(b));
    const query = params.map(([k, v]) => `${k}=${v}`).join("&");
    return `${u.hostname.toLowerCase()}${u.pathname.replace(/\/+$/, "")}${query ? `?${query}` : ""}`;
  } catch {
    return null;
  }
}

export const liveKey = (url: string): string | null => {
  const canonical = canonicalSellerUrl(url);
  return canonical ? `${KEY_PREFIX}${sha256(canonical).slice(0, 40)}` : null;
};

const inStockOf = (availability: string | null): boolean | null => {
  if (!availability) return null;
  if (/out of stock|sold out|unavailable|not available/i.test(availability)) return false;
  if (/in stock|available/i.test(availability)) return true;
  return null;
};

/** One live hit → a row to store, or null when it fails the site's own checks again (same rules as the feed: normalizePriceHit, the price window). */
export function liveRow(raw: PriceHit, now = Date.now()): FeedRow | null {
  const hit = normalizePriceHit({ name: raw.name, brand: raw.brand, store: raw.seller, price: raw.price, listPrice: raw.listPrice, currency: raw.currency, url: raw.url, checkedAt: raw.checkedAt, image: raw.image, rating: raw.rating, reviews: raw.reviews, category: raw.category, availability: raw.availability }, now);
  const externalKey = hit && liveKey(hit.url);
  if (!hit || !externalKey) return null;
  // No stated check time: the moment the engine answered this visitor's search stands for it.
  const lastSeenAt = new Date(hit.checkedAt ?? now);
  if (now - lastSeenAt.getTime() > config.productFeed.maxAgeDays() * 86_400_000 || lastSeenAt.getTime() > now + 3_600_000) return null;
  return {
    externalKey,
    store: hit.seller.slice(0, 100),
    market: "", // the engine states none for a search answer: nothing is guessed
    title: hit.name.slice(0, 300),
    brand: hit.brand?.slice(0, 100) ?? null,
    category: hit.category,
    categorySlug: null,
    image: hit.image,
    url: hit.url,
    price: hit.price,
    listPrice: hit.listPrice,
    currency: hit.currency,
    rating: hit.rating,
    reviews: hit.reviews,
    inStock: inStockOf(hit.availability),
    lastSeenAt,
  };
}

export type PublishResult = { added: number; updated: number; skipped: number };

/** Saves the validated hits of one live search. Never throws. */
export async function publishLiveHits(hits: PriceHit[], now = Date.now()): Promise<PublishResult> {
  const out: PublishResult = { added: 0, updated: 0, skipped: 0 };
  try {
    const rows: FeedRow[] = [];
    const seen = new Set<string>();
    for (const h of hits.slice(0, MAX_SAVED_PER_SEARCH * 2)) {
      const row = liveRow(h, now);
      if (!row || seen.has(row.externalKey)) {
        out.skipped++;
        continue;
      }
      seen.add(row.externalKey);
      rows.push(row);
      if (rows.length >= MAX_SAVED_PER_SEARCH) break;
    }
    if (!rows.length) return out;
    // A product already stored (this key, or the same seller link under the feed's own key) is refreshed, not duplicated.
    const stored = await db.feedProduct.findMany({ where: { OR: [{ externalKey: { in: rows.map((r) => r.externalKey) } }, { url: { in: rows.map((r) => r.url) } }] }, select: { externalKey: true, url: true, lastSeenAt: true } });
    const byKey = new Map(stored.map((s) => [s.externalKey, s]));
    const byUrl = new Map(stored.map((s) => [canonicalSellerUrl(s.url), s]));
    const startOfDay = new Date(now - 86_400_000);
    let room = Math.max(0, MAX_NEW_ROWS_PER_DAY - (await db.feedProduct.count({ where: { externalKey: { startsWith: KEY_PREFIX }, firstSeenAt: { gte: startOfDay } } })));
    const ops = [];
    for (const row of rows) {
      const existing = byKey.get(row.externalKey) ?? byUrl.get(canonicalSellerUrl(row.url));
      if (existing) {
        if (existing.lastSeenAt.getTime() > row.lastSeenAt.getTime()) {
          out.skipped++;
          continue;
        }
        // Price and check time move; the stored title, photo and classification stay as they are.
        ops.push(db.feedProduct.update({ where: { externalKey: existing.externalKey }, data: { price: row.price, listPrice: row.listPrice, currency: row.currency, lastSeenAt: row.lastSeenAt, ...(row.rating !== null ? { rating: row.rating } : {}), ...(row.reviews !== null ? { reviews: row.reviews } : {}), ...(row.inStock !== null ? { inStock: row.inStock } : {}) } }));
        out.updated++;
      } else if (room > 0) {
        room--;
        ops.push(db.feedProduct.upsert({ where: { externalKey: row.externalKey }, create: { ...row, source: "API" }, update: { price: row.price, listPrice: row.listPrice, currency: row.currency, lastSeenAt: row.lastSeenAt } }));
        out.added++;
      } else out.skipped++;
    }
    if (ops.length) await db.$transaction(ops);
    if (ops.length) {
      try {
        revalidatePath("/products");
      } catch {
        /* outside a Next request (tests, scripts): the page refreshes within its ISR window */
      }
    }
    log.info("live search published", { ...out });
  } catch (error) {
    log.warn("live search publish failed", { error });
    return { added: 0, updated: 0, skipped: hits.length };
  }
  return out;
}
