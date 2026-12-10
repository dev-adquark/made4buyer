import { displayAmount, displayCurrency, displayDate, displayPrice, displayText, displayUrl } from "@/lib/public/display";

/**
 * One price result from the owner's own price-search engine, as the site shows it. Every field is
 * validated (lib/public/display.ts): a result without a name, a positive price in a real currency
 * and a public https link is dropped, never repaired or guessed.
 */
export type PriceHit = {
  name: string;
  brand: string | null;
  seller: string;
  price: number;
  currency: string;
  priceText: string;
  /** The previous price, only when the engine states one that is above the price. */
  listPrice: number | null;
  listPriceText: string | null;
  savingPercent: number | null;
  availability: string | null;
  url: string;
  /** When the engine says the price was read (ISO); null when it states none. */
  checkedAt: string | null;
  /** The product photo (https). Every result has one: a result without an image is dropped. */
  image: string;
  /** Stated by the engine only: a rating out of 5, the number of ratings, the product category. */
  rating: number | null;
  reviews: number | null;
  category: string | null;
  /** Set by the caller, not the engine: "site" = already stored here (the daily product feed); "live" = fetched just now for this search. */
  source?: "site" | "live";
};

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => Boolean(v) && typeof v === "object" && !Array.isArray(v);

/** First present value among the candidate keys (exact key match, then one level into a nested object). */
function pick(o: Obj, keys: readonly string[]): unknown {
  for (const k of keys) if (o[k] != null && o[k] !== "") return o[k];
  return undefined;
}

const LIST_KEYS = ["results", "items", "data", "products", "offers", "hits", "prices"] as const;

/** The array of raw results inside a response body: the body itself, or the first list under a known key (also one level down, e.g. { data: { results: [...] } }). */
export function resultList(body: unknown): unknown[] {
  if (Array.isArray(body)) return body;
  if (!isObj(body)) return [];
  for (const k of LIST_KEYS) {
    const v = body[k];
    if (Array.isArray(v)) return v;
    if (isObj(v)) {
      for (const k2 of LIST_KEYS) if (Array.isArray(v[k2])) return v[k2] as unknown[];
    }
  }
  return [];
}

/** Price as a number: 29.99, "29.99", "$1,299.00" (the engine may send either). Null for anything else. */
function amount(v: unknown): number | null {
  if (typeof v === "number") return displayAmount(v);
  if (typeof v === "string") {
    const n = Number(v.replace(/[^0-9.]/g, ""));
    return Number.isFinite(n) ? displayAmount(n) : null;
  }
  if (isObj(v)) return amount(pick(v, ["amount", "value", "price"]));
  return null;
}

function boundedNumber(v: unknown, min: number, max: number): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\s*\d+(\.\d+)?\s*$/.test(v) ? Number(v) : NaN;
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
}

const SYMBOL_CURRENCY: Record<string, string> = { $: "USD", "€": "EUR", "£": "GBP" };

function currencyOf(item: Obj, rawPrice: unknown): string | null {
  const explicit = displayCurrency(pick(item, ["currency", "currencyCode", "currency_code", "priceCurrency"]));
  if (explicit) return explicit;
  if (isObj(rawPrice)) {
    const nested = displayCurrency(pick(rawPrice, ["currency", "currencyCode", "currency_code"]));
    if (nested) return nested;
  }
  // "$29.99" states its currency; a bare number does not (then the hit is dropped).
  if (typeof rawPrice === "string") {
    const sym = rawPrice.trim().charAt(0);
    if (SYMBOL_CURRENCY[sym]) return SYMBOL_CURRENCY[sym];
  }
  return null;
}

/** The seller named by the engine, else the link's host without "www." (a result always says where it is sold). */
/** A seller name without marketplace promotion ("..::Fast Shipping::..", "[Serial Recorded]") and at most 40 characters. */
export function tidySeller(name: string): string {
  const cut = name.split(/\s*\.{2,}\s*:{1,}|\s+::|\s*\[[^\]]*\]/)[0].trim() || name.trim();
  return cut.length > 40 ? `${cut.slice(0, 39).trimEnd()}…` : cut;
}

function sellerOf(item: Obj, url: string): string | null {
  const named = pick(item, ["seller", "store", "merchant", "retailer", "shop", "vendor", "source_name"]);
  const text = displayText(isObj(named) ? pick(named, ["name", "title"]) : named);
  if (text) return tidySeller(text);
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

/** One raw result → a PriceHit, or null when it cannot be shown truthfully. */
export function normalizePriceHit(raw: unknown, now = Date.now(), maxAgeMs?: number, requireImage = true): PriceHit | null {
  if (!isObj(raw)) return null;
  const name = displayText(pick(raw, ["name", "title", "productName", "product_name", "product"]));
  const url = displayUrl(pick(raw, ["url", "link", "productUrl", "product_url", "offerUrl", "offer_url"]));
  const rawPrice = pick(raw, ["price", "currentPrice", "current_price", "salePrice", "sale_price", "amount"]);
  const price = amount(rawPrice);
  const currency = currencyOf(raw, rawPrice);
  if (!name || !url || price === null || !currency || !url.startsWith("https://")) return null;
  // A product always has its photo: no image (or a non-https one), no result.
  const image = displayUrl(pick(raw, ["image", "imageUrl", "image_url", "thumbnail", "thumbnailUrl", "thumbnail_url", "img", "photo", "picture"]));
  if (requireImage && (!image || !image.startsWith("https://"))) return null;
  const priceText = displayPrice(price, currency);
  const seller = sellerOf(raw, url);
  if (!priceText || !seller) return null;
  // A stated time must be within the price window; no stated time is shown without any "checked" claim.
  const checked = displayDate(pick(raw, ["checkedAt", "checked_at", "updatedAt", "updated_at", "observedAt", "observed_at", "lastChecked", "last_checked", "lastSeen", "last_seen"]));
  if (checked && maxAgeMs !== undefined && now - checked.getTime() > maxAgeMs) return null;
  const rawList = pick(raw, ["listPrice", "list_price", "originalPrice", "original_price", "regularPrice", "regular_price", "wasPrice", "was_price", "compareAtPrice", "compare_at_price"]);
  const list = amount(rawList);
  const listPrice = list !== null && list > price ? list : null;
  const brandValue = pick(raw, ["brand", "manufacturer"]);
  return {
    name,
    brand: displayText(isObj(brandValue) ? pick(brandValue, ["name", "title"]) : brandValue),
    seller,
    price,
    currency,
    priceText,
    listPrice,
    listPriceText: listPrice !== null ? displayPrice(listPrice, currency) : null,
    savingPercent: listPrice !== null ? Math.floor(((listPrice - price) / listPrice) * 100) : null,
    availability: displayText(pick(raw, ["availability", "stock", "stockStatus", "stock_status"])),
    url,
    checkedAt: checked?.toISOString() ?? null,
    image: image ?? "",
    rating: boundedNumber(pick(raw, ["rating", "stars", "averageRating", "average_rating"]), 0, 5),
    reviews: boundedNumber(pick(raw, ["reviews", "reviewCount", "review_count", "ratingCount", "rating_count"]), 0, 100_000_000),
    category: displayText(pick(raw, ["category", "categoryName", "category_name"]))?.slice(0, 100) ?? null,
  };
}

/** A response body → the valid, de-duplicated results in the engine's own order (relevance is the engine's call), at most `max`. */
export function normalizePriceResults(body: unknown, opts: { now?: number; maxAgeMs?: number; max?: number; requireImage?: boolean } = {}): PriceHit[] {
  const out: PriceHit[] = [];
  const seen = new Set<string>();
  for (const raw of resultList(body)) {
    const hit = normalizePriceHit(raw, opts.now ?? Date.now(), opts.maxAgeMs, opts.requireImage ?? true);
    if (!hit) continue;
    const key = `${hit.url}|${hit.price}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(hit);
    if (out.length >= (opts.max ?? 12)) break;
  }
  return out;
}
