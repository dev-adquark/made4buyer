import { config } from "@/lib/config";
import { publicKind, stripExternalLinks } from "./content-shared";
import { db } from "@/lib/db";
import { CATEGORIES } from "@/lib/taxonomy/definitions";
import { searchCommerce } from "@/lib/public/search";
import { searchProducts, searchReviews, eligibleBrands } from "@/lib/public/queries";

/** Saved-data search for GET /search: database reads only, never a live price search or any outside call. */

export const GROUP_CAP = 20;
const APIFY_WINDOW_DAYS = 16; // days an engine-scraped row stays visible (same as the site)
const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000);

const words = (q: string, min = 2) => [...new Set(q.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= min))].slice(0, 6);
const forms = (w: string) => (w.length > 3 && w.endsWith("s") ? [w, w.slice(0, -1)] : [w]);
const clip = (s: string | null | undefined, n: number) => (s ? (s.length > n ? `${s.slice(0, n - 1)}…` : s) : null);
type Group<T> = { total: number; items: T[] };
const group = <T>(all: T[]): Group<T> => ({ total: all.length, items: all.slice(0, GROUP_CAP) });

async function content(q: string) {
  const rows = await searchReviews(q, 100);
  return group(rows.map((r) => ({ slug: r.slug, path: `/review/${r.slug}`, title: r.canonicalTitle, kind: publicKind(r.kind, r.generationMeta), productName: r.productName, brand: r.brand, categorySlug: r.categorySlug, summary: clip(stripExternalLinks(r.summary), 300), publishedAt: r.publishedAt?.toISOString() ?? null })));
}

async function products(q: string) {
  const rows = await searchProducts(q, 100);
  return group(rows.map((p) => ({ slug: p.slug, path: `/product/${p.slug}`, name: p.name, brand: p.brand, categorySlug: p.categorySlug, publishedItems: p._count.content })));
}

function categories(q: string) {
  const term = q.toLowerCase();
  const out: Array<{ slug: string; name: string; path: string; parent: string | null }> = [];
  for (const c of CATEGORIES) {
    if (c.name.toLowerCase().includes(term) || c.aliases.some((a) => a.includes(term))) out.push({ slug: c.slug, name: c.name, path: `/category/${c.slug}`, parent: null });
    for (const s of c.subcategories) if (!s.legacy && s.name.toLowerCase().includes(term)) out.push({ slug: s.slug, name: s.name, path: `/category/${c.slug}?sub=${s.slug}`, parent: c.name });
  }
  return group(out);
}

async function brands(q: string) {
  const term = q.toLowerCase();
  const eligible = await eligibleBrands();
  if (!eligible.length) return group([]);
  const names = await db.normalizedReview.findMany({ where: { status: "PUBLISHED", brandSlug: { in: eligible.map((b) => b.slug) }, brand: { contains: term.slice(0, 100), mode: "insensitive" } }, distinct: ["brandSlug"], select: { brand: true, brandSlug: true }, take: 100 });
  const counts = new Map(eligible.map((b) => [b.slug, b.count]));
  return group(names.flatMap((n) => (n.brandSlug && n.brand ? [{ slug: n.brandSlug, name: n.brand, path: `/brand/${n.brandSlug}`, reviews: counts.get(n.brandSlug) ?? 0 }] : [])));
}

async function feedProducts(q: string) {
  const ws = words(q);
  if (!ws.length) return group([]);
  const where = {
    image: { not: null },
    OR: [{ source: "API", lastSeenAt: { gte: daysAgo(config.productFeed.maxAgeDays()) } }, { source: "APIFY", lastSeenAt: { gte: daysAgo(APIFY_WINDOW_DAYS) } }],
    AND: ws.map((w) => ({ OR: forms(w).flatMap((f) => [{ title: { contains: f, mode: "insensitive" as const } }, { brand: { contains: f, mode: "insensitive" as const } }]) })),
  };
  const [total, rows] = await Promise.all([
    db.feedProduct.count({ where }),
    db.feedProduct.findMany({ where, orderBy: [{ lastSeenAt: "desc" }, { reviews: { sort: "desc", nulls: "last" } }], take: GROUP_CAP, select: { title: true, brand: true, store: true, price: true, listPrice: true, currency: true, image: true, rating: true, reviews: true, category: true, inStock: true, lastSeenAt: true } }),
  ]);
  return { total, items: rows.map((r) => ({ title: r.title, brand: r.brand, seller: r.store, price: r.price, listPrice: r.listPrice, currency: r.currency, image: r.image, rating: r.rating, reviews: r.reviews, category: r.category, inStock: r.inStock, lastSeenAt: r.lastSeenAt.toISOString() })) };
}

type SavedHit = { name?: unknown; brand?: unknown; seller?: unknown; price?: unknown; currency?: unknown; priceText?: unknown; listPrice?: unknown; savingPercent?: unknown; availability?: unknown; checkedAt?: unknown; image?: unknown; rating?: unknown; reviews?: unknown; category?: unknown };
const str = (v: unknown) => (typeof v === "string" ? v : null);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

async function savedAnswers(q: string) {
  const key = q.toLowerCase();
  const ws = words(q, 3).map((w) => (w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w));
  const [exact, related] = await Promise.all([
    db.priceSearchAnswer.findUnique({ where: { queryKey: key } }),
    ws.length ? db.priceSearchAnswer.findMany({ where: { queryKey: { not: key }, OR: ws.map((w) => ({ queryKey: { contains: w } })) }, orderBy: { savedAt: "desc" }, take: 6 }) : Promise.resolve([]),
  ]);
  const seen = new Set<string>();
  const items: Array<Record<string, unknown>> = [];
  for (const [match, row] of [...(exact ? [["same-query", exact] as const] : []), ...related.map((r) => ["shared-word", r] as const)]) {
    if (!Array.isArray(row.hits)) continue;
    for (const h of row.hits as SavedHit[]) {
      if (!h || typeof h !== "object") continue;
      const name = str(h.name);
      const price = num(h.price);
      const image = str(h.image);
      if (!name || price === null || !image?.startsWith("https://")) continue;
      const dedupe = `${name}|${str(h.seller)}|${price}`;
      if (seen.has(dedupe)) continue;
      seen.add(dedupe);
      items.push({ match, savedQuery: row.query, savedAt: row.savedAt.toISOString(), name, brand: str(h.brand), seller: str(h.seller), price, currency: str(h.currency), priceText: str(h.priceText), listPrice: num(h.listPrice), savingPercent: num(h.savingPercent), availability: str(h.availability), checkedAt: str(h.checkedAt), image, rating: num(h.rating), reviews: num(h.reviews), category: str(h.category) });
    }
  }
  return group(items);
}

async function deals(q: string) {
  const r = await searchCommerce(q);
  return {
    total: r.dropCount,
    items: r.drops.map((d) => ({ productName: d.productName, brand: d.brandName, seller: d.seller, official: d.official, price: d.price, listPrice: d.listPrice, currency: d.currency, priceText: d.priceText, savingPercent: d.savingPercent, observedAt: d.observedAt, availability: d.availability, review: d.review ? { slug: d.review.slug, title: d.review.title, path: `/review/${d.review.slug}` } : null })),
    brands: r.brands.map((b) => ({ name: b.name, slug: b.slug, drops: b.drops, prices: b.prices })),
  };
}

export async function searchSaved(q: string) {
  const [c, p, cat, b, f, a, d] = await Promise.all([content(q), products(q), Promise.resolve(categories(q)), brands(q), feedProducts(q), savedAnswers(q), deals(q)]);
  return { query: q, content: c, products: p, categories: cat, brands: b, feedProducts: f, savedPriceAnswers: a, savedDeals: d };
}
