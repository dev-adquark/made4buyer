import type { Prisma } from "@prisma/client";
import { onOfficialDomain } from "@/lib/commerce/deal-status";
import { db } from "@/lib/db";
import { freshOfferWhere } from "@/lib/public/offers";
import { publicImageCredit } from "./public-image-rule";
import { dealCardImage, type DealCardImage, type InternalImage } from "./deal-card-image";

/**
 * Server side of deal-card images (lib/images/deal-card-image.ts holds the pure priority chain):
 * reads what is stored (no network) and resolves each product's card image.
 */

const PRODUCT_SELECT = {
  id: true,
  name: true,
  canonicalUrl: true,
  data: true,
  identityStatus: true,
  productEntityId: true,
  brand: { select: { officialDomain: true, officialStoreUrl: true, categories: true } },
} as const satisfies Prisma.CommerceProductSelect;
type ProductRow = Prisma.CommerceProductGetPayload<{ select: typeof PRODUCT_SELECT }>;

type Context = { official: Map<string, { canonicalUrl: string; data: unknown; brand: { officialDomain: string } | null }>; internal: Map<string, InternalImage> };

/** Official-domain counterparts and published-review images for the given product entities. */
async function contextFor(entityIds: string[]): Promise<Context> {
  const official: Context["official"] = new Map();
  const internal: Context["internal"] = new Map();
  if (!entityIds.length) return { official, internal };
  const [officialRows, links] = await Promise.all([
    db.commerceProduct.findMany({
      where: { productEntityId: { in: entityIds }, identityStatus: "MATCHED" },
      select: { productEntityId: true, canonicalUrl: true, data: true, brand: { select: { name: true, officialDomain: true, officialStoreUrl: true } } },
      orderBy: { observedAt: "desc" },
    }),
    db.contentEntity.findMany({
      where: { role: "PRIMARY", productEntityId: { in: entityIds }, review: { status: "PUBLISHED" } },
      orderBy: { createdAt: "asc" },
      select: { productEntityId: true, review: { select: { images: { where: { isPrimary: true }, take: 1, select: { sourceType: true, sourceUrl: true, cdnUrl: true, imageType: true, matchConfidence: true, licenseState: true, enrichmentStatus: true, attribution: true, attributionUrl: true, sourcePageUrl: true } } } } },
    }),
  ]);
  for (const p of officialRows) {
    if (!p.productEntityId || official.has(p.productEntityId) || !p.brand || !onOfficialDomain(p.canonicalUrl, p.brand)) continue;
    official.set(p.productEntityId, { canonicalUrl: p.canonicalUrl, data: p.data, brand: { officialDomain: p.brand.officialDomain } });
  }
  for (const l of links) {
    const a = l.review.images[0];
    const url = a ? (a.cdnUrl ?? a.sourceUrl) : null;
    if (!a || !url || internal.has(l.productEntityId)) continue;
    internal.set(l.productEntityId, { url, imageType: a.imageType, matchConfidence: a.matchConfidence, licenseState: a.licenseState, enrichmentStatus: a.enrichmentStatus, sourceType: a.sourceType, ...publicImageCredit(a), sourcePageUrl: a.sourcePageUrl });
  }
  return { official, internal };
}

function resolve(p: ProductRow, ctx: Context): DealCardImage {
  return dealCardImage({
    product: { id: p.id, name: p.name, canonicalUrl: p.canonicalUrl, data: p.data, identityStatus: p.identityStatus, brand: p.brand ? { officialDomain: p.brand.officialDomain } : null },
    official: p.productEntityId ? (ctx.official.get(p.productEntityId) ?? null) : null,
    internal: p.productEntityId ? (ctx.internal.get(p.productEntityId) ?? null) : null,
    categories: p.brand?.categories ?? [],
  });
}

/** Card image per CommerceProduct id (request path: stored data only, no network). */
export async function loadDealCardImages(productIds: string[]): Promise<Map<string, DealCardImage>> {
  const ids = [...new Set(productIds)];
  const out = new Map<string, DealCardImage>();
  if (!ids.length) return out;
  const rows = await db.commerceProduct.findMany({ where: { id: { in: ids } }, select: PRODUCT_SELECT });
  const ctx = await contextFor([...new Set(rows.map((r) => r.productEntityId).filter((x): x is string => Boolean(x)))]);
  for (const r of rows) out.set(r.id, resolve(r, ctx));
  return out;
}

/** Live products: those with a fresh offer (the ones /deals and the home rails can show). */
async function liveProducts(now: number, take = 600): Promise<ProductRow[]> {
  const offers = await db.commerceOffer.findMany({ where: freshOfferWhere(now), select: { productId: true }, distinct: ["productId"], orderBy: { observedAt: "desc" }, take });
  if (!offers.length) return [];
  return db.commerceProduct.findMany({ where: { id: { in: offers.map((o) => o.productId) } }, select: PRODUCT_SELECT });
}

export { liveProducts as liveCommerceProducts, resolve as resolveDealCardImage, contextFor as dealCardImageContext, PRODUCT_SELECT as DEAL_CARD_PRODUCT_SELECT };
export type { ProductRow as DealCardProductRow };
