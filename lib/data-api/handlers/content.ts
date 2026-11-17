import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { currentProductData, textRightsFor, type ProductData } from "@/lib/pipeline/render-model";
import { BRAND_PAGE_MIN_REVIEWS, brandPageEligible, eligibleBrands, facetCounts } from "@/lib/public/queries";
import { CATEGORIES, CATEGORY_BY_SLUG, DEPARTMENTS, categoryName, subcategoryName } from "@/lib/taxonomy/definitions";
import { paragraphs } from "@/lib/util/text";
import { CARD_SELECT, LATEST, PUBLISHED, cleanText, kindParam, kindWhere, pageMeta, publicImage, publicKind, site, stripExternalLinks, textWhere, toCard } from "../content-shared";
import { ApiError, type RouteDef } from "../types";
import { iso, paging, slugParam, textParam } from "../util";

const notFound = (what: string) => new ApiError(404, "not_found", `No published ${what} with that slug.`);
const requireSlug = (v: string | undefined) => slugParam(v) ?? (() => { throw notFound("item"); })();

/** A page of published content cards for any extra filter. */
async function cardsPage(query: URLSearchParams, extra: Prisma.NormalizedReviewWhereInput = {}) {
  const { page, pageSize, skip, take } = paging(query);
  const where: Prisma.NormalizedReviewWhereInput = { AND: [PUBLISHED, extra] };
  const [rows, total] = await Promise.all([db.normalizedReview.findMany({ where, orderBy: LATEST, skip, take, select: CARD_SELECT }), db.normalizedReview.count({ where })]);
  return { cards: rows.map(toCard), meta: pageMeta(page, pageSize, total) };
}

const departmentName = (slug: string) => DEPARTMENTS.find((d) => d.slug === slug)?.name ?? slug;

// ── content ────────────────────────────────────────────────────────────────

const listContent: RouteDef["handler"] = async ({ query }) => {
  const kind = kindParam(query.get("kind"));
  const category = slugParam(query.get("category"), "category");
  const brand = slugParam(query.get("brand"), "brand");
  const q = textParam(query.get("q"));
  const and: Prisma.NormalizedReviewWhereInput[] = [];
  if (kind) and.push(kindWhere(kind));
  if (category) and.push({ categorySlug: category });
  if (brand) and.push({ brandSlug: brand });
  if (q) and.push(textWhere(q));
  const { cards, meta } = await cardsPage(query, and.length ? { AND: and } : {});
  return { data: cards, meta };
};

const getContent: RouteDef["handler"] = async ({ params }) => {
  const slug = requireSlug(slugParam(params.slug));
  const r = await db.normalizedReview.findFirst({
    where: { slug, ...PUBLISHED },
    select: {
      ...CARD_SELECT,
      body: true,
      source: true,
      sourceData: true,
      assignments: { where: { active: true }, orderBy: [{ isPrimary: "desc" }, { confidence: "desc" }], select: { tagType: true, isPrimary: true, categoryTag: { select: { slug: true, name: true } } } },
      contentEntities: { orderBy: { position: "asc" }, select: { role: true, entity: { select: { slug: true, name: true, brand: true } } } },
    },
  });
  if (!r) throw notFound("item");
  // Same rights rule as the review page: full text only where we may republish it; otherwise the summary only.
  const rights = r.contentRewritten ? "FULL" : await textRightsFor(r.source);
  const full = rights === "FULL";
  const paras = full ? paragraphs(stripExternalLinks(r.body)) : [];
  const pd = (r.sourceData ?? {}) as { pros?: unknown; cons?: unknown };
  const list = (v: unknown) => (full && Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && cleanText(x) !== null).map((x) => stripExternalLinks(x).trim()).filter(Boolean).slice(0, 8) : []);
  const tags = (type: string) => r.assignments.filter((a) => a.tagType === type).map((a) => ({ slug: a.categoryTag.slug, name: a.categoryTag.name }));
  const image = publicImage(r);
  const card = toCard(r);
  return {
    data: {
      ...card,
      kind: publicKind(r.kind, r.generationMeta),
      category: r.categorySlug ? { slug: r.categorySlug, name: categoryName(r.categorySlug) ?? r.categorySlug } : null,
      subcategory: r.subcategorySlug ? { slug: r.subcategorySlug, name: subcategoryName(r.categorySlug, r.subcategorySlug) ?? r.subcategorySlug } : null,
      intents: tags("INTENT").slice(0, 4),
      platforms: tags("PLATFORM").slice(0, 4),
      priceTier: tags("PRICE_TIER")[0] ?? null,
      products: r.contentEntities.map((c) => ({ slug: c.entity.slug, name: c.entity.name, brand: c.entity.brand, role: c.role.toLowerCase(), url: site(`/product/${c.entity.slug}`) })),
      images: [{ url: image.url, alt: image.alt, width: image.width, height: image.height, representative: image.representative, isPlaceholder: image.isPlaceholder }],
      bodyAvailable: full && paras.length > 0,
      body: full ? paras.join("\n\n") : null,
      bodyParagraphs: paras,
      pros: list(pd.pros),
      cons: list(pd.cons),
    },
  };
};

// ── categories ─────────────────────────────────────────────────────────────

const listCategories: RouteDef["handler"] = async () => {
  const rows = await db.normalizedReview.groupBy({ by: ["categorySlug"], where: { ...PUBLISHED, categorySlug: { not: null } }, _count: { _all: true } });
  const counts = new Map(rows.map((r) => [r.categorySlug!, r._count._all]));
  return { data: CATEGORIES.map((c) => ({ slug: c.slug, name: c.name, description: c.description, department: { slug: c.department, name: departmentName(c.department) }, publishedCount: counts.get(c.slug) ?? 0, url: site(`/category/${c.slug}`) })), meta: { total: CATEGORIES.length } };
};

const getCategory: RouteDef["handler"] = async ({ params, query }) => {
  const slug = requireSlug(slugParam(params.slug));
  const def = CATEGORY_BY_SLUG.get(slug);
  if (!def) throw notFound("category");
  const [facets, page] = await Promise.all([facetCounts({ categorySlug: slug }), cardsPage(query, { categorySlug: slug })]);
  const subs = new Map(facets.sub.map((s) => [s.slug, s.count]));
  return {
    data: {
      slug: def.slug,
      name: def.name,
      description: def.description,
      department: { slug: def.department, name: departmentName(def.department) },
      publishedCount: page.meta.total,
      url: site(`/category/${def.slug}`),
      subcategories: def.subcategories.filter((s) => !s.legacy || subs.has(s.slug)).map((s) => ({ slug: s.slug, name: s.name, publishedCount: subs.get(s.slug) ?? 0 })),
      facets: { intents: facets.intent, platforms: facets.platform, priceTiers: facets.tier, brands: facets.brand.slice(0, 50) },
      content: page.cards,
    },
    meta: page.meta,
  };
};

// ── brands ─────────────────────────────────────────────────────────────────

/** Display names for brand slugs (the most common spelling among published content). */
async function brandNames(slugs: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!slugs.length) return out;
  const rows = await db.normalizedReview.groupBy({ by: ["brandSlug", "brand"], where: { ...PUBLISHED, brandSlug: { in: slugs }, brand: { not: null } }, _count: { _all: true } });
  const best = new Map<string, number>();
  for (const r of rows) {
    if (!r.brandSlug || !r.brand || (best.get(r.brandSlug) ?? 0) >= r._count._all) continue;
    best.set(r.brandSlug, r._count._all);
    out.set(r.brandSlug, r.brand);
  }
  return out;
}

const listBrands: RouteDef["handler"] = async ({ query }) => {
  const { page, pageSize, skip, take } = paging(query);
  const q = textParam(query.get("q"))?.toLowerCase();
  const all = (await eligibleBrands()).sort((a, b) => b.count - a.count || a.slug.localeCompare(b.slug));
  const names = await brandNames(all.map((b) => b.slug));
  const rows = all.map((b) => ({ slug: b.slug, name: names.get(b.slug) ?? b.slug, publishedCount: b.count, updatedAt: iso(b.updatedAt), url: site(`/brand/${b.slug}`) })).filter((b) => !q || b.name.toLowerCase().includes(q) || b.slug.includes(q));
  return { data: rows.slice(skip, skip + take), meta: { ...pageMeta(page, pageSize, rows.length), minPublishedContent: BRAND_PAGE_MIN_REVIEWS } };
};

const getBrand: RouteDef["handler"] = async ({ params, query }) => {
  const slug = requireSlug(slugParam(params.slug));
  const { eligible, count } = await brandPageEligible(slug);
  if (!eligible) throw notFound("brand");
  const [names, page] = await Promise.all([brandNames([slug]), cardsPage(query, { brandSlug: slug })]);
  return { data: { slug, name: names.get(slug) ?? slug, publishedCount: count, url: site(`/brand/${slug}`), content: page.cards }, meta: page.meta };
};

// ── products ───────────────────────────────────────────────────────────────

const HAS_PUBLISHED = { content: { some: { review: { status: "PUBLISHED" } } } } satisfies Prisma.ProductEntityWhereInput;
const PRODUCT_SELECT = { slug: true, name: true, brand: true, brandSlug: true, categorySlug: true, subcategorySlug: true, officialStatus: true, factSummary: true, updatedAt: true, _count: { select: { content: { where: { review: { status: "PUBLISHED" } } } } } } satisfies Prisma.ProductEntitySelect;
type ProductRow = Prisma.ProductEntityGetPayload<{ select: typeof PRODUCT_SELECT }>;

/** Price, availability and link facts belong to the commerce routes / are never exposed as facts here. */
const EXCLUDED_FACT_FIELDS = new Set(["price", "listPrice", "currency", "availability", "retailer", "retailerUrl", "officialUrl"]);
const hasUrl = (v: unknown): boolean => (Array.isArray(v) ? v.some(hasUrl) : typeof v === "string" && /https?:\/\/|www\./i.test(v));

/** The stored, already-resolved summary: undisputed values only, no source names or links. */
function publicFacts(summary: unknown) {
  const s = summary as { fields?: ProductData["fields"] } | null;
  if (!s?.fields) return {};
  const fields: ProductData["fields"] = {};
  for (const [k, f] of Object.entries(s.fields)) if ((f.status === "VERIFIED" || f.status === "SUPPORTED") && (typeof f.value === "string" || typeof f.value === "number" || typeof f.value === "boolean") && !EXCLUDED_FACT_FIELDS.has(k) && !hasUrl(f.value)) fields[k] = f;
  const current = currentProductData({ fields, priceTier: null, platform: null });
  return Object.fromEntries(Object.entries(current?.fields ?? {}).map(([k, f]) => [k, { value: f.value, unit: f.unit ?? null, status: f.status, observedAt: f.observedAt }]));
}

const productCard = (p: ProductRow) => ({
  slug: p.slug,
  name: p.name,
  brand: p.brand,
  brandSlug: p.brandSlug,
  categorySlug: p.categorySlug,
  subcategorySlug: p.subcategorySlug,
  // Only a verified match is ever labelled official.
  officialStatus: p.officialStatus === "VERIFIED" ? "VERIFIED" : null,
  publishedContentCount: p._count.content,
  factSummary: publicFacts(p.factSummary),
  updatedAt: iso(p.updatedAt),
  url: site(`/product/${p.slug}`),
});

const listProducts: RouteDef["handler"] = async ({ query }) => {
  const { page, pageSize, skip, take } = paging(query);
  const category = slugParam(query.get("category"), "category");
  const brand = slugParam(query.get("brand"), "brand");
  const q = textParam(query.get("q"));
  const where: Prisma.ProductEntityWhereInput = { ...HAS_PUBLISHED, ...(category ? { categorySlug: category } : {}), ...(brand ? { brandSlug: brand } : {}), ...(q ? { name: { contains: q, mode: "insensitive" } } : {}) };
  const [rows, total] = await Promise.all([db.productEntity.findMany({ where, orderBy: [{ name: "asc" }, { id: "asc" }], skip, take, select: PRODUCT_SELECT }), db.productEntity.count({ where })]);
  return { data: rows.map(productCard), meta: pageMeta(page, pageSize, total) };
};

const getProduct: RouteDef["handler"] = async ({ params, query }) => {
  const slug = requireSlug(slugParam(params.slug));
  const p = await db.productEntity.findFirst({ where: { slug, ...HAS_PUBLISHED }, select: { ...PRODUCT_SELECT, id: true } });
  if (!p) throw notFound("product");
  const page = await cardsPage(query, { contentEntities: { some: { productEntityId: p.id } } });
  return { data: { ...productCard(p), content: page.cards }, meta: page.meta };
};

export const contentRoutes: RouteDef[] = [
  { path: "/content", description: "Published reviews, comparisons, buying guides and articles (cards), newest first. Published content only.", query: ["kind=review|comparison|guide|article", "category=<category slug>", "brand=<brand slug>", "q=<text in title, product or summary>", "page", "pageSize (max 100)"], handler: listContent },
  { path: "/content/:slug", description: "One published item in full: summary, body (only where the site shows the full text), images, tags, covered products, pros and cons, and its site URL. 404 when not published.", handler: getContent },
  { path: "/categories", description: "Every category with its department and published content count.", handler: listCategories },
  { path: "/categories/:slug", description: "One category: subcategory, intent, platform, price-tier and brand facets with counts, and its latest published content cards.", query: ["page", "pageSize (max 100)"], handler: getCategory },
  { path: "/brands", description: "Brands the site shows a page for (at least the minimum published content), with published counts.", query: ["q=<text in brand name>", "page", "pageSize (max 100)"], handler: listBrands },
  { path: "/brands/:slug", description: "One brand with its published content cards.", query: ["page", "pageSize (max 100)"], handler: getBrand },
  { path: "/products", description: "Products that have published content: name, brand, category, officialStatus (only when VERIFIED) and a fact summary of undisputed values.", query: ["category=<category slug>", "brand=<brand slug>", "q=<text in product name>", "page", "pageSize (max 100)"], handler: listProducts },
  { path: "/products/:slug", description: "One product with its fact summary (undisputed values, no sources or prices) and its published content cards.", query: ["page", "pageSize (max 100)"], handler: getProduct },
];
