import { asShown } from "@/lib/public/content-kind";
import type { EnrichmentStatus, ImageSourceType, LicenseState, Prisma } from "@prisma/client";
import { config } from "@/lib/config";
import { db } from "@/lib/db";
import { canonicalDestination, displayText } from "@/lib/public/display";
import { freshOffersForReview, offerDomain, type PublicOffer } from "@/lib/public/offers";
import { loadRetailerLinks, type RetailerLink } from "@/lib/public/retailer-links";
import { categoryName, filed, shownIntentTags, shownPlatformTags, shownPlatformText, subcategoryName, usageText } from "@/lib/taxonomy/definitions";
import { productTypeLabel } from "@/lib/taxonomy/spec-schema";
import { paragraphs, sha256, stableStringify, truncateWords } from "@/lib/util/text";
import { maxAgeMs, volatility } from "@/lib/products/facts";
import type { FactField } from "@/lib/products/types";
import { resolveSourceAttribution } from "@/lib/public/source-attribution";
import { AI_GUIDE_SOURCE } from "./ai-guides";
import { contentSourceName } from "./content-source";
import { PLACEHOLDER_SIZE, publicImageUrl, relevantImage } from "./images";
import { isProductPageKind, noProductPhotoAlt, publicImageCredit } from "@/lib/images/public-image-rule";

/**
 * Stage PAGE_RENDER. The PageRenderModel is the complete, public-safe description of a
 * review page. It contains no internal verification/debug data. Offer data inside the model
 * is a build-time snapshot of fresh commerce-engine offers; the page reloads live offers at
 * request time and never shows a price older than PRODUCT_PRICE_MAX_AGE_HOURS.
 */

/** Bump whenever the model shape or a rights rule changes: older stored models are rebuilt on read. */
export const RENDER_MODEL_VERSION = 26;

/** The public subset of a product's resolved facts: values with their source, never internal scores. */
export type ProductData = {
  fields: Record<string, { value: string | number | string[] | null; unit?: string | null; status: string; sourceName: string | null; source: string | null; observedAt: string | null }>;
  priceTier: { tier: string; methodology: string } | null;
  platform: "NOT_APPLICABLE" | null;
};

/**
 * Volatile facts (price, availability, sellers …) older than their freshness window are never shown
 * as current — applied when the model is built AND when it is rendered, because stored models persist.
 */
export function currentProductData(pd: ProductData | null | undefined, now = new Date()): ProductData | null {
  if (!pd) return null;
  const fields: ProductData["fields"] = {};
  let priceDropped = false;
  for (const [k, f] of Object.entries(pd.fields)) {
    if (volatility(k as FactField) === "HIGH") {
      const at = f.observedAt ? Date.parse(f.observedAt) : NaN;
      if (!Number.isFinite(at) || now.getTime() - at > maxAgeMs("HIGH")) {
        if (k === "price") priceDropped = true;
        continue;
      }
    }
    fields[k] = f;
  }
  // The price tier is derived from the observed price: it goes with it.
  return { ...pd, fields, priceTier: priceDropped ? null : pd.priceTier };
}

export function productDataOf(summary: unknown): ProductData | null {
  const s = summary as { fields?: Record<string, { value: unknown; unit?: string | null; status: string; sourceName: string | null; source: string | null; observedAt: string | null }>; priceTier?: ProductData["priceTier"]; platform?: ProductData["platform"] } | null;
  if (!s?.fields) return null;
  const fields: ProductData["fields"] = {};
  // Only values a source stated and that are current and undisputed reach the page.
  for (const [k, f] of Object.entries(s.fields)) if ((f.status === "VERIFIED" || f.status === "SUPPORTED") && f.value != null) fields[k] = { value: f.value as ProductData["fields"][string]["value"], unit: f.unit ?? null, status: f.status, sourceName: f.sourceName, source: f.source, observedAt: f.observedAt };
  return currentProductData({ fields, priceTier: s.priceTier ?? null, platform: s.platform ?? null });
}

export type PageRenderModel = {
  version: number;
  reviewId: string;
  kind: "REVIEW" | "AI_GUIDE" | "COMPARISON" | "BUYING_GUIDE";
  slug: string;
  canonicalPath: string;
  title: string;
  metaDescription: string;
  productName: string;
  brand: string | null;
  brandSlug: string | null;
  category: { slug: string; name: string } | null;
  subcategory: { slug: string; name: string } | null;
  intents: Array<{ slug: string; name: string }>;
  platforms: Array<{ slug: string; name: string }>;
  priceTier: { slug: string; name: string } | null;
  summary: string;
  bodyParagraphs: string[];
  /** Older persisted models have no value: treat as FULL (licensed feed or our own guide). */
  textRights?: "FULL" | "EXCERPT";
  /** The source's own pros and cons (from its structured data), shown only with full-text rights. */
  highlights?: { pros: string[]; cons: string[] } | null;
  /** subject ILLUSTRATIVE: a topic photo, captioned as such; never presented as the product. */
  image: { url: string; alt: string; width: number; height: number; attribution: string | null; attributionUrl: string | null; isFallback: boolean; subject: "PRODUCT" | "ILLUSTRATIVE" | null };
  keyEntities: Array<{ label: string; value: string }>;
  /** For AI-assisted guides: who approved publication (an editor, or the automated QA gates). */
  approval?: "EDITOR" | "AUTOMATED" | null;
  /** Keyword-to-Blog post type: an informational ARTICLE or a buying GUIDE. */
  articleType?: "ARTICLE" | "GUIDE" | null;
  /** Products/services this content covers (one for a review, several for a comparison). */
  products: Array<{ name: string; slug: string; role: string; brand: string | null }>;
  /** Resolved, provenance-carrying facts for the single product a review covers (lib/products). */
  productData?: ProductData | null;
  rating: { value: number; scale: number } | null;
  /** FRESH commerce-engine offers for the PRIMARY product (lib/public/offers.ts). */
  offers: PublicOffer[];
  /** Direct "where to buy" links built only from stored URLs (lib/public/retailer-links.ts). Never a price or a deal. */
  retailerLinks?: Array<Pick<RetailerLink, "url" | "label" | "merchant" | "kind">>;
  source: { name: string | null; url: string | null; author: string | null; publishedAt: string | null; isMade4Buyers: boolean };
  /** True once the body is Made4Buyers' own rewritten wording (lib/pipeline/rewrite.ts). */
  contentRewritten: boolean;
  publishedAt: string | null;
  updatedAt: string;
};

export type RenderInputs = {
  review: {
    editorApprovedBy?: string | null;
    generationMeta?: unknown;
    sourceData?: unknown;
    id: string;
    slug: string;
    canonicalTitle: string;
    summary: string;
    body: string;
    productName: string;
    brand: string | null;
    brandSlug: string | null;
    categorySlug: string | null;
    subcategorySlug: string | null;
    source: string;
    kind?: "REVIEW" | "AI_GUIDE" | "COMPARISON" | "BUYING_GUIDE";
    sourceUrl: string | null;
    author: string | null;
    sourcePublishedAt: Date | null;
    publishedAt: Date | null;
    updatedAt: Date;
  };
  entities: { brand: string | null; productName: string; modelNumber: string | null; deviceType: string | null; platform: string | null; useCase: string | null; rating: number | null; ratingScale: number | null; source: string; overrides?: unknown; confidences?: unknown } | null;
  assignments: Array<{ tagType: string; isPrimary: boolean; confidence: number; isOverride?: boolean; source?: string; reviewState?: string; categoryTag: { slug: string; name: string } }>;
  image: { sourceType: ImageSourceType; sourceUrl: string | null; cdnUrl: string | null; licenseState: LicenseState; width: number | null; height: number | null; attribution: string | null; attributionUrl?: string | null; subject?: string | null; altText?: string | null; enrichmentStatus?: EnrichmentStatus | null; imageType?: string | null; searchQuery?: string | null } | null | undefined;
  offers: PublicOffer[];
  /** EXCERPT for scraped third-party sources we may not republish in full. */
  textRights?: "FULL" | "EXCERPT";
  /** True once lib/pipeline/rewrite.ts has rewritten the body in original wording: shown in full, as Made4Buyers' own content, regardless of textRights. */
  contentRewritten?: boolean;
  products?: PageRenderModel["products"];
  productData?: ProductData | null;
  retailerLinks?: RetailerLink[];
};

/** Pure composition of the PageRenderModel (shared by the DB builder and the dry-run). */
function sourceHighlights(data: unknown): { pros: string[]; cons: string[] } | null {
  const d = (data ?? {}) as { pros?: unknown; cons?: unknown };
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim() !== "").slice(0, 8) : []);
  const pros = list(d.pros);
  const cons = list(d.cons);
  return pros.length || cons.length ? { pros, cons } : null;
}

export function composeRenderModel({ review: stored, entities: e, assignments, image, offers, textRights = "FULL", contentRewritten = false, products = [], productData = null, retailerLinks = [] }: RenderInputs): PageRenderModel {
  const review = asShown({ ...filed(stored), kind: stored.kind ?? "REVIEW" });
  // A rewritten review's body is Made4Buyers' own original wording: full rights regardless of the
  // source's own EXCERPT setting, and the page attributes it to Made4Buyers, not the original site.
  const effectiveRights = contentRewritten ? "FULL" : textRights;
  const byType = (type: string) => assignments.filter((a) => a.tagType === type).sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary) || b.confidence - a.confidence);
  const tag = (a?: { categoryTag: { slug: string; name: string } }) => (a ? { slug: a.categoryTag.slug, name: a.categoryTag.name } : null);
  // A single product shows only its own photo; anything else falls back to the placeholder.
  const shown = relevantImage(image, { productName: review.productName, brand: review.brand, title: review.canonicalTitle, categorySlug: review.categorySlug, subcategorySlug: review.subcategorySlug, singleProduct: (review.kind ?? "REVIEW") === "REVIEW" || products.some((p) => p.role === "PRIMARY") });
  const productPage = isProductPageKind(review.kind);
  const pub = publicImageUrl(shown, review.categorySlug);
  const credit = !pub.isFallback && image ? publicImageCredit(image) : { attribution: null, attributionUrl: null };

  // Only values that say something: "Unknown", "N/A", "null" and the like are left out.
  const keyEntities: Array<{ label: string; value: string }> = [];
  // Type is the filed subcategory or category (an editor's own device type wins), and platform only
  // where the category carries one: stored values that break those rules are not shown.
  const editorType = (e?.overrides as { deviceType?: { value?: string } } | null | undefined)?.deviceType?.value;
  const type = productTypeLabel(review.categorySlug, review.subcategorySlug, editorType);
  const platformContext = { title: review.canonicalTitle, productName: review.productName, entities: e };
  const usageContext = { title: review.canonicalTitle, productName: review.productName, summary: review.summary };
  for (const [label, raw] of [["Brand", e?.brand], ["Product", e?.productName], ["Model", e?.modelNumber], ["Type", type], ["Platform", shownPlatformText(review.categorySlug, platformContext)], ["Best for", usageText(e?.useCase, e?.overrides, review.categorySlug, usageContext)]] as const) {
    const value = displayText(raw);
    if (value) keyEntities.push({ label, value });
  }

  const categorySlug = review.categorySlug;
  return {
    version: RENDER_MODEL_VERSION,
    reviewId: review.id,
    kind: review.kind ?? "REVIEW",
    slug: review.slug,
    canonicalPath: `/review/${review.slug}`,
    title: review.canonicalTitle,
    metaDescription: truncateWords(review.summary, 158),
    productName: review.productName,
    brand: review.brand,
    brandSlug: review.brandSlug,
    category: categorySlug ? { slug: categorySlug, name: categoryName(categorySlug) ?? categorySlug } : null,
    subcategory: review.subcategorySlug ? { slug: review.subcategorySlug, name: subcategoryName(categorySlug, review.subcategorySlug) ?? review.subcategorySlug } : null,
    intents: shownIntentTags(categorySlug, byType("INTENT"), usageContext).map((a) => tag(a)!).slice(0, 4),
    platforms: shownPlatformTags(categorySlug, byType("PLATFORM"), platformContext).map((a) => tag(a)!).slice(0, 4),
    priceTier: tag(byType("PRICE_TIER")[0]),
    summary: review.summary,
    // Excerpt-only sources: the full text stays private (used for extraction); the page links out.
    bodyParagraphs: effectiveRights === "EXCERPT" ? [] : paragraphs(review.body),
    textRights: effectiveRights,
    contentRewritten,
    highlights: effectiveRights === "EXCERPT" ? null : sourceHighlights(review.sourceData),
    image: {
      url: pub.url,
      alt: pub.isFallback
        ? productPage
          ? noProductPhotoAlt(review.productName, categoryName(categorySlug))
          : `${categoryName(categorySlug) ?? "Category"} illustration`
        : image?.subject === "ILLUSTRATIVE"
          ? // A representative photo's alt text says what the photo shows (its own description), never that it is the product.
            (image.altText?.trim() || `Photo of ${categoryName(categorySlug)?.toLowerCase() ?? "a related product"}`)
          : (image?.altText ?? `${review.productName}${review.brand && !review.productName.startsWith(review.brand) ? ` by ${review.brand}` : ""}`),
      width: (!pub.isFallback && image?.width) || PLACEHOLDER_SIZE.width,
      height: (!pub.isFallback && image?.height) || PLACEHOLDER_SIZE.height,
      attribution: credit.attribution,
      attributionUrl: credit.attributionUrl,
      isFallback: pub.isFallback,
      subject: pub.isFallback ? null : image?.subject === "ILLUSTRATIVE" ? "ILLUSTRATIVE" : "PRODUCT",
    },
    keyEntities,
    articleType: review.kind === "AI_GUIDE" ? ((review.generationMeta as { articleType?: string } | null)?.articleType === "ARTICLE" ? "ARTICLE" : "GUIDE") : null,
    approval: review.kind === "AI_GUIDE" ? (review.editorApprovedBy?.startsWith("automation:") ? "AUTOMATED" : review.editorApprovedBy ? "EDITOR" : null) : null,
    products,
    productData,
    // A rating belongs to a single-product review; comparisons and guides never carry one.
    // A rating belongs to a single-product review; comparisons and guides never carry one. A
    // rewritten review is Made4Buyers' own write-up: the original publisher's score is not ours to show.
    rating: !contentRewritten && (review.kind ?? "REVIEW") === "REVIEW" && e?.rating != null && e.ratingScale ? { value: e.rating, scale: e.ratingScale } : null,
    offers,
    retailerLinks: dedupeRetailerLinks(retailerLinks, offers).map(({ url, label, merchant, kind }) => ({ url, label, merchant, kind })),
    source: resolveSourceAttribution({
      kind: review.kind ?? "REVIEW",
      contentRewritten,
      preserveExternalAttribution: effectiveRights === "EXCERPT",
      sourceName: e?.source ?? review.source,
      sourceKey: review.source,
      sourceUrl: review.sourceUrl,
      author: review.author,
      sourcePublishedAt: review.sourcePublishedAt,
      publishedAt: review.publishedAt,
      canonicalPath: `/review/${review.slug}`,
    }),
    publishedAt: review.publishedAt?.toISOString() ?? null,
    updatedAt: review.updatedAt.toISOString(),
  };
}

/**
 * "Where to buy" links whose domain or canonical destination already has a commerce offer are
 * dropped (the offer link wins); a link that repeats an earlier one's destination is dropped too.
 */
export function dedupeRetailerLinks<T extends Pick<RetailerLink, "url" | "merchant">>(links: T[], offers: Array<Pick<PublicOffer, "url">>): T[] {
  const domains = new Set(offers.map((o) => offerDomain(o.url)).filter((d): d is string => Boolean(d)));
  const seen = new Set(offers.map((o) => canonicalDestination(o.url)).filter((d): d is string => Boolean(d)));
  return links.filter((l) => {
    const key = canonicalDestination(l.url);
    if (!key || seen.has(key) || domains.has(l.merchant) || domains.has(offerDomain(l.url) ?? "")) return false;
    seen.add(key);
    return true;
  });
}

export async function buildPageRenderModel(reviewId: string): Promise<PageRenderModel> {
  const review = await db.normalizedReview.findUniqueOrThrow({
    where: { id: reviewId },
    include: {
      entities: true,
      assignments: { where: { active: true }, include: { categoryTag: { select: { slug: true, name: true } } } },
      images: { where: { isPrimary: true }, take: 1 },
      contentEntities: { orderBy: { position: "asc" }, include: { entity: { select: { name: true, slug: true, brand: true } } } },
    },
  });
  const products = review.contentEntities.map((c) => ({ name: c.entity.name, slug: c.entity.slug, role: c.role, brand: c.entity.brand }));
  const primary = review.contentEntities.find((c) => c.role === "PRIMARY");
  const productData = primary ? productDataOf((await db.productEntity.findUnique({ where: { id: primary.productEntityId }, select: { factSummary: true } }))?.factSummary) : null;
  return composeRenderModel({ review, entities: review.entities, assignments: review.assignments, image: review.images[0], offers: await freshOffersForReview(review.id), textRights: await textRightsFor(review.source), contentRewritten: review.contentRewritten, products, productData, retailerLinks: await loadRetailerLinks(review.id) });
}

/**
 * Fails closed: full text only for our own AI-assisted guides, the contracted Content API feed
 * and Apify sources marked LICENSED. Every other source is excerpt-only.
 */
export async function textRightsFor(source: string): Promise<"FULL" | "EXCERPT"> {
  if (source === AI_GUIDE_SOURCE) return "FULL";
  if (config.contentApi.url() && source === contentSourceName()) return "FULL";
  if (!source.startsWith("apify:")) return "EXCERPT";
  const row = await db.reviewSource.findUnique({ where: { slug: source.slice("apify:".length) }, select: { rights: true } });
  return row?.rights === "LICENSED" ? "FULL" : "EXCERPT";
}

export async function persistPageRenderModel(reviewId: string): Promise<PageRenderModel> {
  const model = await buildPageRenderModel(reviewId);
  // updatedAt changes on every row write; exclude it so the hash reflects page content only.
  const modelHash = sha256(stableStringify({ ...model, updatedAt: undefined }));
  const json = model as unknown as Prisma.InputJsonValue;
  await db.pageRenderModel.upsert({
    where: { normalizedReviewId: reviewId },
    create: { normalizedReviewId: reviewId, model: json, modelHash, version: RENDER_MODEL_VERSION },
    update: { model: json, modelHash, version: RENDER_MODEL_VERSION, builtAt: new Date() },
  });
  return model;
}

export function reviewUrl(slug: string): string {
  return `${config.siteUrl()}/review/${slug}`;
}
