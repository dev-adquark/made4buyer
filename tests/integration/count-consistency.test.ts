import type { ReactElement } from "react";
import { prerender } from "react-dom/static";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ContentKind } from "@prisma/client";

// The pages run outside Next here: the data cache is a pass-through and there is no router.
vi.mock("next/cache", () => ({ unstable_cache: <T>(fn: T) => fn, revalidatePath: () => undefined, revalidateTag: () => undefined }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  usePathname: () => "/",
  useRouter: () => ({ push: () => undefined, replace: () => undefined, prefetch: () => undefined }),
  useSearchParams: () => new URLSearchParams(),
}));

import { db } from "@/lib/db";
import { reviewRevalidationTargets } from "@/lib/pipeline/revalidate-paths";
import { buildPageRenderModel } from "@/lib/pipeline/render-model";
import { latestByKind, latestReviews, publishedGuides, publishedReviews, searchGroups, searchReviews } from "@/lib/public/queries";
import sitemap from "@/app/sitemap";
import { seedTaxonomy } from "@/lib/taxonomy/persist";
import { assertCountsConsistent } from "../support/consistency";
import { resetDb } from "../support/db";
import { withEnv } from "../support/env";

const HOUR = 3_600_000;
let n = 0;
let restore: () => void;

async function publish(kind: ContentKind, category: string | null, over: { brand?: string; product?: string; sub?: string; status?: "PUBLISHED" | "NEEDS_REVIEW"; title?: string } = {}) {
  const id = `cc-${++n}`;
  const r = await db.normalizedReview.create({
    data: { source: "cc-test", sourceId: id, dedupeKey: id, slug: id, canonicalTitle: over.title ?? `Item ${id} review`, productName: `Item ${id}`, brand: over.brand ?? null, brandSlug: over.brand?.toLowerCase() ?? null, summary: "s", body: "b", kind, categorySlug: category, subcategorySlug: over.sub ?? null, status: over.status ?? "PUBLISHED", publishedAt: new Date(Date.now() - n * HOUR), confidence: 1 },
  });
  if (over.product) {
    const e = await db.productEntity.upsert({ where: { matchKey: over.product }, create: { slug: over.product, name: over.product, matchKey: over.product, categorySlug: category }, update: {} });
    await db.contentEntity.create({ data: { normalizedReviewId: r.id, productEntityId: e.id, role: kind === "COMPARISON" ? "COMPARED" : "PRIMARY", confidence: 1, source: "AUTO" } });
  }
  return r;
}

async function deals() {
  const brand = await db.commerceBrand.create({ data: { name: "Framework", slug: "framework", officialDomain: "frame.work", categories: ["laptops"] } });
  for (const [slug, price, listPrice] of [["laptop12", 799, 999], ["laptop16", 1399, null], ["laptop13", 899, null]] as const) {
    const url = `https://frame.work/products/${slug}`;
    const offers = [{ type: "Offer", price, ...(listPrice ? { listPrice, listPriceType: "ListPrice" } : {}), priceCurrency: "USD", availability: "InStock", url }];
    const p = await db.commerceProduct.create({ data: { canonicalUrl: url, name: `Framework ${slug}`, sku: slug, model: slug, brandId: brand.id, identityStatus: "UNMATCHED", observedAt: new Date(), data: { pageUrl: url, offers } } });
    await db.commerceOffer.create({ data: { productId: p.id, seller: "Framework", sellerType: "MANUFACTURER", destinationUrl: url, price, listPrice, currency: "USD", availability: "InStock", observedAt: new Date(Date.now() - HOUR), linkStatus: "OK", linkCheckedAt: new Date(Date.now() - HOUR) } });
  }
}

beforeAll(async () => {
  await seedTaxonomy();
  restore = withEnv({ PRODUCT_PRICE_MAX_AGE_HOURS: undefined, AFFILIATE_PROVIDER: undefined, SITE_URL: "https://www.made4buyers.com" });
  await resetDb();
  // More than one page of the mixed list; a category with no review; one with all three kinds; an uncategorised item.
  for (let i = 0; i < 22; i++) await publish("REVIEW", "phones", { brand: i < 3 ? "Google" : undefined, sub: i % 2 ? "android-phones" : undefined, product: i < 2 ? "pixel" : undefined });
  await publish("COMPARISON", "phones", { brand: "Google", product: "pixel" });
  await publish("BUYING_GUIDE", "phones", { brand: "Google" });
  await publish("AI_GUIDE", "laptops");
  for (let i = 0; i < 3; i++) await publish("COMPARISON", "developer-software", { product: `tool-${i}` });
  await publish("REVIEW", "luggage-travel", { brand: "Aer" });
  await publish("AI_GUIDE", null, { brand: "Aer" });
  await publish("REVIEW", "laptops", { status: "NEEDS_REVIEW" });
  await deals();
});
afterAll(() => restore());

describe("counts are the same on every public surface", () => {
  it("home, lists, filters, categories, brands, products, match, search, mega menu and sitemap agree", async () => {
    const outside = vi.spyOn(globalThis, "fetch");
    const first = await assertCountsConsistent();
    expect(first.all).toEqual({ reviews: 23, comparisons: 4, guides: 3, total: 30 });
    // The checks really ran: filter options were opened and a search brand chip was read.
    expect(first.options).toBeGreaterThan(5);
    expect(first.chips).toBeGreaterThan(0);
    // Publishing one and rejecting another moves every surface together (nothing keeps its own copy).
    await db.normalizedReview.updateMany({ where: { status: "NEEDS_REVIEW" }, data: { status: "PUBLISHED" } });
    await db.normalizedReview.update({ where: { slug: "cc-1" }, data: { status: "REJECTED" } });
    await publish("REVIEW", "laptops");
    expect((await assertCountsConsistent()).all).toMatchObject({ reviews: 24, total: 31 });
    expect(outside).not.toHaveBeenCalled();
    outside.mockRestore();
  }, 180_000);

  it("counts and lists round-ups stored as reviews as articles on every surface, at their own URLs", async () => {
    const before = (await assertCountsConsistent()).all;
    const best = await publish("REVIEW", "luggage-travel", { brand: "Aer", product: "carry-on-list", title: "9 Best Carry-On Luggage of 2026" });
    await publish("REVIEW", "personal-care", { title: "6 Best Panasonic Electric Shavers Review" });
    const single = await publish("REVIEW", "luggage-travel", { title: "Aer Travel Pack review: the best bag we tried" });
    const after = (await assertCountsConsistent()).all;
    expect(after).toEqual({ ...before, reviews: before.reviews + 1, guides: before.guides + 2, total: before.total + 3 });
    // Nothing stored changed.
    expect((await db.normalizedReview.findUniqueOrThrow({ where: { id: best.id } })).kind).toBe("REVIEW");

    const slugs = async (kind: "REVIEW" | "GUIDE") => (await publishedReviews(1, 100, kind)).rows.map((r) => r.slug);
    expect(await slugs("GUIDE")).toContain(best.slug);
    expect(await slugs("REVIEW")).not.toContain(best.slug);
    expect(await slugs("REVIEW")).toContain(single.slug);
    expect((await publishedGuides(1, 100)).rows.find((r) => r.slug === best.slug)?.kind).toBe("BUYING_GUIDE");
    expect((await latestByKind("REVIEW", 100)).map((r) => r.slug)).not.toContain(best.slug);
    expect((await latestReviews(100)).find((r) => r.slug === best.slug)?.kind).toBe("BUYING_GUIDE");
    expect((await searchReviews("carry-on", 10, { type: "GUIDE" })).map((r) => r.slug)).toEqual([best.slug]);
    expect(await searchReviews("carry-on", 10, { type: "REVIEW" })).toEqual([]);
    expect((await searchGroups("carry-on")).guides.map((r) => [r.slug, r.kind])).toEqual([[best.slug, "BUYING_GUIDE"]]);
    expect((await buildPageRenderModel(best.id)).kind).toBe("BUYING_GUIDE");
    expect((await sitemap()).map((e) => new URL(e.url).pathname)).toContain(`/review/${best.slug}`);
  }, 180_000);

  it("names price drops and current prices apart, with the same numbers on home and /deals", async () => {
    const page = async (mod: { default: () => Promise<ReactElement> }) => {
      const { prelude } = await prerender(await mod.default());
      return (await new Response(prelude).text()).replace(/<!-- -->/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    };
    const home = await page(await import("@/app/page"));
    const list = await page(await import("@/app/deals/page"));
    expect(home).toContain("1 price drop Deals");
    expect(home).toContain("Price drops (1)");
    expect(list).toContain("1 price drop Verified price drops");
    expect(list).toContain("Price drops (1)");
    expect(list).toContain("2 current prices Recently verified");
    expect(list).toContain("Recently verified (2)");
    expect(home).not.toMatch(/\d+ current Deals/);
  });

  it("a publish or reject purges every cached page that prints a count", () => {
    const paths = reviewRevalidationTargets({ slug: "x", categorySlug: "phones", brandSlug: "google" }).map((t) => t.path);
    expect(paths).toEqual(expect.arrayContaining(["/", "/sitemap.xml", "/reviews", "/reviews/v/[state]", "/guides", "/guides/v/[state]", "/match", "/match/v/[state]", "/category/phones", "/category/[slug]/v/[state]", "/brand/google", "/product/[slug]"]));
  });
});
