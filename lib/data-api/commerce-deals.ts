import { validUntilMs } from "@/lib/commerce/deal-status";
import { db } from "@/lib/db";
import { DEAL_CURRENCY, dropCandidateWhere, loadClassifiedOffers, toCurrentPrices, toPriceDrops, type CurrentPrice, type PriceDrop } from "@/lib/public/deals";
import { freshOfferWhere, priceMaxAgeMs } from "@/lib/public/offers";

/**
 * Saved deals for the Data API. Same rules as the public /deals page (one classifier, the 48-hour price window,
 * link statuses, stated promotion end), read from the database only. The page's image step (stock photo lookups)
 * is deliberately not used because it can reach the network; the pure shaping functions are reused.
 */

export type ApiDeal = {
  kind: "drop" | "price";
  productName: string;
  brandName: string | null;
  brandSlug: string | null;
  categories: string[];
  seller: string;
  sellerDomain: string | null;
  official: boolean;
  label: string;
  price: number;
  listPrice: number | null;
  listPriceLabel: string | null;
  currency: string;
  priceText: string;
  listPriceText: string | null;
  saving: number | null;
  savingPercent: number | null;
  availability: string | null;
  validUntil: string | null;
  observedAt: string;
  linkCheckedAt: string | null;
  verified: string;
  verifiedKind: "official" | "retailer";
  url: string;
};

const common = (d: PriceDrop | CurrentPrice) => ({
  productName: d.productName,
  brandName: d.brandName,
  brandSlug: d.brandSlug,
  categories: d.categories,
  seller: d.seller,
  sellerDomain: d.sellerDomain,
  official: d.official,
  label: d.label,
  price: d.price,
  currency: d.currency,
  priceText: d.priceText,
  availability: d.availability,
  observedAt: d.observedAt,
  linkCheckedAt: d.linkCheckedAt,
  verified: d.verified,
  verifiedKind: d.verifiedKind,
  url: d.url,
});

const fromDrop = (d: PriceDrop): ApiDeal => ({ kind: "drop", ...common(d), listPrice: d.listPrice, listPriceLabel: d.listPriceLabel, listPriceText: d.listPriceText, saving: d.saving, savingPercent: d.savingPercent, validUntil: d.validUntil });
const fromPrice = (p: CurrentPrice): ApiDeal => ({ kind: "price", ...common(p), listPrice: null, listPriceLabel: null, listPriceText: null, saving: null, savingPercent: null, validUntil: null });

let cache: { at: number; deals: ApiDeal[] } | null = null;
const TTL_MS = 2 * 60_000;

/** Every saved deal currently shown on /deals (price drops first, then recently verified prices). */
export async function savedDeals(now = Date.now()): Promise<ApiDeal[]> {
  if (cache && now - cache.at < TTL_MS) return cache.deals;
  const [dropItems, priceItems] = await Promise.all([
    loadClassifiedOffers({ where: dropCandidateWhere(now), take: 2000, now }),
    loadClassifiedOffers({ where: { ...freshOfferWhere(now), currency: DEAL_CURRENCY, price: { gt: 0 }, listPrice: null }, take: 1000, now }),
  ]);
  const drops = toPriceDrops(dropItems.filter((x) => x.verdict.status === "ACTIVE"), new Map());
  const prices = toCurrentPrices(priceItems.filter((x) => x.verdict.status === "VERIFIED"), new Map());
  const maxAge = priceMaxAgeMs();
  const deals = [
    ...drops.filter((d) => now - Date.parse(d.observedAt) <= maxAge && (!d.validUntil || validUntilMs(d.validUntil) >= now)).map(fromDrop),
    ...prices.filter((p) => now - Date.parse(p.observedAt) <= maxAge).map(fromPrice),
  ];
  cache = { at: now, deals };
  return deals;
}

/** Counts of saved fresh offers per enabled brand slug (offers that pass the public freshness and link rules). */
let countsCache: { at: number; value: Map<string, number> } | null = null;

export async function freshOfferCountsByBrand(now = Date.now()): Promise<Map<string, number>> {
  // Kept 2 minutes: the query reads up to 50,000 offers.
  if (countsCache && now - countsCache.at < 120_000) return countsCache.value;
  const value = await countFreshOffers(now);
  countsCache = { at: now, value };
  return value;
}

async function countFreshOffers(now: number): Promise<Map<string, number>> {
  const rows = await db.commerceOffer.findMany({ where: { ...freshOfferWhere(now), product: { brand: { enabled: true } } }, select: { product: { select: { brand: { select: { slug: true } } } } }, take: 50_000 });
  const out = new Map<string, number>();
  for (const r of rows) {
    const slug = r.product.brand?.slug;
    if (slug) out.set(slug, (out.get(slug) ?? 0) + 1);
  }
  return out;
}
