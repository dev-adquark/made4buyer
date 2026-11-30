import { refreshSummary } from "@/lib/commerce/pipeline";
import { revalidateCommerce } from "@/lib/commerce/revalidate";
import { REVIEWED_LINK } from "@/lib/commerce/reviewed-identity";
import { db } from "@/lib/db";
import { exactProductImagesFor } from "@/lib/images/review-exact-image";
import { onMakerImageCdn, onOfficialImageCdn, ownerImageAllowed } from "@/lib/images/remote-patterns";
import { log } from "@/lib/log";
import { freeFetchOnly } from "@/lib/net/outbound-block";
import { fromExactImages } from "@/lib/pipeline/images";
import { onDomain } from "@/lib/commerce/urls";
import { registrableDomain } from "@/lib/products/page-extract";
import type { PriceChange } from "./check";

/**
 * After the check stored something: gives the product's published reviews the maker's own photo
 * through the existing exact-image path (never a stock or publisher photo, no provider search), then
 * rebuilds their pages. A maker photo already stored is left alone, except that an official-image row
 * (the Owner list's confirmed choice) replaces a different one: a photo can load for our server and
 * still be refused to visitors' browsers. No image row is ever deleted.
 */
export async function publishReviewedPrices(changes: PriceChange[]): Promise<void> {
  for (const c of changes) {
    if (!c.image) continue;
    const images = (await exactProductImagesFor(c.productEntityId)).filter((i) => i.kind === "official" && i.url === c.image);
    if (!images.length) continue;
    const reviews = await db.contentEntity.findMany({ where: { productEntityId: c.productEntityId, ...REVIEWED_LINK }, select: { normalizedReviewId: true } });
    for (const { normalizedReviewId } of reviews) {
      const current = await db.imageAsset.findFirst({ where: { normalizedReviewId, isPrimary: true } });
      const page = new URL(images[0].pageUrl);
      const maker = c.officialImage ? await makerDomain(c.productEntityId, images[0].pageUrl) : registrableDomain(page.hostname);
      const permitted = (u: URL) => (c.officialImage ? ownerImageAllowed(u.toString(), maker) : onDomain(u.toString(), maker) || onOfficialImageCdn(u.toString()) || onMakerImageCdn(u.toString(), maker));
      if (current?.sourceType === "OFFICIAL_SITE" && current.enrichmentStatus !== "FAILED") {
        // Replaced only by an official-image row's different photo (checked to load below).
        if (!c.officialImage || current.sourceUrl === c.image) continue;
      }
      const decision = await freeFetchOnly(permitted, () => fromExactImages(images, []));
      if (!decision) continue;
      const { issues, providerStatus, ...data } = decision;
      log.debug("maker product photo accepted", { stage: "IMAGE_ENRICHMENT", reviewId: normalizedReviewId, issues: issues.length, providerStatus });
      await db.$transaction([
        db.imageAsset.updateMany({ where: { normalizedReviewId, isPrimary: true }, data: { isPrimary: false } }),
        db.imageAsset.create({ data: { normalizedReviewId, ...data, isPrimary: true } }),
      ]);
    }
  }
  const ids = [...new Set(changes.map((c) => c.productEntityId))];
  // The stored spec facts reach the product summary before its pages are rebuilt.
  for (const id of ids) await refreshSummary(id, new Date());
  for (let i = 0; i < ids.length; i += 40) await revalidateCommerce(ids.slice(i, i + 40));
}

/** The brand's registrable domain (an official-image row's page may be on a regional domain). */
async function makerDomain(productEntityId: string, pageUrl: string): Promise<string> {
  const row = await db.commerceProduct.findFirst({ where: { productEntityId, canonicalUrl: { startsWith: pageUrl } }, select: { brand: { select: { officialDomain: true } } } });
  const domain = row?.brand?.officialDomain.toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  return registrableDomain(domain ?? new URL(pageUrl).hostname);
}
