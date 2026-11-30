import { config } from "@/lib/config";
import { db } from "@/lib/db";
import { eligibleBrands } from "@/lib/public/queries";
import { CATEGORIES } from "@/lib/taxonomy/definitions";

/** Every public page URL of the site, from saved data only (mirrors app/sitemap.ts, plus public pages the sitemap omits). */

export const URL_TYPES = ["page", "category", "brand", "product", "content"] as const;
export type UrlType = (typeof URL_TYPES)[number];
export type UrlEntry = { url: string; path: string; type: UrlType; lastModified: string | null };

/** Public static routes (the page.tsx files under app/). Hubs /reviews and /guides are added only when they have content. */
const STATIC_PATHS = ["/", "/about", "/methodology", "/contact", "/disclosure", "/privacy", "/terms", "/match", "/search", "/deals", "/products", "/compare"];

let urlCache: { at: number; value: UrlEntry[] } | null = null;

/** The whole URL list, kept 2 minutes in memory: it reads up to 100,000 rows. */
export async function allUrls(): Promise<UrlEntry[]> {
  if (urlCache && Date.now() - urlCache.at < 120_000) return urlCache.value;
  const value = await buildUrls();
  urlCache = { at: Date.now(), value };
  return value;
}

async function buildUrls(): Promise<UrlEntry[]> {
  const base = config.siteUrl().replace(/\/$/, "");
  const entry = (path: string, type: UrlType, d?: Date | null): UrlEntry => ({ url: `${base}${path}`, path, type, lastModified: d ? d.toISOString() : null });
  const [reviews, catMods, brands, guides, products] = await Promise.all([
    db.normalizedReview.findMany({ where: { status: "PUBLISHED" }, select: { slug: true, updatedAt: true }, orderBy: [{ publishedAt: "desc" }, { id: "asc" }], take: 50000 }),
    db.normalizedReview.groupBy({ by: ["categorySlug"], where: { status: "PUBLISHED", categorySlug: { not: null } }, _max: { updatedAt: true } }),
    eligibleBrands(),
    db.normalizedReview.count({ where: { status: "PUBLISHED", kind: { in: ["AI_GUIDE", "BUYING_GUIDE"] } } }),
    db.productEntity.findMany({ where: { content: { some: { review: { status: "PUBLISHED" } } } }, select: { slug: true, updatedAt: true }, orderBy: { slug: "asc" }, take: 50000 }),
  ]);
  const newest = reviews[0]?.updatedAt ?? null;
  const mods = new Map(catMods.map((c) => [c.categorySlug, c._max.updatedAt]));
  const hubs = [...(reviews.length ? ["/reviews"] : []), ...(guides ? ["/guides"] : [])];
  return [
    ...STATIC_PATHS.map((p) => entry(p, "page")),
    ...hubs.map((p) => entry(p, "page", newest)),
    // Every category page is served (empty ones show the category's own content), so all are listed.
    ...CATEGORIES.map((c) => entry(`/category/${c.slug}`, "category", mods.get(c.slug))),
    ...brands.map((b) => entry(`/brand/${b.slug}`, "brand", b.updatedAt)),
    ...products.map((p) => entry(`/product/${p.slug}`, "product", p.updatedAt)),
    ...reviews.map((r) => entry(`/review/${r.slug}`, "content", r.updatedAt)),
  ];
}
