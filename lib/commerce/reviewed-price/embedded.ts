/**
 * Variant data a product page embeds as JSON in its own scripts, for stores whose variants are not
 * available as Shopify product JSON. Only two stated shapes are read, never free text:
 * Shopify Storefront variant nodes ({sku, title, price: {amount, currencyCode}, selectedOptions}) and
 * SKU records ({sku, priceInfo: {price, currencyCode}, specsValueRef}). Pure.
 */

export type EmbeddedVariant = {
  sku: string;
  id: string | null;
  title: string | null;
  options: Array<{ name: string; value: string }>;
  /** null: the page states no single usable price for this SKU. */
  price: number | null;
  listPrice: number | null;
  currency: string | null;
  available: boolean | null;
  image: string | null;
};

const MAX_VARIANTS = 500;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
const amount = (v: unknown) => {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d+(\.\d+)?$/.test(v) ? Number(v) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
};

function variantOf(o: Record<string, unknown>): EmbeddedVariant | null {
  const sku = str(o.sku);
  if (!sku) return null;
  const pairs = (list: unknown, name: string, value: string) =>
    (Array.isArray(list) ? list : []).filter(isObj).flatMap((x) => (str(x[value]) ? [{ name: str(x[name]) ?? "", value: str(x[value])! }] : []));
  if (isObj(o.price) && "amount" in o.price) {
    const was = isObj(o.compareAtPrice) ? amount(o.compareAtPrice.amount) : null;
    return { sku, id: str(o.id), title: str(o.title), options: pairs(o.selectedOptions, "name", "value"), price: amount(o.price.amount), listPrice: was, currency: str(o.price.currencyCode), available: typeof o.availableForSale === "boolean" ? o.availableForSale : null, image: isObj(o.image) ? str(o.image.url) : null };
  }
  if (isObj(o.priceInfo) && "price" in o.priceInfo) {
    const options = pairs(o.specsValueRef, "itemName", "itemValue");
    // A running activity price may replace the listed one: then no price is certain.
    const activity = Array.isArray(o.activityPriceList) && o.activityPriceList.length > 0;
    return { sku, id: str(o.id), title: options.map((x) => x.value).join(" / ") || null, options, price: activity ? null : amount(o.priceInfo.price), listPrice: amount(o.priceInfo.markPrice), currency: str(o.priceInfo.currencyCode), available: null, image: null };
  }
  return null;
}

/** The JSON object starting at the first "{" of a script (`{…}` or `name = {…};`), else undefined. */
function leadingJson(script: string): unknown {
  const head = /^\s*(?:(?:window\.|self\.|var |const |let )?[\w$.]+\s*=\s*)?(?=\{)/.exec(script);
  if (!head) return undefined;
  const start = head[0].length;
  let depth = 0;
  let quoted = false;
  for (let i = start; i < script.length; i++) {
    const c = script[i];
    if (quoted) {
      if (c === "\\") i++;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) {
      try {
        return JSON.parse(script.slice(start, i + 1));
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

/** One entry per SKU; records of one SKU that disagree on the price leave it without one. */
export function embeddedVariants(html: string): EmbeddedVariant[] {
  const bySku = new Map<string, EmbeddedVariant>();
  const walk = (v: unknown, depth: number) => {
    if (depth > 30 || !v || typeof v !== "object" || bySku.size >= MAX_VARIANTS) return;
    if (Array.isArray(v)) return v.forEach((x) => walk(x, depth + 1));
    const found = variantOf(v as Record<string, unknown>);
    if (found) {
      const had = bySku.get(found.sku);
      if (!had) bySku.set(found.sku, found);
      else if (had.price !== found.price || had.currency !== found.currency) bySku.set(found.sku, { ...had, price: null });
    }
    for (const x of Object.values(v)) walk(x, depth + 1);
  };
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    if (/ld\+json/i.test(m[1]) || !m[2].includes('"sku"')) continue;
    walk(leadingJson(m[2]), 0);
  }
  return [...bySku.values()];
}
