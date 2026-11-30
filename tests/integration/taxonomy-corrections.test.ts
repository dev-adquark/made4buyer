import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { setEntityOverrides } from "@/lib/admin/overrides";
import { runReclassify } from "@/lib/jobs/reclassify";
import { runIngestion } from "@/lib/pipeline/ingest";
import { overrideAssignment, seedTaxonomy } from "@/lib/taxonomy/persist";
import { resetDb } from "../support/db";
import { withEnv } from "../support/env";

let restore: () => void;
beforeAll(async () => {
  await seedTaxonomy();
  restore = withEnv({ PEXELS_API_KEY: undefined, IMAGE_ENRICHMENT_URL: undefined });
});
afterAll(() => restore());
beforeEach(() => resetDb());

const item = (id: string, title: string, extra: Record<string, unknown> = {}) => ({
  id,
  title,
  summary: `${title}: what buyers should know before choosing.`,
  body: "The laptop sleeve is padded and the laptop sleeve fits most laptops. Generous return windows apply. ".repeat(4),
  url: `https://reviews.example.com/${id}`,
  publishedAt: "2026-09-20T10:00:00Z",
  ...extra,
});
const load = (sourceId: string) => db.normalizedReview.findFirstOrThrow({ where: { sourceId }, include: { entities: true, assignments: { where: { active: true }, include: { categoryTag: true } } } });

describe("reclassify corrects stored rows", () => {
  it("removes a guessed laptop type and platform, keeps editor choices and the content kind, and is idempotent", async () => {
    await runIngestion({ trigger: "test", source: "sample-fixture", items: [item("b1", "Peak Design Everyday Backpack review", { productName: "Peak Design Everyday Backpack", brand: "Peak Design" }), item("g1", "The 7 Best Backpacks for Commuting")] });
    const bag = await load("b1");
    // Rows as the old rules stored them.
    await db.extractedEntities.update({ where: { normalizedReviewId: bag.id }, data: { deviceType: "laptop", platform: "Windows" } });
    const windows = await db.categoryTag.findUniqueOrThrow({ where: { type_slug: { type: "PLATFORM", slug: "windows" } } });
    await db.reviewCategoryAssignment.create({ data: { normalizedReviewId: bag.id, categoryTagId: windows.id, tagType: "PLATFORM", confidence: 0.6, reason: "old rules", source: "RULES" } });
    await setEntityOverrides(bag.id, { useCase: "Commuting" }, { actor: "editor@example.com" }, "ADMIN");
    await overrideAssignment(bag.id, "SUBCATEGORY", "travel-bags", "editor@example.com", "ADMIN");
    // A rewritten roundup whose new title reads like one product's review.
    const guide = await load("g1");
    expect(guide.kind).toBe("BUYING_GUIDE");
    await db.normalizedReview.update({ where: { id: guide.id }, data: { canonicalTitle: "Commuter Backpack review", contentRewritten: true } });

    expect(await runReclassify("test")).toMatchObject({ checked: 2, failed: 0 });
    const after = await load("b1");
    expect(after.categorySlug).toBe("luggage-travel");
    expect(after.subcategorySlug).toBe("travel-bags");
    expect(after.entities).toMatchObject({ deviceType: "luggage", platform: null, useCase: "Commuting" });
    expect(after.assignments.filter((a) => a.tagType === "PLATFORM")).toEqual([]);
    expect((await load("g1")).kind).toBe("BUYING_GUIDE");

    expect(await runReclassify("test")).toMatchObject({ checked: 2, changed: 0, failed: 0 });
    expect((await load("g1")).kind).toBe("BUYING_GUIDE");
    expect((await load("b1")).entities).toMatchObject({ deviceType: "luggage", platform: null, useCase: "Commuting" });
  });

  it("keeps the stored kind of a rewritten item whose original title is gone", async () => {
    await runIngestion({ trigger: "test", source: "sample-fixture", items: [item("g2", "The 7 Best Backpacks for Commuting")] });
    const guide = await load("g2");
    await db.contentItem.deleteMany({ where: { normalizedReviewId: guide.id } });
    await db.normalizedReview.update({ where: { id: guide.id }, data: { canonicalTitle: "Commuter Backpack review", contentRewritten: true } });
    await runReclassify("test");
    expect((await load("g2")).kind).toBe("BUYING_GUIDE");
  });

  it("keeps a category it finds no evidence for, and clears one the item contradicts", async () => {
    const extra = { summary: "Light and simple.", body: "Short notes from a week of use. ".repeat(6) };
    await runIngestion({ trigger: "test", source: "sample-fixture", items: [item("k1", "Olight imini 2 review", { ...extra, productName: "imini 2", brand: "Olight", category: "luggage-travel" }), item("k2", "Timbuk2 Authority Laptop Deluxe review", { ...extra, summary: "A commuter backpack with a laptop compartment.", productName: "Authority Laptop Deluxe", brand: "Timbuk2" })] });
    // The source category is no longer in the stored payload; the second row was misfiled by old rules.
    await db.contentItem.deleteMany({});
    await overrideAssignment((await load("k2")).id, "CATEGORY", "laptops", "old", "ADMIN");
    await db.reviewCategoryAssignment.updateMany({ where: { normalizedReviewId: (await load("k2")).id }, data: { isOverride: false, source: "RULES", reviewState: "UNREVIEWED" } });
    const before = await load("k1");
    expect(before.categorySlug).toBe("luggage-travel");

    await runReclassify("test");
    const kept = await load("k1");
    expect(kept.categorySlug).toBe("luggage-travel");
    expect(kept.classificationConfidence).toBe(before.classificationConfidence);
    expect(kept.assignments.filter((a) => a.tagType === "CATEGORY").map((a) => a.categoryTag.slug)).toEqual(["luggage-travel"]);
    expect((await load("k2")).categorySlug).not.toBe("laptops");
  });
});
