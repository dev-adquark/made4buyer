import { CATEGORY_BY_SLUG } from "@/lib/taxonomy/definitions";
import { Prisma, type ContentKind } from "@prisma/client";
import { config } from "@/lib/config";
import { LATEST_FIRST, cardImage, cardSelect, type ReviewCard } from "@/lib/public/queries";
import { displayText } from "@/lib/public/display";
import { ApiError } from "./types";
import { iso } from "./util";

/**
 * Shared, allowlist-based shaping for the content routes. Everything here maps saved, PUBLISHED rows to
 * public fields by naming each field explicitly: a column that is not named is never returned.
 * Internal columns (source, sourceUrl, author, generationMeta, ...) are read only to decide what is
 * public (kind, image rights) and are never copied to the output.
 */

export const PUBLISHED = { status: "PUBLISHED" } as const satisfies Prisma.NormalizedReviewWhereInput;
export const LATEST = LATEST_FIRST;
export const CARD_SELECT = { ...cardSelect, updatedAt: true } satisfies Prisma.NormalizedReviewSelect;
type CardRow = Prisma.NormalizedReviewGetPayload<{ select: typeof CARD_SELECT }>;

export const PUBLIC_KINDS = ["review", "comparison", "guide", "article"] as const;
export type PublicKind = (typeof PUBLIC_KINDS)[number];

export const site = (path: string) => `${config.siteUrl()}${path}`;
export const reviewSiteUrl = (slug: string) => site(`/review/${slug}`);

/** The kind a reader sees: AI-assisted posts are an "article" or a "guide" (same rule as the review page). */
export function publicKind(kind: ContentKind, generationMeta: unknown): PublicKind {
  if (kind === "REVIEW") return "review";
  if (kind === "COMPARISON") return "comparison";
  if (kind === "BUYING_GUIDE") return "guide";
  return (generationMeta as { articleType?: string } | null)?.articleType === "ARTICLE" ? "article" : "guide";
}

/** where-clause for a validated public kind. */
export function kindWhere(kind: PublicKind): Prisma.NormalizedReviewWhereInput {
  const aiType = (t: "ARTICLE" | "GUIDE") => ({ kind: "AI_GUIDE" as const, generationMeta: { path: ["articleType"], equals: t } });
  if (kind === "review") return { kind: "REVIEW" };
  if (kind === "comparison") return { kind: "COMPARISON" };
  if (kind === "article") return aiType("ARTICLE");
  return { OR: [{ kind: "BUYING_GUIDE" }, aiType("GUIDE"), { kind: "AI_GUIDE", generationMeta: { equals: Prisma.DbNull } }] };
}

export function kindParam(value: string | null): PublicKind | undefined {
  if (!value) return undefined;
  if (!(PUBLIC_KINDS as readonly string[]).includes(value)) throw new ApiError(400, "bad_parameter", `kind must be one of: ${PUBLIC_KINDS.join(", ")}`);
  return value as PublicKind;
}

export function textWhere(q: string): Prisma.NormalizedReviewWhereInput {
  return { OR: [{ canonicalTitle: { contains: q, mode: "insensitive" } }, { productName: { contains: q, mode: "insensitive" } }, { summary: { contains: q, mode: "insensitive" } }] };
}

/** Image kinds whose URL is ours or a licensed/own-product photo; a hotlink to the content source's own site is never returned. */
const OWN_IMAGE_TYPES = new Set(["ENRICHMENT_SERVICE", "WIKIMEDIA_COMMONS", "OFFICIAL_SITE"]);

export type PublicImage = { url: string; alt: string; width: number | null; height: number | null; isPlaceholder: boolean; representative: boolean };

export function publicImage(r: Parameters<typeof cardImage>[0]): PublicImage {
  const img = cardImage(r);
  const asset = r.images[0];
  const absolute = (u: string) => (u.startsWith("/") ? site(u) : u);
  const own = img.isFallback || img.url.startsWith("/") || (asset && (img.url === asset.cdnUrl || (img.url === asset.sourceUrl && OWN_IMAGE_TYPES.has(asset.sourceType))));
  if (!own) return { url: site(placeholderPath(r.categorySlug)), alt: "", width: null, height: null, isPlaceholder: true, representative: false };
  return { url: absolute(img.url), alt: img.alt, width: img.isFallback ? null : (asset?.width ?? null), height: img.isFallback ? null : (asset?.height ?? null), isPlaceholder: img.isFallback, representative: img.representative };
}

export function toCard(r: CardRow | ReviewCard & { updatedAt: Date }) {
  const image = publicImage(r);
  return {
    slug: r.slug,
    title: r.canonicalTitle,
    productName: r.productName,
    brand: r.brand,
    brandSlug: r.brandSlug,
    categorySlug: r.categorySlug,
    subcategorySlug: r.subcategorySlug,
    kind: publicKind(r.kind, r.generationMeta),
    summary: r.summary,
    publishedAt: iso(r.publishedAt),
    updatedAt: iso(r.updatedAt),
    image: { url: image.url, alt: image.alt, isPlaceholder: image.isPlaceholder },
    url: reviewSiteUrl(r.slug),
  };
}

export const pageMeta = (page: number, pageSize: number, total: number) => ({ page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) });

/** Markdown links to other sites become plain text (no third-party links in public text); own-site links are kept. */
export function stripExternalLinks(text: string): string {
  const own = new URL(config.siteUrl()).hostname;
  const external = (u: string) => {
    // "//host/x" and "/\\host/x" are links to another site; so is anything that does not resolve to our own host.
    if (u.startsWith("#")) return false;
    if (/^[/\\]{2}/.test(u) || u.startsWith("/\\")) return true;
    try {
      const host = new URL(u, `https://${own}`).hostname;
      return host !== own && !host.endsWith(`.${own}`);
    } catch {
      return true;
    }
  };
  return text.replace(/!?\[([^\]]*)\]\(\s*<?([^)\s>]+)>?[^)]*\)/g, (m, label: string, url: string) => (external(url) ? label : m)).replace(/https?:\/\/\S+/g, (u) => (external(u) ? "" : u)).replace(/(^|[\s(])(?:www\.)[a-z0-9.-]+\.[a-z]{2,}\S*/gi, "$1");
}

export const cleanText = (v: unknown) => displayText(v);

/** Same file the site uses for a category without a photo (a static path: no image module is imported). */
function placeholderPath(categorySlug?: string | null): string {
  return `/placeholders/${categorySlug && CATEGORY_BY_SLUG.has(categorySlug) ? categorySlug : "general"}.svg`;
}
