import { COMPUTER_CATEGORIES, filed, notAComputer } from "@/lib/taxonomy/definitions";
import { categoryIs, productCategoryIs } from "./filed";
import type { ContentKind, Prisma } from "@prisma/client";
import { cache } from "react";
import { db } from "@/lib/db";
import { evidencedIntents, evidencedPlatforms } from "./platforms";
import { categoryPhotoFits, publicImageUrl, relevantImage } from "@/lib/pipeline/images";
import { currentProductData, type ProductData } from "@/lib/pipeline/render-model";
import { isProductPageKind, noProductPhotoAlt } from "@/lib/images/public-image-rule";
import { categoryFallbackPhoto, categoryPhotoSrc } from "./category-images";
import { entityKey } from "@/lib/entities/resolve";
import { CATEGORIES } from "@/lib/taxonomy/definitions";
import { countSummary, publishedCounts } from "./counts";
import { asShown, kindsWhere } from "./content-kind";
import { showsComparisonImages } from "@/lib/images/comparison-images";
import { comparisonCredit, comparisonImages, type ComparisonTile } from "./comparison-images";
import { publishedFreshOffers, reviewedPriceStats } from "./offers";
import { comparableSet, compareSelect, toCompareCandidate } from "./compare";
import { dedupeBy, nameSellerKey, parseQuery, rankItems, termVariants, type ProductType, type RankItem, inferTypes, type ItemType } from "./rank";

/** Public read models. Only PUBLISHED reviews are ever returned. */

export const BRAND_PAGE_MIN_REVIEWS = 2;
export const TRENDING_MIN_VIEWS = 5;

/**
 * "Latest" is the date the cards show (lib/public/source-attribution.ts: when Made4Buyers published
 * it), newest first, so a latest list is never out of order with its own dates.
 */
export const LATEST_FIRST = [{ publishedAt: { sort: "desc", nulls: "last" } }, { id: "asc" }] satisfies Prisma.NormalizedReviewOrderByWithRelationInput[];

export const cardSelect = {
  id: true,
  slug: true,
  canonicalTitle: true,
  kind: true,
  source: true,
  sourceUrl: true,
  productName: true,
  brand: true,
  brandSlug: true,
  summary: true,
  categorySlug: true,
  subcategorySlug: true,
  publishedAt: true,
  sourcePublishedAt: true,
  contentRewritten: true,
  author: true,
  generationMeta: true,
  entities: { select: { source: true } },
  contentEntities: { where: { role: "PRIMARY" }, take: 1, select: { role: true } },
  images: { where: { isPrimary: true }, take: 1, select: { sourceType: true, sourceUrl: true, cdnUrl: true, licenseState: true, width: true, height: true, altText: true, enrichmentStatus: true, subject: true, searchQuery: true, imageType: true, attribution: true, attributionUrl: true } },
} satisfies Prisma.NormalizedReviewSelect;

export type ReviewCard = Prisma.NormalizedReviewGetPayload<{ select: typeof cardSelect }>;

export type CardImage = {
  url: string;
  /** True when our placeholder graphic is shown. */
  isFallback: boolean;
  /** An editorial article's topic photo (Pexels), never a single product's: shown with the "Representative photo" note. */
  representative: boolean;
  /** @deprecated alias of `representative`. */
  illustrative: boolean;
  /** Photo credit (Pexels photographer) for a representative photo. */
  credit: string | null;
  creditUrl: string | null;
  /** What the photo shows (its own description). */
  alt: string;
  /** Tried in order when `url` fails to load in the browser (SafeImg), before the placeholder graphic. */
  alternates: string[];
  /** A comparison's compared tools with their official images: shown side by side instead of `url` (which is the first of them). */
  tiles?: ComparisonTile[];
};

type CardImageRow = Pick<ReviewCard, "images" | "productName" | "canonicalTitle" | "categorySlug" | "subcategorySlug" | "kind"> & { contentEntities?: Array<{ role: string }> };

/** A review, or anything linked to one primary product: it shows only that product's own photo. */
const isSingleProduct = (r: CardImageRow) => (r.kind ?? "REVIEW") === "REVIEW" || Boolean(r.contentEntities?.some((c) => c.role === "PRIMARY"));
const imageContext = (r: CardImageRow & { brand?: string | null }) => ({ productName: r.productName, brand: r.brand, title: r.canonicalTitle, categorySlug: r.categorySlug, subcategorySlug: r.subcategorySlug, singleProduct: isSingleProduct(r) });

type ComparisonSets = ReadonlyMap<string, ComparisonTile[]>;

/** A comparison's official tool images; null for anything else, and for a comparison with none (it keeps its stored image). */
function comparisonCardImage(r: CardImageRow & { slug?: string }, sets: ComparisonSets): CardImage | null {
  const tiles = showsComparisonImages(r.kind) && r.slug && !isSingleProduct(r) ? sets.get(r.slug) : undefined;
  const first = tiles?.find((t) => t.url);
  return tiles && first ? { url: first.url!, isFallback: false, representative: false, illustrative: false, credit: comparisonCredit(tiles), creditUrl: null, alt: first.name, alternates: [], tiles } : null;
}

/**
 * The stored image a card shows (sync, no category photo): see resolveCardImage for the full chain.
 * With `comparisons` (comparisonImages()), a comparison shows its tools' official images instead.
 */
export function cardImage(r: CardImageRow & { slug?: string }, comparisons?: ComparisonSets): CardImage {
  const compared = comparisons && comparisonCardImage(r, comparisons);
  if (compared) return compared;
  // Same display guard as the review page.
  const asset = relevantImage(r.images[0], imageContext(r));
  const productPage = isProductPageKind(r.kind);
  const pub = publicImageUrl(asset, r.categorySlug);
  const a = asset as (ReviewCard["images"][number] & { attribution?: string | null; attributionUrl?: string | null }) | null | undefined;
  // A stock photo (editorial content only) carries the small "Representative photo" note and its credit.
  const representative = !pub.isFallback && a?.subject === "ILLUSTRATIVE";
  return { ...pub, representative, illustrative: representative, credit: !pub.isFallback && a?.sourceType === "ENRICHMENT_SERVICE" ? (a.attribution ?? null) : null, creditUrl: !pub.isFallback && a?.sourceType === "ENRICHMENT_SERVICE" ? (a.attributionUrl ?? null) : null, alt: !pub.isFallback ? (a?.altText ?? "") : productPage ? noProductPhotoAlt(r.productName) : "", alternates: [] };
}

/**
 * The image a card shows. A single product: its own verified photo, else the placeholder (no stand-in,
 * also not when the photo fails to load). Editorial content: its stored image, else the category's
 * licensed Pexels photo when it is on topic ("Representative photo", credited), else the placeholder.
 */
export async function resolveCardImage(r: CardImageRow & { slug?: string }): Promise<CardImage> {
  const img = cardImage(r, showsComparisonImages(r.kind) ? await comparisonImages() : undefined);
  if (isSingleProduct(r) || img.tiles) return img;
  const photo = await categoryFallbackPhoto(r.categorySlug).catch(() => null);
  if (!photo || !categoryPhotoFits(photo.alt, imageContext(r))) return img;
  const src = categoryPhotoSrc(photo);
  if (!img.isFallback) return { ...img, alternates: src !== img.url ? [src] : [] };
  return { url: src, isFallback: false, representative: true, illustrative: true, credit: `Photo by ${photo.photographer} on Pexels`, creditUrl: photo.pexelsUrl, alt: photo.alt, alternates: [] };
}

export const categoryCounts = cache(async () => {
  const counts = await publishedCounts();
  // `count` is every published article of any kind; `reviews`, `comparisons` and `guides` split it.
  return CATEGORIES.map((c) => ({ slug: c.slug, name: c.name, description: c.description, ...counts.of(c.slug), count: counts.of(c.slug).total }));
});

export async function latestReviews(take = 9) {
  return (await db.normalizedReview.findMany({ where: { status: "PUBLISHED" }, orderBy: LATEST_FIRST, take, select: cardSelect })).map(asShown);
}

/** Related reviews: same subcategory first, then same category, then same brand. Deterministic order. */
export async function relatedReviews(stored: { id: string; categorySlug: string | null; subcategorySlug: string | null; brandSlug: string | null; productName?: string }, take = 4) {
  const review = filed(stored);
  const out: ReviewCard[] = [];
  const seen = new Set([review.id]);
  const tiers: Prisma.NormalizedReviewWhereInput[] = [];
  if (review.subcategorySlug) tiers.push({ ...(review.categorySlug ? categoryIs(review.categorySlug) : {}), subcategorySlug: review.subcategorySlug });
  if (review.categorySlug) tiers.push(categoryIs(review.categorySlug));
  if (review.brandSlug) tiers.push({ brandSlug: review.brandSlug });
  // Tiers load in parallel; taking `take` (+ overlap) from each keeps the tier-priority result identical.
  const results = await Promise.all(tiers.map((where, i) => db.normalizedReview.findMany({ where: { status: "PUBLISHED", id: { not: review.id }, ...where }, orderBy: LATEST_FIRST, take: take * (i + 1), select: cardSelect })));
  for (const rows of results)
    for (const r of rows) {
      if (out.length >= take) return out;
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      out.push(asShown(r));
    }
  return out;
}

export async function brandPageEligible(brandSlug: string | null | undefined): Promise<{ eligible: boolean; count: number }> {
  if (!brandSlug) return { eligible: false, count: 0 };
  const count = await db.normalizedReview.count({ where: { status: "PUBLISHED", brandSlug } });
  return { eligible: count >= BRAND_PAGE_MIN_REVIEWS, count };
}

export async function eligibleBrands() {
  const rows = await db.normalizedReview.groupBy({ by: ["brandSlug"], where: { status: "PUBLISHED", brandSlug: { not: null } }, _count: { _all: true }, _max: { updatedAt: true } });
  return rows.filter((r) => r._count._all >= BRAND_PAGE_MIN_REVIEWS).map((r) => ({ slug: r.brandSlug!, count: r._count._all, updatedAt: r._max.updatedAt }));
}

export type SearchKind = "REVIEW" | "COMPARISON" | "GUIDE";

/** Content kinds a search type filter covers ("GUIDE" = source buying guides and AI-assisted guides). */
export function kindsFor(type?: SearchKind | null): ContentKind[] | undefined {
  if (!type) return undefined;
  return type === "GUIDE" ? ["BUYING_GUIDE", "AI_GUIDE"] : [type];
}

/** Reviews filed under the type a query names (and those of the category with no subcategory, whose type is unknown). */
function typeFilings<W>(type: ProductType, filing: (category: string) => W) {
  return type.targets.map((t) => {
    const subs = t.subs?.filter((s): s is string => s !== null);
    return { ...filing(t.category), ...(subs ? { OR: [{ subcategorySlug: { in: subs } }, { subcategorySlug: null }] } : {}) };
  });
}

const contains = (value: string) => ({ contains: value, mode: "insensitive" as const });

/** Where a review names a term: its title, product, brand, or a product it is about (aliases included, "Nord VPN"). */
function namedIn(term: string): Prisma.NormalizedReviewWhereInput[] {
  return [
    { contentEntities: { some: { role: { in: ["PRIMARY", "COMPARED"] }, entity: { OR: [...termVariants(term).map((v) => ({ name: contains(v) })), { aliasKeys: { has: entityKey(term) } }, { matchKey: entityKey(term) }] } } } },
    ...termVariants(term).flatMap((v) => [{ canonicalTitle: contains(v) }, { productName: contains(v) }, { brand: contains(v) }]),
  ];
}

const searchSelect = {
  ...cardSelect,
  entities: { select: { source: true, modelNumber: true } },
  contentEntities: { orderBy: { position: "asc" }, select: { role: true, productEntityId: true, entity: { select: { name: true, aliases: true, factSummary: true } } } },
} satisfies Prisma.NormalizedReviewSelect;
type SearchRow = Prisma.NormalizedReviewGetPayload<{ select: typeof searchSelect }>;

const NOT_ATTRIBUTES = new Set(["price", "listPrice", "currency", "availability", "retailer", "retailerUrl", "officialUrl"]);

/** The verified, current values of a product's stored facts, as searchable text. */
function verifiedAttributes(summary: unknown): string[] {
  const fields = (summary as { fields?: ProductData["fields"] } | null)?.fields;
  if (!fields) return [];
  const current = currentProductData({ fields, priceTier: null, platform: null });
  return Object.entries(current?.fields ?? {}).flatMap(([k, f]) => (!NOT_ATTRIBUTES.has(k) && (f.status === "VERIFIED" || f.status === "SUPPORTED") && f.value != null ? [Array.isArray(f.value) ? f.value.join(" ") : String(f.value)] : []));
}

/** The filing search ranks by. A name that says "accessory" overrides a computer filing ("Laptop Stand" filed under laptops). */
function shownTypes(name: string, brand: string | null, category: string | null | undefined, sub: string | null | undefined): ItemType[] {
  const named = category && COMPUTER_CATEGORIES.has(category) ? inferTypes(name, null, null, brand) : [];
  return named.length && named.every((t) => !COMPUTER_CATEGORIES.has(t.category!)) ? named : [{ category, sub }];
}

function searchItem(r: SearchRow): RankItem {
  const subjects = r.contentEntities.filter((c) => c.role === "PRIMARY" || c.role === "COMPARED");
  return {
    name: r.productName,
    brand: r.brand,
    model: r.entities?.modelNumber,
    title: r.canonicalTitle,
    aliases: subjects.flatMap((c) => [c.entity.name, ...c.entity.aliases]),
    attributes: subjects.filter((c) => c.role === "PRIMARY").flatMap((c) => verifiedAttributes(c.entity.factSummary)),
    description: [r.summary, ...r.contentEntities.map((c) => c.entity.name)].join(" "),
    // A bag with no shown filing is still known not to be a computer: it never answers "laptops".
    types: shownTypes(r.productName, r.brand, filed(r).categorySlug ?? (notAComputer(r.productName, r.brand) ? "carried-goods" : null), filed(r).subcategorySlug),
  };
}

/** LATEST_FIRST, for rows merged from several queries. */
function latestOrder(a: SearchRow, b: SearchRow): number {
  return (b.publishedAt?.getTime() ?? 0) - (a.publishedAt?.getTime() ?? 0) || a.id.localeCompare(b.id);
}

/** One review per product; guides and comparisons are each their own content. */
function productKey(r: SearchRow): string {
  if (r.kind !== "REVIEW") return r.id;
  return r.contentEntities.find((c) => c.role === "PRIMARY")?.productEntityId ?? nameSellerKey(r.productName, r.source);
}

/**
 * Published content for a query, ranked (lib/public/rank.ts). `related`: items of another product
 * type that only mention the query in their summary, returned only when there is no real result.
 */
export async function searchReviewsRanked(q: string, take = 30, opts: { type?: SearchKind | null } = {}): Promise<{ rows: ReviewCard[]; related: ReviewCard[] }> {
  const parsed = parseQuery(q);
  if (!parsed.terms.length) return { rows: [], related: [] };
  const kinds = kindsFor(opts.type);
  const base: Prisma.NormalizedReviewWhereInput = { status: "PUBLISHED", ...(kinds ? { AND: [await kindsWhere(kinds)] } : {}) };
  const { type } = parsed;
  const typed = (term: string) => (type?.terms.includes(term) ? typeFilings(type, categoryIs) : []);
  const find = (where: Prisma.NormalizedReviewWhereInput, limit: number) => db.normalizedReview.findMany({ where: { AND: [base, where] }, orderBy: LATEST_FIRST, take: limit, select: searchSelect });
  // Name and type matches are fetched on their own, so newer summary mentions can never push them past a limit.
  const found = await Promise.all([
    find({ AND: parsed.terms.map((t) => ({ OR: [...namedIn(t), ...typed(t)] })) }, 300),
    type ? find({ OR: typeFilings(type, categoryIs) }, 500) : Promise.resolve([]),
    find({ AND: parsed.terms.map((t) => ({ OR: [...namedIn(t), ...typed(t), ...termVariants(t).map((v) => ({ summary: contains(v) }))] })) }, 100),
  ]);
  const merged = [...new Map(found.flat().map((r) => [r.id, asShown(r)])).values()].sort(latestOrder);
  const ranked = rankItems(parsed, merged, searchItem);
  const cards = (rows: SearchRow[]): ReviewCard[] =>
    dedupeBy(rows, productKey)
      .slice(0, take)
      // Only the card's own columns go on (the data cache stores them).
      .map((r) => {
        const primary = r.contentEntities.filter((c) => c.role === "PRIMARY").slice(0, 1).map((c) => ({ role: c.role }));
        return { ...r, entities: r.entities && { source: r.entities.source }, contentEntities: primary };
      });
  // A search for a computer or phone ("laptop"): a bag carrying the word in its name is related, never a result.
  const askedDevice = Boolean(parsed.type?.targets.some((t) => t.category && COMPUTER_CATEGORIES.has(t.category))) && parsed.terms.every((t) => parsed.type!.terms.includes(t));
  const carried = (r: SearchRow) => askedDevice && notAComputer(r.productName, r.brand);
  const rows = cards(ranked.main.filter((r) => !carried(r)));
  return { rows, related: rows.length ? [] : cards([...ranked.main.filter(carried), ...ranked.related]) };
}

export async function searchReviews(q: string, take = 30, opts: { type?: SearchKind | null } = {}) {
  return (await searchReviewsRanked(q, take, opts)).rows;
}

export async function publishedReviews(page: number, pageSize = 24, type?: SearchKind | null) {
  const kinds = kindsFor(type);
  const where: Prisma.NormalizedReviewWhereInput = { status: "PUBLISHED", ...(kinds ? { AND: [await kindsWhere(kinds)] } : {}) };
  const [total, rows] = await Promise.all([
    db.normalizedReview.count({ where }),
    db.normalizedReview.findMany({ where, orderBy: LATEST_FIRST, skip: (page - 1) * pageSize, take: pageSize, select: cardSelect }),
  ]);
  return { total, rows: rows.map(asShown), pages: Math.max(1, Math.ceil(total / pageSize)) };
}

/**
 * Trending = most real page views of published review pages in the last `days` days.
 * Reviews below TRENDING_MIN_VIEWS are excluded so a single visit never "trends".
 */
export async function trendingReviews(days = 7, take = 6) {
  const since = new Date(Date.now() - days * 86_400_000);
  const rows = await db.analyticsEvent.groupBy({
    by: ["path"],
    where: { event: "page_view", createdAt: { gte: since }, path: { startsWith: "/review/" } },
    _count: { _all: true },
    orderBy: { _count: { path: "desc" } },
    take: 50,
  });
  const ranked = rows.filter((r) => r.path && r._count._all >= TRENDING_MIN_VIEWS).map((r) => ({ slug: r.path!.slice("/review/".length), views: r._count._all }));
  if (!ranked.length) return [];
  const reviews = await db.normalizedReview.findMany({ where: { status: "PUBLISHED", slug: { in: ranked.map((r) => r.slug) } }, select: cardSelect });
  const bySlug = new Map(reviews.map((r) => [r.slug, r]));
  return ranked.flatMap((r) => (bySlug.has(r.slug) ? [{ review: asShown(filed(bySlug.get(r.slug)!)), views: r.views }] : [])).slice(0, take);
}

export type Suggestion = { slug: string; title: string; productName: string; brand: string | null; categorySlug: string | null; image: string; kind: "REVIEW" | "AI_GUIDE" | "COMPARISON" | "BUYING_GUIDE" };

/** Instant search suggestions (published reviews only). */
export async function suggest(q: string, take = 6): Promise<Suggestion[]> {
  const [rows, comparisons] = await Promise.all([searchReviews(q, take), comparisonImages()]);
  return rows.map(filed).map((r) => ({ slug: r.slug, title: r.canonicalTitle, productName: r.productName, brand: r.brand, categorySlug: r.categorySlug, image: cardImage(r, comparisons).url, kind: r.kind }));
}

export const publishedGuides = cache(async (page = 1, pageSize = 24) => {
  // Source buying guides and our AI-assisted guides (each labelled on its card).
  const where: Prisma.NormalizedReviewWhereInput = { status: "PUBLISHED", AND: [await kindsWhere(["AI_GUIDE", "BUYING_GUIDE"])] };
  const [total, rows] = await Promise.all([
    db.normalizedReview.count({ where }),
    db.normalizedReview.findMany({ where, orderBy: LATEST_FIRST, skip: (page - 1) * pageSize, take: pageSize, select: cardSelect }),
  ]);
  return { total, rows: rows.map(asShown), pages: Math.max(1, Math.ceil(total / pageSize)) };
});

export async function latestByKind(kind: ContentKind | ContentKind[], take = 6, categorySlug?: string) {
  const rows = await db.normalizedReview.findMany({ where: { status: "PUBLISHED", AND: [await kindsWhere(Array.isArray(kind) ? kind : [kind])], ...(categorySlug ? categoryIs(categorySlug) : {}) }, orderBy: LATEST_FIRST, take, select: cardSelect });
  return rows.map((r) => asShown(filed(r)));
}

/** One row per published review with a fresh commerce offer (its best fresh price). */
export type DealRow = { offerId: string; seller: string; sellerType: string; price: number | null; currency: string | null; availability: string | null; observedAt: Date; affiliated: boolean; review: ReviewCard };

/** Fresh offers per category and the newest observation, without loading full cards. */
export async function dealLedgerSummary(): Promise<{ counts: Map<string, number>; newest: Date | null }> {
  const offers = await publishedFreshOffers();
  const counts = new Map<string, number>();
  let newest: Date | null = null;
  for (const o of offers) {
    if (o.review.categorySlug) counts.set(o.review.categorySlug, (counts.get(o.review.categorySlug) ?? 0) + 1);
    const at = new Date(o.observedAt);
    if (!newest || at > newest) newest = at;
  }
  return { counts, newest };
}

/** Published reviews whose PRIMARY product has a fresh commerce price, newest observation first. */
export async function freshDealRows({ categorySlug, merchant, q, take = 60 }: { categorySlug?: string; merchant?: string; q?: string; take?: number } = {}): Promise<DealRow[]> {
  const terms = (q ?? "")
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length >= 2)
    .slice(0, 6);
  const offers = (await publishedFreshOffers({ categorySlug })).filter((o) => !merchant || o.seller === merchant);
  if (!offers.length) return [];
  const cards = await db.normalizedReview.findMany({ where: { id: { in: offers.map((o) => o.review.id) }, status: "PUBLISHED" }, select: cardSelect });
  const byId = new Map(cards.map((c) => [c.id, asShown(c)]));
  const rows: DealRow[] = [];
  for (const o of offers) {
    const card = byId.get(o.review.id);
    if (!card) continue;
    const hay = `${card.productName} ${card.brand ?? ""} ${card.canonicalTitle}`.toLowerCase();
    if (terms.some((t) => !hay.includes(t))) continue;
    rows.push({ offerId: o.id, seller: o.seller, sellerType: o.sellerType, price: o.price, currency: o.currency, availability: o.availability, observedAt: new Date(o.observedAt), affiliated: o.affiliated, review: card });
    if (rows.length >= take) break;
  }
  return rows;
}

/** Sellers that currently have at least one fresh price on a published review, for the deals filter. */
export async function dealMerchants() {
  const counts = new Map<string, number>();
  for (const o of await publishedFreshOffers()) counts.set(o.seller, (counts.get(o.seller) ?? 0) + 1);
  return [...counts.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

/**
 * Published reviews that had commerce offers whose prices are no longer recent (deal status
 * STALE at the last check). Only the last check date is public.
 */
export async function lapsedOffers(take = 12, categorySlug?: string) {
  return db.normalizedReview.findMany({
    where: { status: "PUBLISHED", AND: [await kindsWhere(["REVIEW"])], dealStatus: "STALE", ...(categorySlug ? categoryIs(categorySlug) : {}) },
    orderBy: [{ dealCheckedAt: "desc" }, { id: "asc" }],
    take,
    select: { ...cardSelect, dealCheckedAt: true },
  });
}

/** Real facet values for a set of published reviews, with counts. */
export async function facetCounts(where: Prisma.NormalizedReviewWhereInput) {
  const [tags, brands, subs] = await Promise.all([
    db.reviewCategoryAssignment.groupBy({ by: ["categoryTagId", "tagType"], where: { active: true, tagType: "PRICE_TIER", review: { status: "PUBLISHED", ...where } }, _count: { _all: true } }),
    db.normalizedReview.groupBy({ by: ["brandSlug", "brand"], where: { status: "PUBLISHED", brandSlug: { not: null }, ...where }, _count: { _all: true } }),
    db.normalizedReview.groupBy({ by: ["subcategorySlug"], where: { status: "PUBLISHED", subcategorySlug: { not: null }, ...where }, _count: { _all: true } }),
  ]);
  // Platforms and use cases are counted only where they may still be shown (lib/public/platforms.ts).
  const [shownPlatforms, shownIntents] = await Promise.all([evidencedPlatforms(where), evidencedIntents(where)]);
  for (const [tagType, shown] of [["PLATFORM", shownPlatforms], ["INTENT", shownIntents]] as const) {
    const n = new Map<string, number>();
    for (const a of shown) n.set(a.categoryTagId, (n.get(a.categoryTagId) ?? 0) + 1);
    tags.push(...[...n].map(([categoryTagId, count]) => ({ categoryTagId, tagType, _count: { _all: count } })));
  }
  const tagRows = tags.length ? await db.categoryTag.findMany({ where: { id: { in: tags.map((t) => t.categoryTagId) } }, select: { id: true, slug: true, name: true, sortOrder: true } }) : [];
  const byId = new Map(tagRows.map((t) => [t.id, t]));
  const of = (type: "INTENT" | "PLATFORM" | "PRICE_TIER") =>
    tags
      .filter((t) => t.tagType === type && byId.has(t.categoryTagId))
      .map((t) => ({ ...byId.get(t.categoryTagId)!, count: t._count._all }))
      .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name))
      .map(({ slug, name, count }) => ({ slug, name, count }));
  return {
    intent: of("INTENT"),
    platform: of("PLATFORM"),
    tier: of("PRICE_TIER"),
    // One entry per brand slug: two spellings of a name are one filter, so its count is what the filter lists.
    brand: [...brands.sort((a, b) => b._count._all - a._count._all).reduce((m, b) => m.set(b.brandSlug!, { slug: b.brandSlug!, name: m.get(b.brandSlug!)?.name ?? b.brand ?? b.brandSlug!, count: (m.get(b.brandSlug!)?.count ?? 0) + b._count._all }), new Map<string, { slug: string; name: string; count: number }>()).values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
    sub: subs.map((s) => ({ slug: s.subcategorySlug!, count: s._count._all })),
  };
}

export type NavFeed = {
  category: string;
  latest: Array<{ slug: string; title: string; image: string }>;
  guides: Array<{ slug: string; title: string }>;
  deals: Array<{ slug: string; productName: string; merchant: string; price: number | null; currency: string | null; observedAt: string }>;
  trending: Array<{ slug: string; title: string; views: number }>;
  counts: Record<string, number>;
  total: number;
  /** The total split by kind, e.g. "0 reviews, 2 articles". */
  summary: string;
};

/** Mega-menu feed for one category: everything is real published data (may be empty). */
export async function navFeed(categorySlug: string): Promise<NavFeed> {
  const [latest, guides, deals, trending, subs, kinds] = await Promise.all([
    latestByKind(["REVIEW", "AI_GUIDE", "BUYING_GUIDE"], 3, categorySlug),
    latestByKind(["AI_GUIDE", "BUYING_GUIDE"], 3, categorySlug),
    freshDealRows({ categorySlug, take: 3 }),
    trendingReviews(7, 30),
    db.normalizedReview.groupBy({ by: ["subcategorySlug"], where: { status: "PUBLISHED", ...categoryIs(categorySlug) }, _count: { _all: true } }),
    publishedCounts(),
  ]);
  const counts: Record<string, number> = {};
  for (const s of subs) if (s.subcategorySlug) counts[s.subcategorySlug] = s._count._all;
  const here = kinds.of(categorySlug);
  const comparisons = await comparisonImages();
  const total = here.total;
  return {
    summary: countSummary(here),
    category: categorySlug,
    latest: latest.map((r) => ({ slug: r.slug, title: r.kind === "REVIEW" ? r.productName : r.canonicalTitle, image: cardImage(r, comparisons).url })),
    guides: guides.filter((g) => !latest.some((r) => r.id === g.id)).map((r) => ({ slug: r.slug, title: r.canonicalTitle })),
    deals: deals.map((d) => ({ slug: d.review.slug, productName: d.review.productName, merchant: d.seller, price: d.price, currency: d.currency, observedAt: new Date(d.observedAt).toISOString() })),
    trending: trending.filter((t) => t.review.categorySlug === categorySlug).slice(0, 3).map((t) => ({ slug: t.review.slug, title: t.review.productName, views: t.views })),
    counts,
    total,
  };
}

/** Products/services with published content that match the query (name, brand, alias or product type), best first. */
export async function searchProducts(q: string, take = 8) {
  const parsed = parseQuery(q);
  if (!parsed.terms.length) return [];
  const { type } = parsed;
  const published: Prisma.ProductEntityWhereInput = { content: { some: { review: { status: "PUBLISHED" } } } };
  const key = entityKey(q.trim());
  const find = (where: Prisma.ProductEntityWhereInput) =>
    db.productEntity.findMany({
      where: { AND: [published, where] },
      orderBy: [{ name: "asc" }, { id: "asc" }],
      take: 500,
      select: { id: true, slug: true, name: true, brand: true, aliases: true, categorySlug: true, subcategorySlug: true, factSummary: true, _count: { select: { content: { where: { review: { status: "PUBLISHED" } } } } } },
    });
  const found = await Promise.all([
    find({ OR: [{ matchKey: key }, { aliasKeys: { has: key } }, { AND: parsed.terms.map((t) => ({ OR: [...termVariants(t).flatMap((v) => [{ name: contains(v) }, { brand: contains(v) }]), { matchKey: entityKey(t) }, { aliasKeys: { has: entityKey(t) } }, ...(type?.terms.includes(t) ? typeFilings(type, productCategoryIs) : [])] })) }] }),
    type ? find({ OR: typeFilings(type, productCategoryIs) }) : Promise.resolve([]),
  ]);
  const merged = [...new Map(found.flat().map((p) => [p.id, p])).values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const ranked = rankItems(parsed, merged, (p) => ({ name: p.name, brand: p.brand, aliases: p.aliases, attributes: verifiedAttributes(p.factSummary), types: shownTypes(p.name, p.brand, filed(p).categorySlug, p.subcategorySlug) }));
  return ranked.main.slice(0, take).map(filed).map(({ slug, name, brand, categorySlug, _count }) => ({ slug, name, brand, categorySlug, _count }));
}

function editDistance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 3) return 99;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length];
}

/**
 * Typo tolerance: when a search finds nothing, the closest published product, brand or category
 * name within a small edit distance ("nordvnp" → "NordVPN"). Only names that exist are suggested.
 */
export async function didYouMean(q: string): Promise<string | null> {
  const term = q.trim().toLowerCase();
  if (term.length < 3 || term.length > 40) return null;
  const [entities, brands] = await Promise.all([
    db.productEntity.findMany({ where: { content: { some: { review: { status: "PUBLISHED" } } } }, select: { name: true }, take: 2000 }),
    db.normalizedReview.findMany({ where: { status: "PUBLISHED", brand: { not: null } }, distinct: ["brand"], select: { brand: true }, take: 500 }),
  ]);
  const names = [...entities.map((e) => e.name), ...brands.map((b) => b.brand!), ...CATEGORIES.map((c) => c.name)];
  const limit = term.length <= 5 ? 1 : 2;
  let best: { name: string; d: number } | null = null;
  for (const name of names) {
    const d = editDistance(term, name.toLowerCase());
    if (d > 0 && d <= limit && (!best || d < best.d)) best = { name, d };
  }
  return best?.name ?? null;
}

export type SearchGroups = {
  reviews: Suggestion[];
  comparisons: Suggestion[];
  products: Array<{ name: string; href: string; count: number }>;
  guides: Suggestion[];
  deals: Suggestion[];
  categories: Array<{ slug: string; name: string; href: string; parent: string | null }>;
  brands: Array<{ name: string; href: string; count: number }>;
};

/** Grouped instant search across reviews, guides, deals, categories and brands. */
export async function searchGroups(q: string): Promise<SearchGroups> {
  const term = q.trim().toLowerCase();
  const [rows, fresh, comparisons] = await Promise.all([searchReviews(q, 24), publishedFreshOffers(), comparisonImages()]);
  const priced = new Set(fresh.map((o) => o.review.id));
  const toS = (row: ReviewCard, r = filed(row)): Suggestion => ({ slug: r.slug, title: r.canonicalTitle, productName: r.productName, brand: r.brand, categorySlug: r.categorySlug, image: cardImage(r, comparisons).url, kind: r.kind });
  const categories: SearchGroups["categories"] = [];
  for (const c of CATEGORIES) {
    if (c.name.toLowerCase().includes(term) || c.aliases.some((a) => a.includes(term))) categories.push({ slug: c.slug, name: c.name, href: `/category/${c.slug}`, parent: null });
    for (const s of c.subcategories) if (s.name.toLowerCase().includes(term)) categories.push({ slug: s.slug, name: s.name, href: `/category/${c.slug}?sub=${s.slug}`, parent: c.name });
  }
  const brandCounts = new Map<string, { name: string; slug: string | null; count: number }>();
  for (const r of rows) {
    if (!r.brand || !r.brand.toLowerCase().includes(term)) continue;
    const key = r.brandSlug ?? r.brand.toLowerCase();
    const cur = brandCounts.get(key) ?? { name: r.brand, slug: r.brandSlug, count: 0 };
    cur.count++;
    brandCounts.set(key, cur);
  }
  const eligible = new Set(brandCounts.size ? (await eligibleBrands()).map((b) => b.slug) : []);
  // A brand's number is everything published under it (what its page lists), not how many search rows named it.
  const slugs = [...brandCounts.values()].flatMap((b) => b.slug ?? []);
  const totals = slugs.length ? await db.normalizedReview.groupBy({ by: ["brandSlug"], where: { status: "PUBLISHED", brandSlug: { in: slugs } }, _count: { _all: true } }) : [];
  for (const b of brandCounts.values()) b.count = totals.find((t) => t.brandSlug === b.slug)?._count._all ?? b.count;
  // A brand page exists only for brands with enough reviews; otherwise search for the brand.
  const brands = [...brandCounts.values()].slice(0, 3).map((b) => ({ name: b.name, count: b.count, href: b.slug && eligible.has(b.slug) ? `/brand/${b.slug}` : `/search?q=${encodeURIComponent(b.name)}` }));
  const products = await searchProducts(q, 4);
  return {
    reviews: rows.filter((r) => r.kind === "REVIEW").slice(0, 5).map((r) => toS(r)),
    comparisons: rows.filter((r) => r.kind === "COMPARISON").slice(0, 3).map((r) => toS(r)),
    products: products.map((p) => ({ name: p.name, href: `/product/${p.slug}`, count: p._count.content })),
    guides: rows.filter((r) => r.kind === "AI_GUIDE" || r.kind === "BUYING_GUIDE").slice(0, 3).map((r) => toS(r)),
    deals: rows.filter((r) => priced.has(r.id)).slice(0, 3).map((r) => toS(r)),
    categories: categories.slice(0, 4),
    brands,
  };
}

/** Two recent published products that can be compared, with the facts we actually store. */
export async function comparePair() {
  const recent = await db.normalizedReview.findMany({ where: { status: "PUBLISHED", AND: [await kindsWhere(["REVIEW"])], categorySlug: { not: null } }, orderBy: LATEST_FIRST, take: 24, select: compareSelect });
  const pair = comparableSet(recent.map(toCompareCandidate), 2);
  if (!pair.length) return null;
  const rows = await db.normalizedReview.findMany({
    where: { id: { in: pair } },
    select: { ...cardSelect, entities: { select: { source: true, platform: true, confidences: true, overrides: true, deviceType: true, useCase: true, modelNumber: true } }, assignments: { where: { active: true, tagType: "PRICE_TIER", isPrimary: true }, take: 1, select: { categoryTag: { select: { name: true } } } } },
  });
  return pair.map((id) => rows.find((r) => r.id === id)!).filter(Boolean);
}

/** Stored counts shown on the trust section. Nothing here is estimated. */
export async function trustStats() {
  const [counts, prices, categories] = await Promise.all([publishedCounts(), reviewedPriceStats(), categoryCounts()]);
  return {
    published: counts.all.reviews,
    comparisons: counts.all.comparisons,
    guides: counts.all.guides,
    /** Distinct reviewed products with a current exact price (starting and subscription prices are not counted). */
    pricedProducts: prices.products,
    /** Current price observations of those products, all made within the freshness window. */
    pricesChecked: prices.observations,
    priceWindowHours: prices.windowHours,
    categoriesCovered: categories.filter((c) => c.count > 0).length,
  };
}

/** Per-category counts of published reviews, guides and products with a fresh price (all stored data). */
export const categoryLedger = cache(async () => {
  const [counts, deals] = await Promise.all([publishedCounts(), publishedFreshOffers()]);
  return CATEGORIES.map((c) => {
    const { reviews, comparisons, guides } = counts.of(c.slug);
    return { slug: c.slug, name: c.name, description: c.description, reviews, comparisons, guides, deals: deals.filter((d) => d.review.categorySlug === c.slug).length };
  });
});
