import { filed } from "@/lib/taxonomy/definitions";
import type { MetadataRoute } from "next";
import { config } from "@/lib/config";
import { db } from "@/lib/db";
import { kindsWhere } from "@/lib/public/content-kind";
import { eligibleBrands } from "@/lib/public/queries";

export const dynamic = "force-dynamic";

/** Sitemap: static pages + categories and brands with published reviews + PUBLISHED reviews only. */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const base = config.siteUrl();
  const staticEntries: MetadataRoute.Sitemap = ["/", "/about", "/methodology", "/contact", "/disclosure", "/privacy", "/terms"].map((p) => ({ url: `${base}${p}`, changeFrequency: "weekly" }));
  if (!process.env.DATABASE_URL) return staticEntries;
  try {
    const [reviews, categories, brands, guides, products] = await Promise.all([
      db.normalizedReview.findMany({ where: { status: "PUBLISHED" }, select: { slug: true, updatedAt: true }, orderBy: { publishedAt: "desc" }, take: 45000 }),
      db.normalizedReview.groupBy({ by: ["categorySlug", "productName", "brand"], where: { status: "PUBLISHED", categorySlug: { not: null } }, _max: { updatedAt: true } }),
      eligibleBrands(),
      kindsWhere(["AI_GUIDE", "BUYING_GUIDE"]).then((guide) => db.normalizedReview.count({ where: { status: "PUBLISHED", AND: [guide] } })),
      // Product hubs only when something about the product is published (no thin pages).
      db.productEntity.findMany({ where: { content: { some: { review: { status: "PUBLISHED" } } } }, select: { slug: true, updatedAt: true }, take: 20000 }),
    ]);
    // Hubs are listed only once they have content (empty hubs are noindex).
    const hubs = [...(reviews.length ? ["/reviews"] : []), ...(guides ? ["/guides"] : [])].map((p) => ({ url: `${base}${p}`, lastModified: reviews[0]?.updatedAt, changeFrequency: "daily" as const }));
    return [
      ...staticEntries,
      ...hubs,
      ...[...new Set(categories.flatMap((c) => filed(c).categorySlug ?? []))].map((slug) => ({ url: `${base}/category/${slug}`, lastModified: categories.filter((c) => filed(c).categorySlug === slug).flatMap((c) => c._max.updatedAt ?? []).sort((a, b) => b.getTime() - a.getTime())[0], changeFrequency: "daily" as const })),
      ...products.map((p) => ({ url: `${base}/product/${p.slug}`, lastModified: p.updatedAt, changeFrequency: "weekly" as const })),
      ...brands.map((b) => ({ url: `${base}/brand/${b.slug}`, lastModified: b.updatedAt ?? undefined, changeFrequency: "weekly" as const })),
      ...reviews.map((r) => ({ url: `${base}/review/${r.slug}`, lastModified: r.updatedAt, changeFrequency: "weekly" as const })),
    ];
  } catch {
    return staticEntries;
  }
}
