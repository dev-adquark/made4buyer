import { describe, expect, it } from "vitest";
import { composeRenderModel, type RenderInputs } from "@/lib/pipeline/render-model";
import { extractEntities } from "@/lib/pipeline/entities";
import { normalizeContent } from "@/lib/pipeline/normalize";
import { validateContentItem } from "@/lib/pipeline/validate";
import { summarize } from "@/lib/products/enrich";
import { classify } from "@/lib/taxonomy/classify";
import { CATEGORIES, PLATFORMS, platformText, usageIntents } from "@/lib/taxonomy/definitions";
import { comparisonGroup, productTypeLabel, specRows, specSchemaFor } from "@/lib/taxonomy/spec-schema";

const filler = "We used it every day for a month and noted what worked well and what did not work. ".repeat(3);
function entities(raw: Record<string, unknown>) {
  const v = validateContentItem({ id: "s1", body: filler, ...raw });
  if (!v.ok) throw new Error(v.issues.join("; "));
  return extractEntities(v.value, normalizeContent(v.value, { source: "feed", fetchedAt: new Date("2026-09-01") }));
}
const platforms = (title: string, extra: { summary?: string; body?: string } = {}) => classify({ title, productName: title.replace(/ review.*$/i, ""), summary: "", body: "", ...extra }).platforms.map((p) => p.slug);

describe("device type", () => {
  const sleeve = "It has a laptop sleeve. The laptop sleeve fits laptops up to 16 inches; your laptop stays dry. ".repeat(4);

  it.each(["Peak Design Everyday Backpack review", "Aer Travel Pack backpack with laptop compartment review", "Nomatic backpack that fits 16-inch laptops review", "Bellroy backpack for your laptop: review"])("a backpack is never a laptop: %s", (title) => {
    const e = entities({ title, body: sleeve });
    expect(e.categoryHint).toBe("luggage-travel");
    expect(e.deviceType).toBe("luggage");
  });

  it("is never counted from body wording", () => {
    expect(entities({ title: "Our favourite gear for working from home", body: "laptop laptop keyboard laptop ".repeat(10) }).deviceType).toBeUndefined();
  });

  it("an empty device type does not lower a non-tech product's confidence", () => {
    // "memory foam" names the category without naming a device type in the headline.
    const e = entities({ title: "Casper Original review", productName: "Casper Original", brand: "Casper", category: "bedding things", tags: ["innerspring"], body: "memory foam mattress innerspring ".repeat(10) });
    expect(e.categoryHint).toBe("mattresses");
    expect(e.deviceType).toBeUndefined();
    expect(e.overallConfidence).toBeGreaterThanOrEqual(0.9);
  });

  it("keeps the MacBook and Pixel results", () => {
    expect(entities({ title: "Apple MacBook Air M4 review" })).toMatchObject({ deviceType: "laptop", platform: "macOS", brand: "Apple" });
    expect(entities({ title: "Google Pixel 10 review" })).toMatchObject({ deviceType: "smartphone", brand: "Google" });
    expect(platforms("Apple MacBook Air M4 review")).toContain("macos");
    expect(platforms("Google Pixel 10 review")).toEqual(["android"]);
  });
});

describe("platform", () => {
  it("is not read from return windows, curious, or any body text", () => {
    expect(platforms("A curious reader's laptop review with generous return windows", { body: "windows 11 ios linux ".repeat(5) })).toEqual([]);
    const e = entities({ title: "Dell XPS 14 laptop review: curious about return windows", body: `${filler} Windows 11. return windows.` });
    expect(e.platform).toBeUndefined();
  });

  it.each(["Anderson casement windows and sofa review", "Eufy robot vacuum review for iOS and Android", "Peak Design backpack for MacBook review"])("a product without platforms gets no platform tag or value: %s", (title) => {
    expect(platforms(title)).toEqual([]);
    expect(entities({ title, platform: "Windows" }).platform).toBeUndefined();
  });

  it("is only allowed on software, computing and phone categories", () => {
    for (const c of CATEGORIES) {
      if (c.software) expect(c.platforms.length, c.slug).toBeGreaterThan(0);
      else if (c.platforms.length) expect(["computing", "mobile"], c.slug).toContain(c.department);
      for (const p of c.platforms) expect(PLATFORMS.some((d) => d.slug === p), p).toBe(true);
    }
    expect(platformText("mattresses", "Windows")).toBeNull();
    expect(platformText("phones", "Windows")).toBeNull();
    expect(platformText("laptops", "Windows")).toBe("Windows");
  });

  it("product facts mark platform not applicable the same way", () => {
    expect(summarize([], "monitors", new Date()).platform).toBe("NOT_APPLICABLE");
    expect(summarize([], "laptops", new Date()).platform).toBeNull();
  });
});

describe("intents and bags", () => {
  it("how to is an article intent, never a buyer use", () => {
    const intents = classify({ title: "How to set up a sofa: step-by-step", productName: "Sofa", summary: "", body: "" }).intents;
    expect(intents.map((i) => i.slug)).toContain("setup");
    expect(usageIntents(intents, "furniture")).toEqual([]);
  });

  it.each([
    ["Peak Design Everyday Backpack review", "backpacks"],
    ["Timbuk2 Classic Messenger Bag review", "messenger-sling"],
    ["Bellroy Venture Sling Bag review", "messenger-sling"],
    ["Aer Cable Kit tech pouch review", "pouches"],
    ["Osprey Farpoint travel backpack review", "travel-bags"],
    ["Away The Bigger Carry-On suitcase review", "suitcases"],
  ])("%s is filed under %s", (title, sub) => {
    const c = classify({ title, productName: title.replace(/ review$/, ""), summary: "", body: "" });
    expect([c.category?.slug, c.subcategory?.slug]).toEqual(["luggage-travel", sub]);
  });
});

describe("specification schema", () => {
  const field = (value: unknown, unit: string | null = null, status = "VERIFIED") => ({ value, unit, status });
  const labels = (c: string, s?: string) => specSchemaFor(c, s).map((d) => d.label);
  const known = (c: string, s: string | undefined, fields: Parameters<typeof specRows>[0]["fields"]) => specRows({ category: c, subcategory: s, fields }).filter((r) => r.value).map((r) => [r.label, r.value]);

  it("has the rows each kind of product needs, and no computer rows on physical goods", () => {
    expect(labels("luggage-travel", "backpacks")).toEqual(expect.arrayContaining(["Capacity", "Laptop fit", "Dimensions", "Weight", "Material"]));
    expect(labels("mattresses", "pillows")).toEqual(expect.arrayContaining(["Fill", "Loft", "Firmness", "Size"]));
    expect(labels("mattresses", "hybrid-mattresses")).toEqual(expect.arrayContaining(["Construction", "Firmness", "Height", "Trial period"]));
    expect(labels("laptops")).toEqual(expect.arrayContaining(["Operating system", "Processor", "Memory", "Storage", "Display", "Battery"]));
    expect(labels("audio", "headphones")).toEqual(expect.arrayContaining(["Noise cancelling", "Battery life", "Driver size"]));
    for (const c of CATEGORIES) {
      const l = labels(c.slug);
      expect(l.length, c.slug).toBeGreaterThan(0);
      if (c.software) for (const x of ["Weight", "Dimensions", "Color", "Material"]) expect(l, c.slug).not.toContain(x);
      if (!c.platforms.length) for (const x of ["Operating system", "Processor"]) expect(l, c.slug).not.toContain(x);
    }
    expect(specSchemaFor(null)).toEqual([]);
  });

  it("shows only stored, undisputed values", () => {
    expect(known("mattresses", "pillows", { material: field("Latex"), weight: field(1.2, "kg"), color: field("White", null, "CONFLICTING"), processor: field("x") } as never)).toEqual([["Fill", "Latex"], ["Weight", "1.2 kg"]]);
    expect(known("luggage-travel", "backpacks", { capacity: field("20 L"), operatingSystem: field("Windows") })).toEqual([["Capacity", "20 L"]]);
    expect(known("laptops", undefined, { operatingSystem: field("Windows 11"), weight: field(1.4, "kg") })).toEqual([["Operating system", "Windows 11"], ["Weight", "1.4 kg"]]);
    expect(known("audio", "headphones", { compatibility: field(["iPhone", "Android"]) })).toEqual([["Compatibility", "iPhone, Android"]]);
    expect(known("audio", "headphones", null)).toEqual([]);
  });

  it("compares only like with like", () => {
    expect(comparisonGroup("laptops", "ultrabooks")).toBe(comparisonGroup("laptops"));
    expect(comparisonGroup("mattresses", "pillows")).not.toBe(comparisonGroup("mattresses", "hybrid-mattresses"));
    expect(comparisonGroup("mattresses", "foam-mattresses")).toBe(comparisonGroup("mattresses", "hybrid-mattresses"));
    expect(comparisonGroup("luggage-travel", null)).toBeNull();
    expect(comparisonGroup("luggage-travel", "headphones")).toBeNull();
    expect(comparisonGroup(null)).toBeNull();
  });

  it("names the type from the filing, never from a guess", () => {
    expect(productTypeLabel("luggage-travel", "backpacks")).toBe("Backpacks");
    expect(productTypeLabel("luggage-travel", null)).toBeNull();
    expect(productTypeLabel(null, null)).toBeNull();
  });
});

describe("render model hides bad stored rows", () => {
  const tag = (tagType: string, slug: string) => ({ tagType, isPrimary: true, confidence: 0.9, categoryTag: { slug, name: slug } });
  const input: RenderInputs = {
    review: { id: "r", slug: "bag", canonicalTitle: "A backpack", summary: "s", body: "b", productName: "Bag", brand: null, brandSlug: null, categorySlug: "luggage-travel", subcategorySlug: "backpacks", source: "x", sourceUrl: null, author: null, sourcePublishedAt: null, publishedAt: null, updatedAt: new Date("2026-01-01") },
    entities: { brand: null, productName: "Bag", modelNumber: null, deviceType: "laptop", platform: "Windows", useCase: null, rating: null, ratingScale: null, source: "x" },
    assignments: [tag("PLATFORM", "windows"), tag("INTENT", "setup"), tag("INTENT", "business")],
    image: null,
    offers: [],
  };

  it("drops stored platform, laptop type and article intents", () => {
    const m = composeRenderModel(input);
    expect(m.platforms).toEqual([]);
    expect(m.intents.map((i) => i.slug)).toEqual([]);
    expect(m.keyEntities).toContainEqual({ label: "Type", value: "Backpacks" });
    expect(m.keyEntities.map((k) => k.label)).not.toContain("Platform");
  });

  it("keeps an editor's own device type", () => {
    const m = composeRenderModel({ ...input, entities: { ...input.entities!, overrides: { deviceType: { value: "Camera backpack" } } } });
    expect(m.keyEntities).toContainEqual({ label: "Type", value: "Camera backpack" });
  });
});

describe("ingestion rules", () => {
  const fact = (field: "operatingSystem" | "platform" | "weight" | "color", value: string) => ({ field, value, source: "MANUFACTURER" as const, sourceName: "Maker", sourceUrl: "https://maker.example/p", observedAt: new Date("2026-09-01"), matchBasis: "gtin" });
  const kept = (category: string) => Object.keys(summarize([fact("operatingSystem", "Windows 11"), fact("platform", "Windows"), fact("weight", "1 kg"), fact("color", "Black")], category, new Date("2026-09-02")).fields).sort();

  it("never stores a platform or operating system in a summary of a category without one", () => {
    expect(kept("mattresses")).toEqual(["color", "weight"]);
    expect(kept("luggage-travel")).toEqual(["color", "weight"]);
    expect(kept("laptops")).toEqual(["color", "operatingSystem", "platform", "weight"]);
  });

  it("never stores physical attributes of software", () => {
    expect(kept("developer-software")).toEqual(["operatingSystem", "platform"]);
  });

  it("stores no computing use for a physical product, and none from a passing body mention", () => {
    expect(entities({ title: "Casper pillow review: great for gaming", productName: "Casper pillow", body: filler }).useCase).toBeUndefined();
    expect(entities({ title: "Dell XPS 14 laptop review", productName: "Dell XPS 14", body: "gaming gaming gaming ".repeat(5) + filler }).useCase).toBeUndefined();
    expect(classify({ title: "Pixel 11 review", productName: "Pixel 11", summary: "", body: "gaming gaming gaming gaming" }).intents).toEqual([]);
  });
});

describe("an add-on for a device is not the device", () => {
  it.each(["phones", null])("a thermal camera attachment for smartphones (source category %s)", (sourceCategory) => {
    const c = classify({ title: "RISION Magic Pro Review: A Thermal Camera Attachment for Smartphones", productName: "RISION Magic Pro", summary: "A USB-C thermal camera that turns an Android or iOS phone into a heat-imaging tool.", body: "phone smartphone phone", sourceCategory });
    expect(c.category?.slug).toBe("accessories");
  });

  it("a phone sold with an accessory stays a phone", () => {
    expect(classify({ title: "Google Pixel 11 review: the phone and its accessories", productName: "Google Pixel 11", summary: "", body: "" }).category?.slug).toBe("phones");
  });
});
