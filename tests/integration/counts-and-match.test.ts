import type { ReactElement } from "react";
import { prerender } from "react-dom/static";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ContentKind } from "@prisma/client";
import { db } from "@/lib/db";
import { JOBS, runJob } from "@/lib/jobs/registry";
import { publishedCounts } from "@/lib/public/counts";
import { productReviewCounts } from "@/lib/public/match";
import { publishedFreshOffers } from "@/lib/public/offers";
import { categoryCounts, categoryLedger, latestReviews, navFeed, trustStats } from "@/lib/public/queries";
import { shownDate } from "@/components/review-card";
import { seedTaxonomy } from "@/lib/taxonomy/persist";
import { resetDb } from "../support/db";

const { CategoryView } = await import("@/app/category/[slug]/category-view");
const { DEFAULT_CATEGORY_STATE } = await import("@/lib/public/listing-routes");

const HOUR = 3_600_000;
let n = 0;

async function review(kind: ContentKind, category: string, over: Record<string, unknown> = {}) {
  const id = `cm-${++n}`;
  return db.normalizedReview.create({ data: { source: "cm-test", sourceId: id, dedupeKey: id, slug: id, canonicalTitle: id, productName: id, summary: "s", body: "b", kind, categorySlug: category, status: "PUBLISHED", publishedAt: new Date(Date.now() - n * HOUR), confidence: 1, ...over } });
}

async function reviewedEntity(name: string, facts: Record<string, string> = {}, kind: ContentKind = "REVIEW") {
  const r = await review(kind, "laptops");
  const e = await db.productEntity.create({ data: { slug: `e-${r.id}`, name, matchKey: r.id, brand: "Framework" } });
  await db.contentEntity.create({ data: { normalizedReviewId: r.id, productEntityId: e.id, role: "PRIMARY", confidence: 1, source: "AUTO" } });
  for (const [field, value] of Object.entries(facts)) await db.productFact.create({ data: { productEntityId: e.id, field, value, source: "REVIEW_SOURCE", sourceName: "t", sourceKey: "t", observedAt: new Date(), matchBasis: "review-source" } });
  return e;
}

const product = (slug: string, over: Record<string, unknown> = {}) => db.commerceProduct.create({ data: { canonicalUrl: `https://frame.work/products/${slug}`, name: "Framework Laptop 13", data: { product: { brand: "Framework" } }, observedAt: new Date(), ...over } });
const offer = (productId: string, ageMs: number, over: Record<string, unknown> = {}) => db.commerceOffer.create({ data: { productId, seller: "Framework", sellerType: "MANUFACTURER", destinationUrl: `https://frame.work/products/${productId}`, price: 999, currency: "USD", observedAt: new Date(Date.now() - ageMs), ...over } });

beforeAll(() => seedTaxonomy());
beforeEach(() => resetDb());

describe("one published count everywhere", () => {
  it("gives every surface the same numbers; a guide-only category has 0 reviews", async () => {
    await review("REVIEW", "phones");
    await review("REVIEW", "phones");
    await review("AI_GUIDE", "phones");
    await review("AI_GUIDE", "laptops");
    await review("BUYING_GUIDE", "laptops");
    await review("REVIEW", "laptops", { status: "NEEDS_REVIEW" });

    expect((await publishedCounts()).of("laptops")).toEqual({ reviews: 0, comparisons: 0, guides: 2, total: 2 });
    expect((await trustStats()).published).toBe(2);
    expect((await categoryCounts()).find((c) => c.slug === "phones")).toMatchObject({ count: 3, reviews: 2, guides: 1 });
    expect((await categoryLedger()).find((c) => c.slug === "laptops")).toMatchObject({ reviews: 0, guides: 2 });
    expect((await productReviewCounts()).get("laptops")).toBe(0);
    expect((await navFeed("laptops")).total).toBe(2);

    const { prelude } = await prerender((await CategoryView({ slug: "laptops", state: DEFAULT_CATEGORY_STATE })) as ReactElement);
    const markup = (await new Response(prelude).text()).replace(/<!-- -->/g, "");
    expect(markup).toContain("0 published reviews, 2 articles");
    expect(markup).toContain("No reviews are published here yet.");
  });

  it("orders latest lists by the date the cards show", async () => {
    // The source dates say the opposite of our publication dates.
    const older = await review("REVIEW", "phones", { publishedAt: new Date(Date.now() - 48 * HOUR), sourcePublishedAt: new Date(Date.now() - HOUR) });
    const newer = await review("REVIEW", "phones", { publishedAt: new Date(Date.now() - 2 * HOUR), sourcePublishedAt: new Date(Date.now() - 500 * HOUR) });
    const rows = await latestReviews();
    expect(rows.map((r) => r.id)).toEqual([newer.id, older.id]);
    const shown = rows.map((r) => shownDate(r)!.getTime());
    expect(shown).toEqual([...shown].sort((a, b) => b - a));
  });

});

describe("current price metrics", () => {
  it("shows 191h59 and hides 192h01, counting distinct reviewed products", async () => {
    const e = await reviewedEntity("Framework Laptop 13");
    await db.contentEntity.create({ data: { normalizedReviewId: (await review("REVIEW", "laptops")).id, productEntityId: e.id, role: "PRIMARY", confidence: 1, source: "AUTO" } });
    const old = await reviewedEntity("Framework Laptop 16");
    const guideOnly = await reviewedEntity("Framework Dock", {}, "BUYING_GUIDE");
    await offer((await product("a", { productEntityId: e.id })).id, 192 * HOUR - 60_000);
    await offer((await product("b", { productEntityId: old.id })).id, 192 * HOUR + 60_000);
    await offer((await product("c", { productEntityId: guideOnly.id })).id, HOUR);
    expect(await trustStats()).toMatchObject({ pricedProducts: 1, pricesChecked: 1, priceWindowHours: 192 });
    expect((await publishedFreshOffers()).map((o) => o.review.categorySlug)).toHaveLength(3);
  });
});

describe("matching stored products to reviewed products", () => {
  it("dry run writes nothing; apply is admin only, exact, logged, idempotent and offline", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const exact = await reviewedEntity("Framework Laptop 13", { mpn: "FRANBMCP0A" });
    await reviewedEntity("Framework Laptop 16");
    await reviewedEntity("Framework Dock");
    const hit = await product("hit", { mpn: "FRANBMCP0A" });
    await offer(hit.id, 100 * HOUR, { status: "STALE" });
    const nameOnly = await product("name", { name: "Framework Laptop 16" });

    const dry = (await runJob("commerce-match-reviewed", "admin:t")) as { matched: number; attached: number; reason: string };
    expect(dry).toMatchObject({ matched: 1, attached: 0, needsReviewCount: 1, coverage: { reviewed: 3, fresh: 0, stale: 0, none: 3 } });
    expect(dry.reason).toContain("Dry run, nothing written");
    expect(await db.commerceMatchLog.count()).toBe(0);
    expect(await db.commerceProduct.count({ where: { productEntityId: { not: null } } })).toBe(0);

    expect(await JOBS["commerce-match-reviewed-apply"].run("cron")).toMatchObject({ status: "SKIPPED" });
    expect(await runJob("commerce-match-reviewed-apply", "admin:t")).toMatchObject({ attached: 1, coverage: { reviewed: 3, fresh: 0, stale: 1, none: 2 } });
    expect(await db.commerceProduct.findUniqueOrThrow({ where: { id: hit.id } })).toMatchObject({ productEntityId: exact.id, identityStatus: "MATCHED" });
    expect(await db.commerceProduct.findUniqueOrThrow({ where: { id: nameOnly.id } })).toMatchObject({ productEntityId: null });
    expect(await db.commerceMatchLog.findMany()).toEqual([expect.objectContaining({ commerceProductId: hit.id, productEntityId: exact.id, basis: "mpn", reason: expect.stringContaining("FRANBMCP0A") })]);

    expect(await runJob("commerce-match-reviewed-apply", "admin:t")).toMatchObject({ matched: 0, attached: 0 });
    expect(await db.commerceMatchLog.count()).toBe(1);
    // A stale price stays hidden after linking.
    expect(await publishedFreshOffers()).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});
