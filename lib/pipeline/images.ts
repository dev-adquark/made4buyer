import type { EnrichmentStatus, ImageSourceType, LicenseState } from "@prisma/client";
import { config } from "@/lib/config";
import { guardedApiCall, onceInInvocation, serial } from "@/lib/ops/api-guard";
import { safeFetch } from "@/lib/net/safe-fetch";
import { CATEGORY_BY_SLUG } from "@/lib/taxonomy/definitions";
import type { ImageType } from "@/lib/images/provenance";
import { isCommonsFileUrl, isFreeLicence, type CommonsImage } from "@/lib/products/commons-image";
import { findPexelsImage, type PexelsSearchResult, type PexelsSearchStatus } from "./pexels";
import { productTypeTopic } from "@/lib/images/product-type";
import { isStockPhoto, mayShowForProduct, OFFICIAL_CREDIT, RETAILER_CREDIT, type RuleAsset } from "@/lib/images/public-image-rule";
import { imageTopic, photoMatchesTopic, type ImageTopic } from "./image-topics";
import { commonsFileTitle, commonsPhotoOfAnotherProduct, searchCommonsProductPhoto } from "@/lib/images/commons-search";

/**
 * Stage IMAGE_ENRICHMENT. Never blocks publishing. A wrong image is worse than no image.
 *
 * Single-product content (a REVIEW, or anything with a PRIMARY product link) shows only a verified
 * photo of that exact product, else our "Image unavailable" placeholder. Never a stock photo:
 *   (1) the brand's own photo of the exact product, from its official product page (an identity-matched
 *       CommerceProduct; lib/images/review-exact-image.ts), then an identity-matched retailer page's photo,
 *   (2) a licensed photo of the exact product (Wikimedia Commons via a Wikidata "image" fact,
 *       identity-matched; see lib/products/commons-image.ts),
 *   (3) the review source's own image when explicitly licensed (Content API),
 *   (4) a Commons photo whose file title names this exact product,
 *   (5) the placeholder.
 * Editorial content (guides, comparisons, buying guides, AI articles):
 *   (1) the source's licensed image, (2) a representative topic photo whose own description is about
 *   the topic (Pexels), labelled "Representative photo", (3) the placeholder.
 *
 * License safety is only VERIFIED when explicitly established (payload flag, operator-level
 * CONTENT_API_IMAGES_LICENSED, the Pexels License, or a free Commons licence); a license string
 * from a provider (or a brand's own product photo, shown linked to its official page) is
 * PROVIDER_ASSERTED. Every decision records its provenance (imageType, matchBasis).
 */

export type ImageDecision = {
  sourceType: ImageSourceType;
  sourceUrl?: string;
  cdnUrl?: string;
  contentType?: string;
  width?: number;
  height?: number;
  licenseState: LicenseState;
  license?: string;
  attribution?: string;
  attributionUrl?: string;
  enrichmentStatus: EnrichmentStatus;
  isFallback: boolean;
  failureReason?: string;
  subject?: "PRODUCT" | "ILLUSTRATIVE";
  providerPhotoId?: string;
  searchQuery?: string;
  altText?: string;
  photographerUrl?: string;
  verifiedAt?: Date;
  /** Provenance: what the image shows and how we know (lib/images/provenance.ts). */
  imageType: ImageType;
  /** How sure we are the image shows the content's product (0..1); omitted for category images. */
  matchConfidence?: number;
  /** The page describing the image (e.g. its Commons file page, the official product page). */
  sourcePageUrl?: string;
  /** How the image was matched to the product (e.g. "commerce-product:shopify-variant", "pexels:reused-on-topic"). */
  matchBasis?: string;
  /** Provider status when the provider stopped us (rate limit, auth): the caller should pause. */
  providerStatus?: PexelsSearchStatus;
  issues: Array<{ code: "IMAGE_ENRICHMENT_FAILED" | "LICENSE_UNVERIFIED"; message: string }>;
};

export const PLACEHOLDER_SIZE = { width: 1200, height: 675 };

export function placeholderPath(categorySlug?: string | null): string {
  return `/placeholders/${categorySlug && CATEGORY_BY_SLUG.has(categorySlug) ? categorySlug : "general"}.svg`;
}

export function cdnUrlFor(sourceUrl: string): string | undefined {
  const template = config.images.cdnTemplate();
  if (!template) return undefined;
  return template.includes("{url}") ? template.replace("{url}", encodeURIComponent(sourceUrl)) : `${template.replace(/\/+$/, "")}/${encodeURIComponent(sourceUrl)}`;
}

export async function probeImage(url: string): Promise<{ ok: true; contentType: string } | { ok: false; reason: string }> {
  const opts = { timeoutMs: config.images.timeoutMs(), maxRedirects: 3, standardPortsOnly: true, headers: { Accept: "image/*" } };
  let res = await safeFetch(url, { ...opts, method: "HEAD" });
  if (!res.error && [403, 405, 501].includes(res.status)) res = await safeFetch(url, { ...opts, method: "GET", headers: { ...opts.headers, Range: "bytes=0-0" } });
  if (res.error) return { ok: false, reason: `${res.error.kind}: ${res.error.message}` };
  if (res.status !== 200 && res.status !== 206) return { ok: false, reason: `image URL returned HTTP ${res.status}` };
  const contentType = (res.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
  if (!contentType.startsWith("image/")) return { ok: false, reason: `unexpected content-type "${contentType || "none"}"` };
  if (contentType === "image/svg+xml") return { ok: false, reason: "remote SVG images are not accepted" };
  return { ok: true, contentType };
}

export type ImageInput = {
  imageUrl?: string;
  imageLicense?: string;
  imageAttribution?: string;
  imageLicenseVerified?: boolean;
  productName: string;
  brand?: string | null;
  categorySlug?: string | null;
  subcategorySlug?: string | null;
  title?: string;
  /** Content kind: only a single-product REVIEW may get a "product" photo. */
  kind?: string | null;
  /**
   * The content is about one product (a REVIEW, or it has a PRIMARY product link). Defaults to
   * true unless `kind` names editorial content. Single-product content never gets a stock photo.
   */
  singleProduct?: boolean;
  /** Validated, licensed photos of the exact product, best first (lib/products/commons-image.ts). */
  productImages?: CommonsImage[];
  /** Exact photos of the product from its official / identity-matched retailer page, best first (lib/images/review-exact-image.ts). */
  exactImages?: ExactProductImage[];
  /** Provider photo ids already used by other reviews (avoided where an alternative exists). */
  excludePhotoIds?: Set<string>;
  /** How many articles use each provider photo (the least-used on-topic photo is reused when the pool is exhausted). */
  photoUsage?: Map<string, number>;
  /** Provider photos stored as some product's own photo: never reused for another article. */
  neverReusePhotoIds?: Set<string>;
  /** Per-run search cache shared across reviews. */
  searchCache?: Map<string, PexelsSearchResult>;
};

/** An exact photo of the product from its official product page or an identity-matched retailer page. */
export type ExactProductImage = {
  url: string;
  kind: "official" | "retailer";
  /** The product page the photo was read from. */
  pageUrl: string;
  /** e.g. "commerce-product:shopify-variant". */
  basis: string;
  confidence: number;
  alt?: string | null;
  width?: number;
  height?: number;
  /** Who publishes the page (brand or retailer name), for the credit line. */
  publisher?: string | null;
};

type ServiceImage = {
  url: string;
  license?: string;
  attribution?: string;
  attributionUrl?: string;
  licenseVerified?: boolean;
  width?: number;
  height?: number;
  source?: string;
  subject?: "PRODUCT" | "ILLUSTRATIVE";
  providerPhotoId?: string;
  searchQuery?: string;
  altText?: string;
  photographerUrl?: string;
  reused?: boolean;
};

async function fromService(input: ImageInput, topic?: ImageTopic): Promise<{ image?: ServiceImage; reason?: string; providerStatus?: PexelsSearchStatus }> {
  if (config.images.pexelsKey()) {
    const p = await findPexelsImage(
      // The lookup is always for an ILLUSTRATIVE topic photo of editorial content, never a "product" photo.
      { productName: input.productName, brand: input.brand, title: input.title, categorySlug: input.categorySlug, subcategorySlug: input.subcategorySlug, kind: topic ? "PRODUCT_TYPE" : input.kind && input.kind !== "REVIEW" ? input.kind : "BUYING_GUIDE" },
      { exclude: input.excludePhotoIds, cache: input.searchCache, topic, usage: input.photoUsage, never: input.neverReusePhotoIds },
    );
    // Every photo served by the Pexels API is covered by the Pexels License.
    if (p.image) {
      const { alt, ...rest } = p.image;
      return { image: { ...rest, altText: alt, licenseVerified: true, source: "pexels" } };
    }
    const stopped = p.status === "RATE_LIMITED" || p.status === "AUTH_FAILED" ? p.status : undefined;
    if (!config.images.enrichmentUrl() || stopped) return { reason: p.reason, providerStatus: stopped };
  }
  const base = config.images.enrichmentUrl();
  if (!base) return { reason: "IMAGE_ENRICHMENT_URL not configured (BLOCKED_BY_ENVIRONMENT)" };
  let endpoint: URL;
  try {
    endpoint = new URL(base);
  } catch {
    return { reason: "IMAGE_ENRICHMENT_URL is invalid" };
  }
  endpoint.searchParams.set("q", input.productName);
  if (input.brand) endpoint.searchParams.set("brand", input.brand);
  if (input.categorySlug) endpoint.searchParams.set("category", input.categorySlug);
  const headers: Record<string, string> = { Accept: "application/json" };
  const key = config.images.enrichmentKey();
  if (key) headers.Authorization = `Bearer ${key}`;
  const target = endpoint.toString();
  const guarded = await onceInInvocation(`image-service:${target}`, () =>
    serial("image-service", () => guardedApiCall({ api: "image-service", unit: `lookup:${input.productName}`, trigger: "images", skipDbCheck: true, call: () => safeFetch(target, { headers, timeoutMs: config.images.timeoutMs(), maxRedirects: 2, readBody: true, maxBytes: 1_000_000 }) })),
  );
  if (guarded.status !== "OK") return { reason: `image service not called: ${guarded.code}` };
  const res = guarded.value;
  if (!res.ok) return { reason: `image service ${res.error ? res.error.kind : `HTTP ${res.status}`}` };
  try {
    const d = JSON.parse(res.body ?? "") as Record<string, unknown>;
    const data = (d.data && typeof d.data === "object" ? d.data : d) as Record<string, unknown>;
    const url = [data.url, data.imageUrl, data.image].find((v) => typeof v === "string") as string | undefined;
    if (!url) return { reason: "image service returned no image URL" };
    return {
      image: {
        url,
        license: typeof data.license === "string" ? data.license : undefined,
        attribution: typeof data.attribution === "string" ? data.attribution : undefined,
        licenseVerified: data.licenseVerified === true,
        width: typeof data.width === "number" ? data.width : undefined,
        height: typeof data.height === "number" ? data.height : undefined,
      },
    };
  } catch {
    return { reason: "image service returned invalid JSON" };
  }
}

function licenseStateOf(verified: boolean, license?: string): LicenseState {
  if (verified) return "VERIFIED";
  if (license) return "PROVIDER_ASSERTED";
  return "UNVERIFIED";
}

/** Whether content is about one product (so it may only show that exact product, or a neutral image). */
export function isSingleProductContent(input: { kind?: string | null; singleProduct?: boolean }): boolean {
  return input.singleProduct ?? (!input.kind || input.kind === "REVIEW");
}

/** Our neutral category image: names the category, shows no product. */
export function neutralCategoryDecision(categorySlug: string | null | undefined, issues: ImageDecision["issues"], reason: string, providerStatus?: PexelsSearchStatus): ImageDecision {
  return {
    sourceType: "PLACEHOLDER",
    sourceUrl: placeholderPath(categorySlug),
    ...PLACEHOLDER_SIZE,
    contentType: "image/svg+xml",
    licenseState: "OWNED_PLACEHOLDER",
    enrichmentStatus: issues.some((i) => i.code === "IMAGE_ENRICHMENT_FAILED") ? "FAILED" : "FALLBACK",
    isFallback: true,
    imageType: "neutral-category",
    failureReason: issues.map((i) => i.message).join("; ") || reason,
    providerStatus,
    verifiedAt: new Date(),
    issues,
  };
}

/** A licensed Commons photo of the exact product, if one loads. */
async function fromProductImages(images: CommonsImage[], issues: ImageDecision["issues"], product: { productName: string; brand?: string | null }): Promise<ImageDecision | null> {
  for (const img of images) {
    // Defence in depth: the lookup validated these, but never show an unlicensed or off-Commons file.
    if (!isCommonsFileUrl(img.url) || !isFreeLicence(img.license)) continue;
    // A group shot or another model (by its file title) is never this product's exact photo.
    const page = commonsFileTitle(img.filePageUrl) ? img.filePageUrl : img.url;
    if (commonsPhotoOfAnotherProduct(page, product.productName, product.brand)) {
      issues.push({ code: "IMAGE_ENRICHMENT_FAILED", message: `Commons file names several products or another model, not this product's exact photo: ${commonsFileTitle(page)}`.slice(0, 300) });
      continue;
    }
    const probe = await probeImage(img.url);
    if (!probe.ok) {
      issues.push({ code: "IMAGE_ENRICHMENT_FAILED", message: `Commons product image unusable: ${probe.reason}` });
      continue;
    }
    return {
      sourceType: "WIKIMEDIA_COMMONS",
      sourceUrl: img.url,
      cdnUrl: cdnUrlFor(img.url),
      contentType: probe.contentType,
      licenseState: "VERIFIED",
      license: img.license,
      attribution: img.attribution,
      attributionUrl: img.filePageUrl,
      sourcePageUrl: img.filePageUrl,
      subject: "PRODUCT",
      imageType: "commons-product",
      matchConfidence: img.matchConfidence,
      enrichmentStatus: "ENRICHED",
      isFallback: false,
      verifiedAt: new Date(),
      issues,
    };
  }
  return null;
}

/** The brand's own (or an identity-matched retailer's) photo of the exact product, if one loads. */
export async function fromExactImages(images: ExactProductImage[], issues: ImageDecision["issues"]): Promise<ImageDecision | null> {
  for (const img of images) {
    if (!/^https:\/\//i.test(img.url) && !isLoopbackForTests(img.url)) continue;
    const probe = await probeImage(img.url);
    if (!probe.ok) {
      issues.push({ code: "IMAGE_ENRICHMENT_FAILED", message: `${img.kind === "official" ? "Official" : "Retailer"} product image unusable: ${probe.reason}`.slice(0, 300) });
      continue;
    }
    const official = img.kind === "official";
    return {
      sourceType: official ? "OFFICIAL_SITE" : "RETAILER_SITE",
      sourceUrl: img.url,
      contentType: probe.contentType,
      width: img.width,
      height: img.height,
      // The publisher's own product photo, shown linked to its product page (as on deal cards).
      licenseState: "PROVIDER_ASSERTED",
      license: img.basis.endsWith(":owner-official-image") ? "Official image published by the maker, selected by hand" : official ? "Manufacturer product image, linked to the official product page" : "Retailer product image, linked to the retailer's product page",
      // Neutral public credit: no third-party site name or link (the page URL stays in sourcePageUrl).
      attribution: official ? OFFICIAL_CREDIT : RETAILER_CREDIT,
      sourcePageUrl: img.pageUrl,
      altText: img.alt ?? undefined,
      subject: "PRODUCT",
      imageType: official ? "official-product" : "retailer-product",
      matchConfidence: img.confidence,
      matchBasis: img.basis,
      enrichmentStatus: "ENRICHED",
      isFallback: false,
      verifiedAt: new Date(),
      issues,
    };
  }
  return null;
}

function isLoopbackForTests(url: string): boolean {
  try {
    const h = new URL(url).hostname;
    return config.allowLoopbackForTests() && (h === "127.0.0.1" || h === "localhost");
  } catch {
    return false;
  }
}

/** A representative Pexels photo decision for editorial content. */
function stockDecision(image: ServiceImage, probe: { contentType: string }, issues: ImageDecision["issues"]): ImageDecision {
  const licenseState = licenseStateOf(Boolean(image.licenseVerified), image.license);
  if (licenseState === "UNVERIFIED") issues.push({ code: "LICENSE_UNVERIFIED", message: "Image service returned no license information" });
  return {
    sourceType: "ENRICHMENT_SERVICE",
    sourceUrl: image.url,
    cdnUrl: cdnUrlFor(image.url),
    contentType: probe.contentType,
    width: image.width,
    height: image.height,
    licenseState,
    license: image.license,
    attribution: image.attribution,
    attributionUrl: image.attributionUrl,
    // A stock/service photo is never presented as a product.
    subject: "ILLUSTRATIVE",
    imageType: "illustrative-category",
    providerPhotoId: image.providerPhotoId,
    searchQuery: image.searchQuery,
    altText: image.altText,
    photographerUrl: image.photographerUrl,
    matchBasis: `pexels:topic${image.reused ? ":reused-on-topic" : ""}`,
    enrichmentStatus: "ENRICHED",
    isFallback: false,
    verifiedAt: new Date(),
    issues,
  };
}

/**
 * True when a stored stock photo still passes today's rule for this content: never for a single
 * product; for editorial content its own description must name the article's topic (the product type
 * its title names, else its category's topic).
 */
export function stockPhotoStillRelevant(altText: string | null | undefined, input: { productName: string; title?: string | null; categorySlug?: string | null; subcategorySlug?: string | null; singleProduct: boolean }): boolean {
  if (input.singleProduct) return false;
  const topic = productTypeTopic({ productName: input.productName, title: input.title, categorySlug: input.categorySlug }) ?? imageTopic({ title: input.title ?? input.productName, productName: input.productName, categorySlug: input.categorySlug, subcategorySlug: input.subcategorySlug });
  return Boolean(topic && altText && photoMatchesTopic(altText, topic));
}

/**
 * Display guard. A single product shows only a photo of that product (a stored stock or illustrative
 * photo, and a Commons file of another model, are dropped); editorial content shows a stock photo only while it is on topic. A dropped image
 * leaves the placeholder.
 */
export function relevantImage<T extends RuleAsset & { altText?: string | null }>(
  asset: T | null | undefined,
  ctx: { productName: string; brand?: string | null; title?: string | null; categorySlug?: string | null; subcategorySlug?: string | null; singleProduct: boolean },
): T | null {
  if (!asset) return null;
  if (ctx.singleProduct) {
    const wrongModel = asset.sourceType === "WIKIMEDIA_COMMONS" && commonsPhotoOfAnotherProduct(asset.sourceUrl ?? asset.cdnUrl, ctx.productName, ctx.brand);
    return mayShowForProduct(asset) && !wrongModel ? asset : null;
  }
  // A stock file stored as anything but a labelled illustration is never shown.
  if (asset.sourceType !== "ENRICHMENT_SERVICE") return isStockPhoto(asset) && asset.subject !== "ILLUSTRATIVE" ? null : asset;
  // A keyword stock photo stored as a product itself is never shown.
  if (asset.subject === "PRODUCT") return null;
  return stockPhotoStillRelevant(asset.altText, ctx) ? asset : null;
}

export async function enrichImage(input: ImageInput): Promise<ImageDecision> {
  const issues: ImageDecision["issues"] = [];
  const now = new Date();
  const single = isSingleProductContent(input);

  // 1. Single-product content: the brand's own photo of the exact product (else an identity-matched retailer's).
  if (single && input.exactImages?.length) {
    const exact = await fromExactImages(input.exactImages, issues);
    if (exact) return exact;
  }
  // 2. A licensed (Commons) photo of the exact product.
  if (single && input.productImages?.length) {
    const product = await fromProductImages(input.productImages, issues, input);
    if (product) return product;
  }

  // A stock file is never a product's photo, whatever supplied it.
  if (input.imageUrl && !(single && isStockPhoto({ sourceType: "CONTENT_API", sourceUrl: input.imageUrl }))) {
    const licenseState = licenseStateOf(Boolean(input.imageLicenseVerified) || config.contentApi.imagesLicensed(), input.imageLicense);
    // A source image we may not show (e.g. a scraped publisher's own image) is skipped, so the
    // next source gets its turn instead of the page falling back to a placeholder.
    const showable = licenseState !== "UNVERIFIED" || !config.images.requireLicense();
    const probe = showable ? await probeImage(input.imageUrl) : ({ ok: false, reason: "source image has no verified licence" } as const);
    if (probe.ok) {
      if (licenseState === "UNVERIFIED") issues.push({ code: "LICENSE_UNVERIFIED", message: "Content API image has no license information" });
      return {
        sourceType: "CONTENT_API",
        sourceUrl: input.imageUrl,
        // The review source's own image of the reviewed product; for category-level content it
        // illustrates the topic and is labelled as such.
        subject: single ? "PRODUCT" : "ILLUSTRATIVE",
        imageType: single ? "source-product" : "illustrative-category",
        cdnUrl: cdnUrlFor(input.imageUrl),
        contentType: probe.contentType,
        licenseState,
        license: input.imageLicense,
        attribution: input.imageAttribution,
        enrichmentStatus: "ENRICHED",
        isFallback: false,
        verifiedAt: now,
        issues,
      };
    }
    if (showable) issues.push({ code: "IMAGE_ENRICHMENT_FAILED", message: `Content API image unusable: ${probe.reason}` });
  }

  if (single) {
    // A freely licensed Commons photo whose own file title names this exact product.
    const commons = await searchCommonsProductPhoto({ productName: input.productName, brand: input.brand }).catch(() => null);
    if (commons) {
      const found = await fromProductImages([commons], issues, input);
      if (found) return found;
    }
    return neutralCategoryDecision(input.categorySlug, issues, "no verified photo of this product");
  }

  // Editorial content: a labelled illustrative photo. When the title names a product type
  // ("electric shavers", "espresso machine", "carry-on luggage") that type is the topic; otherwise
  // the category's topic.
  const service = await fromService(input, productTypeTopic({ productName: input.productName, title: input.title, categorySlug: input.categorySlug }) ?? undefined);
  if (service.image) {
    const probe = await probeImage(service.image.url);
    if (probe.ok) return stockDecision(service.image, probe, issues);
    issues.push({ code: "IMAGE_ENRICHMENT_FAILED", message: `Image service result unusable: ${probe.reason}` });
  } else if (service.reason && (config.images.enrichmentUrl() || config.images.pexelsKey())) {
    issues.push({ code: "IMAGE_ENRICHMENT_FAILED", message: service.reason });
  }

  return neutralCategoryDecision(input.categorySlug, issues, service.reason ?? "no image source available", service.providerStatus);
}

/** Whether a category photo may stand in for this item (editorial content only, on topic). */
export function categoryPhotoFits(alt: string | null | undefined, item: { productName: string; title?: string | null; categorySlug?: string | null; subcategorySlug?: string | null; singleProduct: boolean }): boolean {
  return stockPhotoStillRelevant(alt, item);
}

/**
 * Which image may be shown publicly. Unverified-license images are withheld when IMAGE_REQUIRE_LICENSE
 * is on, and an image whose URL the image-integrity job found broken (enrichmentStatus FAILED) falls
 * back to the category placeholder straight away (the row is kept; a later check can restore it).
 */
export function publicImageUrl(asset: { sourceType: ImageSourceType; sourceUrl: string | null; cdnUrl: string | null; licenseState: LicenseState; enrichmentStatus?: EnrichmentStatus | null } | null | undefined, categorySlug?: string | null): { url: string; isFallback: boolean } {
  if (!asset || asset.sourceType === "PLACEHOLDER" || !asset.sourceUrl) return { url: placeholderPath(categorySlug), isFallback: true };
  if (asset.enrichmentStatus === "FAILED") return { url: placeholderPath(categorySlug), isFallback: true };
  if (config.images.requireLicense() && asset.licenseState === "UNVERIFIED") return { url: placeholderPath(categorySlug), isFallback: true };
  return { url: browserSafeUrl(asset.cdnUrl ?? asset.sourceUrl), isFallback: false };
}

/**
 * Maker photos whose own host refuses visitors' browsers, each with the hand-checked copy of the same
 * article on the maker's listed distributor site (lib/images/remote-patterns.ts). Applied when a page
 * is shown, so a stored row needs no job run; the row itself is not changed.
 */
const BROWSER_BLOCKED: ReadonlyArray<{ match: RegExp; url: string }> = [
  {
    match: /^https:\/\/www\.fjallraven\.com\/.*23200388.*550/i,
    url: "https://www.fjallravenasia.com/cdn/shop/files/High_Coast_Pro_Foldsack_26_23200388-550_A_MAIN-Photoroom.png?v=1785921062",
  },
];

export function browserSafeUrl(url: string): string {
  return BROWSER_BLOCKED.find((b) => b.match.test(url))?.url ?? url;
}
