import { db } from "@/lib/db";

/**
 * Registry brands added only so the free reviewed-price check may read their pages (Owner list).
 * They are stored disabled, so every paid selection (discovery, product runs, re-checks, the weekly
 * refresh) leaves them out; this mark lets the free check alone still use them. Enabling such a brand
 * in Commerce → Sources is the admin's opt-in to crawling and removes the mark, so disabling it again
 * turns it off completely, like any other brand.
 */

const PREFIX = "reviewed-price-only-brand:";

export const markReviewedPriceOnly = (brandId: string, actor: string) => db.automationSetting.upsert({ where: { key: PREFIX + brandId }, create: { key: PREFIX + brandId, value: "1", updatedBy: actor }, update: {} });

export const clearReviewedPriceOnly = (brandId: string) => db.automationSetting.deleteMany({ where: { key: PREFIX + brandId } });

/** The brands the free check may read: every enabled one, and those added for it alone. */
export async function reviewedPriceBrands() {
  const only = await db.automationSetting.findMany({ where: { key: { startsWith: PREFIX } }, select: { key: true } });
  return db.commerceBrand.findMany({ where: { OR: [{ enabled: true }, { id: { in: only.map((r) => r.key.slice(PREFIX.length)) } }] }, orderBy: [{ enabled: "desc" }, { name: "asc" }] });
}
