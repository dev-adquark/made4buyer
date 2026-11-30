import { db } from "@/lib/db";
import { officialDeals, recentlyVerifiedPrices, type PriceDrop } from "./deals";
import { inferTypes, rankItems } from "./rank";

/**
 * Commerce search for /search: current verified price drops and the brands that have them.
 * Everything comes from the same data /deals shows (officialDeals(): ACTIVE drops inside the price window), so search can never
 * list an offer the deals page would hide. Nothing is invented: no match → empty lists.
 */

export const SEARCH_DEALS_MAX = 6;

/** Lower-cased query terms (2+ characters, at most 6). */
export function searchTerms(q: string): string[] {
  return q
    .toLowerCase()
    .split(/\s+/)
    .map((t) => t.replace(/[^\p{L}\p{N}.+-]/gu, ""))
    .filter((t) => t.length >= 2)
    .slice(0, 6);
}

/** A price drop matches when every term appears in its product name, brand or seller. */
export function dropMatches(d: Pick<PriceDrop, "productName" | "brandName" | "seller">, terms: string[]): boolean {
  if (!terms.length) return false;
  const hay = `${d.productName} ${d.brandName ?? ""} ${d.seller}`.toLowerCase();
  return terms.every((t) => hay.includes(t));
}

export type CommerceBrandHit = { name: string; slug: string; href: string; drops: number; prices: number };
export type CommerceSearch = { drops: PriceDrop[]; dropCount: number; brands: CommerceBrandHit[] };

const EMPTY: CommerceSearch = { drops: [], dropCount: 0, brands: [] };

/** Price drops and commerce brands matching the query (grouped, with total counts). */
export async function searchCommerce(q: string, now = Date.now()): Promise<CommerceSearch> {
  const terms = searchTerms(q);
  if (!terms.length) return EMPTY;
  const [deals, prices] = await Promise.all([officialDeals(now), recentlyVerifiedPrices(now).catch(() => [])]);
  // Ranked like every other search (lib/public/rank.ts): every term must match the drop itself.
  const drops = rankItems(q, deals.drops, (d) => ({ name: d.productName, brand: d.brandName, extra: [d.seller], types: inferTypes(d.productName, d.categories.length === 1 ? d.categories[0] : null, null, d.brandName) })).main;

  // Brands: enabled commerce brands whose name matches, listed only when they have something verified to show.
  const nameTerms = terms.filter((t) => t.length >= 2);
  const brandRows = await db.commerceBrand.findMany({
    where: { enabled: true, OR: [{ name: { contains: q.trim(), mode: "insensitive" } }, ...nameTerms.map((t) => ({ slug: { equals: t } })), ...nameTerms.filter((t) => t.length >= 3).map((t) => ({ name: { contains: t, mode: "insensitive" as const } }))] },
    select: { name: true, slug: true },
    orderBy: [{ priority: "asc" }, { name: "asc" }],
    take: 20,
  });
  const brands: CommerceBrandHit[] = [];
  for (const b of brandRows) {
    const hit = {
      name: b.name,
      slug: b.slug,
      href: `/deals?brand=${encodeURIComponent(b.slug)}`,
      drops: deals.drops.filter((d) => d.brandSlug === b.slug).length,
      prices: prices.filter((p) => p.brandSlug === b.slug).length,
    };
    if (hit.drops + hit.prices > 0) brands.push(hit);
  }
  return { drops: drops.slice(0, SEARCH_DEALS_MAX), dropCount: drops.length, brands: brands.slice(0, 6) };
}
