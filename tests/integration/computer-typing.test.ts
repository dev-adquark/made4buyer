import type { ReactElement } from "react";
import { prerender } from "react-dom/static";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { runReclassify } from "@/lib/jobs/reclassify";
import { runIngestion } from "@/lib/pipeline/ingest";
import { buildPageRenderModel } from "@/lib/pipeline/render-model";
import { compareCandidates } from "@/lib/public/compare-data";
import { compareGroupOf } from "@/lib/public/compare";
import { publishedCounts } from "@/lib/public/counts";
import { productReviewCounts } from "@/lib/public/match";
import { findMatches } from "@/lib/public/match-engine";
import { categoryLedger, searchReviewsRanked } from "@/lib/public/queries";
import { seedTaxonomy } from "@/lib/taxonomy/persist";
import { resetDb } from "../support/db";
import { withEnv } from "../support/env";

const { CategoryView } = await import("@/app/category/[slug]/category-view");
const { DEFAULT_CATEGORY_STATE } = await import("@/lib/public/listing-routes");

/** Names from the live audit: every one of them has been shown as a laptop or tablet. */
const BAGS: Array<[string, string]> = [
  ["Aer", "Sports Duffel Max"], ["Aer", "Sports Duffel"], ["Away", "Large Featherlight Backpack"], ["Bellroy", "Classic Messenger 13L"], ["Bellroy", "Classic Messenger 6L"], ["Bellroy", "Laneway Daily Pouch"],
  ["Fjallraven", "High Coast Pro Foldsack 26"], ["Hydro Flask", "16 oz All Around Tumbler"], ["Peak Design", "City Backpack 15L"], ["Peak Design", "City Crescent 12L"], ["Peak Design", "City Crescent 6L"], ["TOM BIHN", "Adept Roll-Top Backpack"], ["Westbreeze", "Packing Cubes"],
  ["Aer", "City Pack Pro"], ["Bellroy", "Transit Workpack"], ["Targus", "Compact Laptop Case"], ["Fjallraven", "Kanken Laptop 15"],
];
const LAPTOP: [string, string] = ["Apple", "Apple MacBook Air M4"];
const BODY = "The padded laptop sleeve fits a 16 inch laptop, and the laptop compartment protects a laptop or tablet next to a phone. ".repeat(5);

let restore: () => void;
beforeAll(async () => {
  await seedTaxonomy();
  restore = withEnv({ PEXELS_API_KEY: undefined, IMAGE_ENRICHMENT_URL: undefined });
});
afterAll(() => restore());
beforeEach(() => resetDb());

async function ingest(category: string | undefined) {
  const items = [...BAGS, LAPTOP].map(([brand, name], i) => ({ id: `t${i}`, title: `${name} review`, productName: name, brand, summary: `${name} review for buyers who carry a laptop every day.`, body: BODY, url: `https://reviews.example.com/t${i}`, publishedAt: "2026-09-20T10:00:00Z", ...(category ? { category } : {}) }));
  await runIngestion({ trigger: "test", source: "sample-fixture", items });
  await db.normalizedReview.updateMany({ data: { status: "PUBLISHED", publishedAt: new Date() } });
}

/** The Laptops review count as each public surface states or lists it. */
async function laptopCounts() {
  const { prelude } = await prerender((await CategoryView({ slug: "laptops", state: DEFAULT_CATEGORY_STATE })) as ReactElement);
  const page = (await new Response(prelude).text()).replace(/<!-- -->/g, "");
  return {
    counts: (await publishedCounts()).of("laptops").reviews,
    homeAndTicker: (await categoryLedger()).find((c) => c.slug === "laptops")!.reviews,
    categoryPage: Number(/(\d+) published reviews?/.exec(page)?.[1]),
    match: (await productReviewCounts()).get("laptops"),
    matchResults: (await findMatches("laptops", { category: "laptops" }, { take: 50 })).products.length,
    // A case or bag with "laptop" in its own name is a fair text match, not a laptop filing.
    search: (await searchReviewsRanked("laptops", 50, { type: "REVIEW" })).rows.filter((r) => r.productName === LAPTOP[1] || !/laptop/i.test(r.productName)).length,
  };
}
const all = (n: number) => ({ counts: n, homeAndTicker: n, categoryPage: n, match: n, matchResults: n, search: n });

async function expectNoBagIsALaptop() {
  const rows = await db.normalizedReview.findMany({ where: { productName: { not: LAPTOP[1] } } });
  expect(rows).toHaveLength(BAGS.length);
  for (const r of rows) {
    const model = await buildPageRenderModel(r.id);
    const [candidate] = await compareCandidates([r.id]);
    expect([r.productName, model.category?.slug, compareGroupOf(candidate)]).not.toContain("laptops");
    expect(model.keyEntities.find((e) => e.label === "Type")?.value ?? "").not.toMatch(/laptop|tablet|phone/i);
  }
}

describe("a bag is never a laptop", () => {
  it.each([undefined, "Laptops", "Luggage & Travel"])("files the audit's bags correctly with source category %s", async (category) => {
    await ingest(category);
    const rows = await db.normalizedReview.findMany({ include: { contentEntities: { include: { entity: true } }, assignments: { where: { active: true }, include: { categoryTag: true } } } });
    for (const r of rows.filter((x) => x.productName !== LAPTOP[1])) {
      const filings = [r.categorySlug, ...r.contentEntities.map((c) => c.entity.categorySlug), ...r.assignments.map((a) => a.categoryTag.slug)];
      for (const wrong of ["laptops", "tablets", "phones", "desktops"]) expect([r.productName, ...filings]).not.toContain(wrong);
    }
    expect(rows.find((r) => r.productName === LAPTOP[1])!.categorySlug).toBe("laptops");
    expect(await laptopCounts()).toEqual(all(1));
    await expectNoBagIsALaptop();
  });

  it("hides stored wrong rows at once and reclassify corrects them", async () => {
    await ingest(undefined);
    // Rows as the old rules stored them.
    await db.normalizedReview.updateMany({ data: { categorySlug: "laptops", subcategorySlug: null } });
    await db.productEntity.updateMany({ data: { categorySlug: "laptops", subcategorySlug: null } });
    await db.extractedEntities.updateMany({ data: { deviceType: "laptop" } });
    expect(await laptopCounts()).toEqual(all(1));
    await expectNoBagIsALaptop();

    expect(await runReclassify("test")).toMatchObject({ failed: 0 });
    expect((await db.normalizedReview.findMany({ where: { categorySlug: "laptops" } })).map((r) => r.productName)).toEqual([LAPTOP[1]]);
    expect((await db.productEntity.findMany({ where: { categorySlug: "laptops" } })).map((r) => r.name)).toEqual([LAPTOP[1]]);
    expect(await laptopCounts()).toEqual(all(1));
  });
});
