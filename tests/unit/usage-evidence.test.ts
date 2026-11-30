import { describe, expect, it } from "vitest";
import { composeRenderModel, type RenderInputs } from "@/lib/pipeline/render-model";
import { shownIntentTags, usageText } from "@/lib/taxonomy/definitions";

/** A stored "Gaming" use is shown only when the name, headline or summary says so, or an editor set it. */

const tag = (extra: Record<string, unknown> = {}) => ({ tagType: "INTENT", isPrimary: true, confidence: 0.6, source: "RULES", categoryTag: { slug: "gaming", name: "Gaming" }, ...extra });
const thermal = { title: "I turned my phone into a thermal camera", productName: "RISION Magic Pro", summary: "A pocketable thermal camera for a phone." };
const input: RenderInputs = {
  review: { id: "r", slug: "thermal", canonicalTitle: thermal.title, summary: thermal.summary, body: "Heat matters in long gaming sessions.", productName: thermal.productName, brand: null, brandSlug: null, categorySlug: null, subcategorySlug: null, source: "x", sourceUrl: null, author: null, sourcePublishedAt: null, publishedAt: null, updatedAt: new Date("2026-01-01") },
  entities: { brand: null, productName: thermal.productName, modelNumber: null, deviceType: null, platform: null, useCase: "Gaming", rating: null, ratingScale: null, source: "x" },
  assignments: [tag()],
  image: null,
  offers: [],
};
const bestFor = (i: RenderInputs) => {
  const m = composeRenderModel(i);
  return { intents: m.intents.map((x) => x.slug), text: m.keyEntities.find((k) => k.label === "Best for")?.value ?? null };
};

describe("stored use cases need headline or summary evidence", () => {
  it("hides a stored use only the body mentions", () => {
    expect(bestFor(input)).toEqual({ intents: [], text: null });
  });

  it("shows it when the summary says it", () => {
    expect(bestFor({ ...input, review: { ...input.review, summary: "A gaming accessory." } })).toEqual({ intents: ["gaming"], text: "Gaming" });
  });

  it("keeps an editor's choice", () => {
    for (const extra of [{ isOverride: true }, { reviewState: "ACCEPTED" }, { source: "ADMIN" }, { source: "CSV" }]) expect(shownIntentTags(null, [tag(extra)], thermal)).toHaveLength(1);
    expect(bestFor({ ...input, entities: { ...input.entities!, useCase: "Thermal imaging", overrides: { useCase: { value: "Thermal imaging" } } } }).text).toBe("Thermal imaging");
  });

  it("applies ingestion's strength to the stored use case, on whole words", () => {
    expect(usageText("Gaming", null, null, { summary: "A steady frame rate." })).toBeNull();
    expect(usageText("Gaming", null, null, { summary: "A steady frame rate at high fps." })).toBe("Gaming");
    expect(shownIntentTags(null, [tag()], { summary: "Wargaming history." })).toEqual([]);
  });
});
