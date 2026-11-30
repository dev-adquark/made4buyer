/**
 * Render-time image rules for public pages (pure; stored rows are never changed or deleted here).
 *
 *   A single product (its review, product and deal cards, compare slot) shows only a verified photo of
 *   that exact product (the maker's, an identity-matched retailer's, a Wikimedia Commons photo, a
 *   licensed source image), else our "Image unavailable" placeholder. Never a stock photo.
 *   Guides and other editorial articles may also show a stored stock photo, labelled and credited, when
 *   its own description matches the article's topic (lib/pipeline/images.ts relevantImage).
 */

export type RuleAsset = { sourceType: string; subject?: string | null; licenseState?: string | null; sourceUrl?: string | null; cdnUrl?: string | null };

/** Stock-photo libraries: a file served by one never shows a particular product. */
const STOCK_HOSTS = "(?:pexels|unsplash|pixabay|shutterstock|istockphoto|gettyimages|freepik|dreamstime|123rf|depositphotos|alamy|stocksnap|rawpixel|vecteezy|freeimages|picsum|loremflickr)\\.(?:com|net|io|photos)|stock\\.adobe\\.com|ftcdn\\.net";
const STOCK_URL = new RegExp(`^https?://(?:[^/?#]+\\.)?(?:${STOCK_HOSTS})(?:[/:?#]|$)`, "i");

/** A stock photo: anything a photo search service supplied, or a file on a stock library whatever supplied it. */
export function isStockPhoto(a: RuleAsset): boolean {
  return a.sourceType === "ENRICHMENT_SERVICE" || [a.sourceUrl, a.cdnUrl].some((u) => Boolean(u && STOCK_URL.test(u)));
}

/**
 * The picture of a small thumbnail that has no room for the "Representative photo" label (search
 * suggestions, menu): a stock photo, also one behind an image optimiser URL, gives way to the
 * neutral placeholder.
 */
export function thumbSrc(url: string): string {
  let plain = url;
  try {
    plain = decodeURIComponent(url);
  } catch {
    /* not percent-encoded */
  }
  return plain.split(/(?=https?:\/\/)/i).some((part) => STOCK_URL.test(part)) ? "/placeholders/general.svg" : url;
}

/** Whether a stored image may stand for one product: never a stock or illustrative photo. */
export function mayShowForProduct(a: RuleAsset): boolean {
  return !isStockPhoto(a) && a.subject !== "ILLUSTRATIVE";
}

/** Content about specific products (a missing kind is a review). */
export function isProductPageKind(kind: string | null | undefined): boolean {
  return !kind || kind === "REVIEW" || kind === "COMPARISON";
}

export function isVerifiedProductImage(asset: RuleAsset | null | undefined): boolean {
  if (!asset || asset.subject === "ILLUSTRATIVE" || isStockPhoto(asset)) return false;
  if (asset.sourceType === "OFFICIAL_SITE" || asset.sourceType === "RETAILER_SITE" || asset.sourceType === "WIKIMEDIA_COMMONS") return true;
  return asset.sourceType === "CONTENT_API" && asset.subject === "PRODUCT" && asset.licenseState !== "UNVERIFIED";
}

/** Alt text of the placeholder on a product page: says what is missing, never that it shows the product. */
export function noProductPhotoAlt(productName: string, categoryLabel?: string | null): string {
  return `No verified photo of ${productName}; ${categoryLabel ? `${categoryLabel} ` : ""}placeholder graphic`;
}

/**
 * The credit shown under a stored image. Maker and retailer product photos get a neutral credit with
 * no third-party site name or link (also for rows stored with one). Licence-required credits
 * (Pexels, Commons / CC, licensed source images) are shown as stored.
 */
export function publicImageCredit(asset: { sourceType: string; attribution?: string | null; attributionUrl?: string | null }): { attribution: string | null; attributionUrl: string | null } {
  if (asset.sourceType === "OFFICIAL_SITE") return { attribution: OFFICIAL_CREDIT, attributionUrl: null };
  if (asset.sourceType === "RETAILER_SITE") return { attribution: RETAILER_CREDIT, attributionUrl: null };
  return { attribution: asset.attribution ?? null, attributionUrl: asset.attributionUrl ?? null };
}

export const OFFICIAL_CREDIT = "Image: official maker image";
export const RETAILER_CREDIT = "Image: retailer product photo";
