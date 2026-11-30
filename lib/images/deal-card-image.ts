import { placeholderPath } from "@/lib/pipeline/images";
import { dealImage, retailerDealImage, type DealImageProduct } from "./deal-image";
import { commonsPhotoOfAnotherProduct } from "./commons-search";
import { isStockPhoto } from "./public-image-rule";
import { LOW_CONFIDENCE, PRODUCT_IMAGE_TYPES } from "./provenance";

/**
 * The image on a deal / price card: a verified photo of this exact product, by this priority, else our
 * "Image unavailable" placeholder. Never a stock, category or other product's photo.
 *
 *   1. official   the brand's own product page's photo of this exact product/variant (lib/images/deal-image.ts),
 *                 or, for a retailer page, the official page of the same identity-matched product
 *   2. retailer   the retailer page's own photo of this exact (identity-matched) product, on its own domain
 *   3. internal   the verified exact-product ImageAsset of the published review of the same product
 *   4. category   the placeholder
 *
 * Pure and network-free: the request path only reads what the jobs stored.
 */

export type DealCardImageKind = "official" | "retailer" | "internal" | "category";

export type DealCardImage = {
  src: string;
  alt: string;
  kind: DealCardImageKind;
  /** Shows the exact product (every kind but the placeholder). */
  exact: boolean;
  /** Always null: a card never shows a photo that needs a note. */
  caption: null;
  /** Provenance: where the image comes from. */
  source: string;
  sourceUrl: string | null;
  query: null;
  attribution: string | null;
  attributionUrl: string | null;
  confidence: number;
  width: number;
  height: number;
};

export type CardImageProduct = DealImageProduct & {
  id: string;
  name: string;
  identityStatus?: string | null;
};

export type InternalImage = { url: string; imageType: string | null; matchConfidence: number | null; licenseState: string; enrichmentStatus: string; sourceType: string; attribution?: string | null; attributionUrl?: string | null; sourcePageUrl?: string | null };

export type DealCardImageInput = {
  product: CardImageProduct;
  /** For a retailer page: the official-domain CommerceProduct of the same identity-matched product. */
  official?: DealImageProduct | null;
  /** The primary image of the published review of the same product (when there is one). */
  internal?: InternalImage | null;
  /** The brand's categories (taxonomy slugs): the first names the placeholder. */
  categories: string[];
};

/** How sure an official / retailer page photo is of the exact product, by where on the page it was read. */
export function exactConfidence(source: string): number {
  return source === "shopify-variant" || source === "shopify-product" ? 1 : source === "json-ld" ? 0.95 : 0.9;
}

/** The internal image qualifies only when it is a verified, confident photo of the exact product. */
function internalExact(i: InternalImage | null | undefined): InternalImage | null {
  if (!i || !/^https:\/\//.test(i.url) || isStockPhoto({ sourceType: i.sourceType, sourceUrl: i.url })) return null;
  if (!i.imageType || !PRODUCT_IMAGE_TYPES.has(i.imageType)) return null;
  if (i.enrichmentStatus === "FAILED" || i.licenseState !== "VERIFIED" || i.sourceType === "PLACEHOLDER") return null;
  return i.matchConfidence != null && i.matchConfidence >= LOW_CONFIDENCE ? i : null;
}

export function dealCardImage(input: DealCardImageInput): DealCardImage {
  const { product } = input;
  const base = { query: null, attribution: null, attributionUrl: null, width: 300, height: 200 };

  // 1. The brand's own page: this product's page, or (retailer page) the official page of the same matched product.
  const own = dealImage(product);
  if (own) return { ...base, src: own.src, alt: own.alt ?? product.name, kind: "official", exact: true, caption: null, source: `official:${own.source}`, sourceUrl: product.canonicalUrl, confidence: exactConfidence(own.source), width: own.width ?? 300, height: own.height ?? 200 };
  if (product.identityStatus === "MATCHED" && input.official) {
    const off = dealImage(input.official);
    if (off) return { ...base, src: off.src, alt: off.alt ?? product.name, kind: "official", exact: true, caption: null, source: `official:${off.source}`, sourceUrl: input.official.canonicalUrl, confidence: exactConfidence(off.source) * 0.95, width: off.width ?? 300, height: off.height ?? 200 };
  }
  // 2. The retailer page's own photo of the exact product.
  const ret = retailerDealImage(product);
  if (ret) return { ...base, src: ret.src, alt: ret.alt ?? product.name, kind: "retailer", exact: true, caption: null, source: `retailer:${ret.source}`, sourceUrl: product.canonicalUrl, confidence: exactConfidence(ret.source) * 0.9, width: ret.width ?? 300, height: ret.height ?? 200 };
  // 3. Our own verified photo of the exact product (the published review's hero).
  const internal = internalExact(input.internal);
  if (internal && !commonsPhotoOfAnotherProduct(internal.url, product.name)) return { ...base, src: internal.url, alt: product.name, kind: "internal", exact: true, caption: null, source: `image-asset:${internal.imageType}`, sourceUrl: internal.sourcePageUrl ?? null, attribution: internal.attribution ?? null, attributionUrl: internal.attributionUrl ?? null, confidence: internal.matchConfidence ?? LOW_CONFIDENCE };
  return categoryCardImage(input.categories[0]);
}

/** Our "Image unavailable" placeholder (no verified photo of the product). */
export function categoryCardImage(categorySlug: string | null | undefined): DealCardImage {
  return { src: placeholderPath(categorySlug), alt: "", kind: "category", exact: false, caption: null, source: "category-placeholder", sourceUrl: null, query: null, attribution: null, attributionUrl: null, confidence: 0, width: 1200, height: 675 };
}
