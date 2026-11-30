import { db } from "@/lib/db";
import { categoryPhotoFits, publicImageUrl, relevantImage } from "@/lib/pipeline/images";
import { cachedCategoryPhotosForCheck } from "@/lib/public/category-images";
import { officialDeals, recentlyVerifiedPrices } from "@/lib/public/deals";
import { priceMaxAgeMs } from "@/lib/public/offers";
import { CATEGORIES } from "@/lib/taxonomy/definitions";
import type { DealCardImage } from "./deal-card-image";
import { INTEGRITY_PREFIX, NOT_EXACT_REASON } from "./integrity";
import { PRODUCT_IMAGE_TYPES } from "./provenance";

/**
 * Admin → Images "Image slots": every image slot the public design gives, per entity, in the same
 * buckets as the production audit (scratchpad audit.ts):
 *
 *   exactOfficial     the brand's own photo of the exact product (deal cards)
 *   retailer          a retailer page's own photo of the exact, identity-matched product (deal cards)
 *   internal          our verified exact-product ImageAsset (Commons / licensed source photo)
 *   pexels            a labelled topic photo on an editorial page, or a category feature's photo
 *   categoryFallback  the category photo standing in on an editorial page, a deal card without a photo,
 *                     or the typographic fallback of a category feature without its photo
 *   missing           a slot showing our "Image unavailable" placeholder, or nothing at all
 *
 * `placeholderSvg` counts every public slot that renders our placeholder graphic (no matching photo exists).
 *   broken            the image-integrity job found the image no longer loads (the slot already shows the next fallback)
 *   mismatched        an image found not to be this product's (Commons group shot, stock photo off-topic, a stored card photo of another product / type)
 */

export type SlotBuckets = { required: number; exactOfficial: number; retailer: number; internal: number; pexels: number; categoryFallback: number; missing: number; broken: number; mismatched: number };
export type SlotCounts = { reviews: SlotBuckets; deals: SlotBuckets; categoryFeatures: SlotBuckets; total: SlotBuckets; placeholderSvg: number };

const isSvgPlaceholder = (src: string | null | undefined) => !src || src.startsWith("/placeholders/");

export const emptyBuckets = (): SlotBuckets => ({ required: 0, exactOfficial: 0, retailer: 0, internal: 0, pexels: 0, categoryFallback: 0, missing: 0, broken: 0, mismatched: 0 });

/** Pure: one deal-card image → its bucket. */
export function dealBucket(img: DealCardImage | null | undefined): keyof SlotBuckets {
  if (!img || isSvgPlaceholder(img.src)) return "missing";
  switch (img.kind) {
    case "official":
      return "exactOfficial";
    case "retailer":
      return "retailer";
    case "internal":
      return "internal";
    default:
      return "categoryFallback";
  }
}

/** Pure: a review card's shown image → its bucket (what /review cards render; `categoryPhoto`: the category's photo exists to stand in). */
export function reviewBucket(shown: { url: string; isFallback: boolean }, asset: { sourceType: string; imageType: string | null } | null, categoryPhoto = false): keyof SlotBuckets {
  if (shown.isFallback || shown.url.startsWith("/placeholders/")) return categoryPhoto ? "categoryFallback" : "missing";
  if (asset?.sourceType === "ENRICHMENT_SERVICE") return "pexels";
  if (asset?.imageType && PRODUCT_IMAGE_TYPES.has(asset.imageType)) return asset.imageType === "official-product" ? "exactOfficial" : asset.imageType === "retailer-product" ? "retailer" : "internal";
  return "internal";
}

function add(t: SlotBuckets, b: SlotBuckets) {
  for (const k of Object.keys(t) as Array<keyof SlotBuckets>) t[k] += b[k];
}

export async function loadImageSlotCounts(now = Date.now()): Promise<SlotCounts> {
  const reviews = emptyBuckets();
  let placeholderSvg = 0;
  const photos = await cachedCategoryPhotosForCheck(CATEGORIES.map((c) => c.slug));
  const rows = await db.normalizedReview.findMany({
    where: { status: "PUBLISHED" },
    select: { productName: true, canonicalTitle: true, categorySlug: true, subcategorySlug: true, kind: true, contentEntities: { where: { role: "PRIMARY" }, select: { id: true }, take: 1 }, images: { where: { isPrimary: true }, take: 1, select: { sourceType: true, sourceUrl: true, cdnUrl: true, licenseState: true, enrichmentStatus: true, failureReason: true, imageType: true, altText: true, subject: true } } },
  });
  for (const r of rows) {
    reviews.required++;
    const a = r.images[0] ?? null;
    const single = r.kind === "REVIEW" || r.contentEntities.length > 0;
    const context = { productName: r.productName, title: r.canonicalTitle, categorySlug: r.categorySlug, subcategorySlug: r.subcategorySlug, singleProduct: single };
    const asset = relevantImage(a, context);
    // The pages' own rule: a category photo stands in on editorial pages only, when on topic.
    const photo = r.categorySlug ? photos[r.categorySlug] : null;
    const stands = Boolean(photo && categoryPhotoFits(photo.alt, context));
    const bucket = reviewBucket(publicImageUrl(asset, r.categorySlug), asset, stands);
    reviews[bucket]++;
    if (bucket === "missing") placeholderSvg++;
    if (a && a.enrichmentStatus === "FAILED" && (a.failureReason ?? "").startsWith(NOT_EXACT_REASON)) reviews.mismatched++;
    else if (a && a.enrichmentStatus === "FAILED" && (a.failureReason ?? "").startsWith(INTEGRITY_PREFIX)) reviews.broken++;
    else if (a && !asset) reviews.mismatched++; // a stored stock photo today's rule hides
  }

  const deals = emptyBuckets();
  const [od, prices] = await Promise.all([officialDeals(now).catch(() => ({ drops: [], codes: [], checkedAt: null })), recentlyVerifiedPrices(now).catch(() => [])]);
  for (const d of [...od.drops, ...prices]) {
    deals.required++;
    const bucket = dealBucket(d.image);
    deals[bucket]++;
    if (bucket === "missing") placeholderSvg++;
  }
  // Broken among live commerce products (their cards already show the next fallback).
  const [{ broken }] = await db.$queryRaw<Array<{ broken: number }>>`
    SELECT COUNT(*)::int AS broken FROM "commerce_products" p
    WHERE jsonb_typeof(p."data") = 'object' AND jsonb_exists(p."data", 'brokenImages') AND p."data"->'brokenImages' <> '{}'::jsonb
      AND EXISTS (SELECT 1 FROM "commerce_offers" o WHERE o."productId" = p.id AND o."observedAt" > ${new Date(now - priceMaxAgeMs())})`;
  deals.broken = broken;

  const categoryFeatures = emptyBuckets();
  const known = Object.keys(photos).length > 0;
  for (const c of CATEGORIES) {
    categoryFeatures.required++;
    // A category photo is the intended content of a category feature; without one the panel shows its category fallback.
    if (known && photos[c.slug]) categoryFeatures.pexels++;
    else categoryFeatures.categoryFallback++;
  }

  const total = emptyBuckets();
  add(total, reviews);
  add(total, deals);
  add(total, categoryFeatures);
  return { reviews, deals, categoryFeatures, total, placeholderSvg };
}
