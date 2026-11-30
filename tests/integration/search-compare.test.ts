import { prerender } from "react-dom/static";
import type { ContentKind } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The pages run outside Next here: the data cache is a pass-through and there is no router.
vi.mock("next/cache", () => ({ unstable_cache: <T>(fn: T) => fn, revalidatePath: () => undefined, revalidateTag: () => undefined }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  usePathname: () => "/search",
  useRouter: () => ({ push: () => undefined, replace: () => undefined, prefetch: () => undefined }),
  useSearchParams: () => new URLSearchParams(),
}));

import { searchSaved } from "@/lib/data-api/discover-search";
import { db } from "@/lib/db";
import { relatedFeedProducts, searchFeedProducts } from "@/lib/feed/products";
import { comparableSet } from "@/lib/public/compare";
import { compareCandidates, comparisonFor } from "@/lib/public/compare-data";
import { searchProducts, searchReviews, searchReviewsRanked } from "@/lib/public/queries";
import { seedTaxonomy } from "@/lib/taxonomy/persist";
import { resetDb } from "../support/db";
import { withEnv } from "../support/env";

/**
 * Search relevance and compare eligibility over seeded data. The price engine is not configured, so
 * nothing here can make an outside (paid) call.
 */

const { CompareView } = await import("@/app/compare/compare-view");
const { SearchView } = await import("@/app/search/search-view");

const HOUR = 3_600_000;
let restore: () => void;
let n = 0;
const ids: Record<string, string> = {};

type Seed = { name: string; category: string; sub?: string; summary?: string; kind?: ContentKind; brand?: string; product?: string | null; facts?: Record<string, { value: string; unit?: string; status?: string }>; hoursAgo?: number };

async function seed(key: string, s: Seed) {
  const id = `sc-${++n}`;
  const r = await db.normalizedReview.create({
    data: { source: "sc-test", sourceId: id, dedupeKey: id, slug: id, canonicalTitle: `${s.name} review`, productName: s.name, brand: s.brand ?? null, summary: s.summary ?? "Seeded.", body: "Seeded.", kind: s.kind ?? "REVIEW", categorySlug: s.category, subcategorySlug: s.sub ?? null, status: "PUBLISHED", publishedAt: new Date(Date.now() - (s.hoursAgo ?? 100) * HOUR), confidence: 1 },
  });
  ids[key] = r.id;
  if (s.product === null) return r;
  const productKey = s.product ?? key;
  const fields = Object.fromEntries(Object.entries(s.facts ?? {}).map(([k, f]) => [k, { value: f.value, unit: f.unit ?? null, status: f.status ?? "VERIFIED", sourceName: "t", source: "MANUFACTURER", observedAt: new Date().toISOString() }]));
  const e = await db.productEntity.upsert({ where: { matchKey: productKey }, create: { slug: `p-${productKey}`, name: s.name, matchKey: productKey, brand: s.brand ?? null, categorySlug: s.category, subcategorySlug: s.sub ?? null, factSummary: { fields } }, update: {} });
  await db.contentEntity.create({ data: { normalizedReviewId: r.id, productEntityId: e.id, role: "PRIMARY", confidence: 1, source: "AUTO" } });
  return r;
}

const feed = (title: string, category: string | null, store = "amazon") =>
  db.feedProduct.create({ data: { externalKey: `${store}:${title}`, store, market: "US", title, category, source: "API", image: "https://m.media-amazon.com/images/I/a.jpg", url: `https://www.${store}.com/${++n}`, price: 50, currency: "USD", lastSeenAt: new Date(Date.now() - HOUR) } });

async function seedCatalogue() {
  await seed("laptop", { name: "Acme Swift 14", brand: "Acme", category: "laptops", facts: { operatingSystem: { value: "Windows 11" }, weight: { value: "1.2", unit: "kg" }, color: { value: "Pink", status: "CONFLICTING" } } });
  await seed("laptop2", { name: "Borel Book 13", brand: "Borel", category: "laptops", sub: "ultrabooks" });
  await seed("bag", { name: "Cordo Day Tote", category: "luggage-travel", sub: "messenger-sling", summary: "A tote with a padded laptop sleeve.", hoursAgo: 1 });
  await seed("backpack", { name: "Dune Pack 25", category: "luggage-travel", sub: "backpacks", summary: "A commuter pack that holds a laptop.", hoursAgo: 2 });
  await seed("pillow", { name: "Ember Cloud Pillow", category: "mattresses", sub: "pillows", summary: "Pairs well with any mattress.", hoursAgo: 1 });
  await seed("topper", { name: "Fjord Mattress Topper", category: "mattresses", sub: "toppers", hoursAgo: 1 });
  await seed("mattress", { name: "Galway Hybrid", category: "mattresses", sub: "hybrid-mattresses" });
  await seed("headphones", { name: "Halo ANC 5", category: "audio", sub: "headphones" });
  await seed("suitcase", { name: "Ivory Roller 55", category: "luggage-travel", sub: "suitcases" });
  await seed("guideLaptop", { name: "How to choose a laptop", category: "laptops", kind: "AI_GUIDE", product: null });
  await seed("guideBags", { name: "Packing guide", category: "luggage-travel", kind: "BUYING_GUIDE", product: null, summary: "What goes in a suitcase." });
}

beforeAll(async () => {
  await seedTaxonomy();
  restore = withEnv({ PRICE_SEARCH_API_URL: undefined, PRICE_SEARCH_API_KEY: undefined, RIGHTPRICE_API_KEY: undefined, PRODUCT_PRICE_MAX_AGE_HOURS: undefined });
});
afterAll(() => restore());
beforeEach(async () => {
  await resetDb();
  await seedCatalogue();
});

const names = async (q: string) => (await searchReviews(q)).map((r) => r.productName);

describe("review search", () => {
  it("a type query returns that type first and never an item that only mentions it", async () => {
    const laptop = await names("laptop");
    // The two laptops and the laptop guide; the bag and backpack that mention a laptop are not results.
    expect([...laptop].sort()).toEqual(["Acme Swift 14", "Borel Book 13", "How to choose a laptop"]);
    expect(await names("laptops")).toEqual(laptop);
  });

  it("laptop bag is a bag, and every term still has to match", async () => {
    expect((await names("laptop bag")).sort()).toEqual(["Cordo Day Tote", "Dune Pack 25"]);
    expect(await names("backpack")).toEqual(["Dune Pack 25"]);
    expect(await names("acme backpack")).toEqual([]);
  });

  it("pillow, mattress, headphones and suitcase, singular and plural", async () => {
    expect(await names("pillow")).toEqual(["Ember Cloud Pillow"]);
    expect(await names("mattress")).toEqual(["Galway Hybrid", "Fjord Mattress Topper"]);
    for (const q of ["headphones", "headphone"]) expect(await names(q)).toEqual(["Halo ANC 5"]);
    for (const q of ["suitcase", "suitcases"]) expect((await names(q))[0]).toBe("Ivory Roller 55");
    // A guide filed under no product type is not "another type": it may follow, never lead.
    expect(await names("suitcase")).toEqual(["Ivory Roller 55", "Packing guide"]);
  });

  it("newer summary mentions cannot push a type match past a limit; one review per product", async () => {
    await db.normalizedReview.createMany({ data: Array.from({ length: 120 }, (_, i) => ({ source: "sc-test", sourceId: `m${i}`, dedupeKey: `m${i}`, slug: `m${i}`, canonicalTitle: `Desk thing ${i}`, productName: `Desk thing ${i}`, summary: "Holds a suitcase.", body: "b", kind: "REVIEW" as const, categorySlug: "furniture", status: "PUBLISHED" as const, publishedAt: new Date(), confidence: 1 })) });
    expect(await names("suitcase")).toEqual(["Ivory Roller 55", "Packing guide"]);
    await seed("laptopAgain", { name: "Acme Swift 14", brand: "Acme", category: "laptops", product: "laptop" });
    expect((await names("acme swift")).length).toBe(1);
  });

  it("verified facts match, disputed ones do not; mentions are related only when nothing else exists", async () => {
    expect(await names("laptop windows")).toEqual(["Acme Swift 14"]);
    expect(await names("laptop pink")).toEqual([]);
    await db.normalizedReview.delete({ where: { id: ids.headphones } });
    await seed("stand", { name: "Jetty Hook", category: "furniture", summary: "A place to hang headphones." });
    const r = await searchReviewsRanked("headphones");
    expect(r.rows).toEqual([]);
    expect(r.related.map((x) => x.productName)).toEqual(["Jetty Hook"]);
    const { prelude } = await prerender(await SearchView({ q: "headphones", type: null }));
    const html = (await new Response(prelude).text()).replace(/<!-- -->/g, "");
    expect(html).toContain("Related, not an exact match");
    expect(html).toContain("Jetty Hook");
  });

  it("product search and the data API search use the same rule", async () => {
    expect((await searchProducts("laptops")).map((p) => p.name)).toEqual(["Acme Swift 14", "Borel Book 13"]);
    expect((await searchProducts("laptop bag")).map((p) => p.name)).toEqual([]);
    expect((await searchProducts("bag")).map((p) => p.name)).toEqual(["Cordo Day Tote", "Dune Pack 25"]);
    await feed("Kite 15 Laptop", "Computers");
    const saved = await searchSaved("laptops");
    expect(saved.content.items.map((i) => i.productName)).not.toContain("Cordo Day Tote");
    expect(saved.feedProducts.items.map((i) => i.title)).toEqual(["Kite 15 Laptop"]);
  });
});

describe("feed search", () => {
  it("ranks by what the product is, matches the category, and collapses repeats", async () => {
    await feed("Laptop Backpack 20L", "Bags");
    await feed("Kite 15 Laptop", null);
    await feed("Lumen 14", "Laptops");
    await feed("lumen 14", "Laptops");
    await feed("Memory Foam Pillow", "Home");
    const found = (await searchFeedProducts("laptops")).map((h) => h.name.toLowerCase());
    expect(found.slice(0, 2).sort()).toEqual(["kite 15 laptop", "lumen 14"]);
    expect(found.slice(2)).toEqual(["laptop backpack 20l"]);
    expect((await searchFeedProducts("laptop bag")).map((h) => h.name)).toEqual(["Laptop Backpack 20L"]);
    expect((await searchFeedProducts("pillows")).map((h) => h.name)).toEqual(["Memory Foam Pillow"]);
    // Related: only products of the asked type, whatever the other words say.
    expect((await relatedFeedProducts("purple backpack")).map((h) => h.name)).toEqual(["Laptop Backpack 20L"]);
  });
});

async function compare(keys: string[]) {
  const { prelude } = await prerender(await CompareView({ ids: keys.map((k) => ids[k] ?? k) }));
  const html = (await new Response(prelude).text()).replace(/<!-- -->/g, "");
  const board = /<section class="compare-shell"[\s\S]*?<\/section>/.exec(html)?.[0] ?? "";
  const row = (label: string) => new RegExp(`<div>${label}</div>([\\s\\S]*?)(?=<div class="compare-row|</details>)`).exec(board)?.[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ") ?? null;
  return { html, board, row, compared: /aria-label="Comparing ([^"]*)"/.exec(board)?.[1] ?? null };
}

describe("compare", () => {
  it("leaves out guides and other types with a notice, and offers only comparable products", async () => {
    const r = await compare(["laptop", "guideLaptop", "pillow", "laptop2"]);
    // A rejected id uses none of the three places; the view applies the rule to all given.
    expect(r.compared).toBe("Acme Swift 14, Borel Book 13");
    expect(r.html).toContain("only reviews of a single product can be compared");
    expect(r.html).toContain("it is a different type of product");
    expect(r.html).not.toMatch(/<strong>How to choose a laptop<\/strong>/);
  });

  it("collapses a duplicate product", async () => {
    await seed("laptopAgain", { name: "Acme Swift 14", brand: "Acme", category: "laptops", product: "laptop" });
    const r = await compare(["laptop", "laptopAgain"]);
    expect(r.board).toBe("");
    expect(r.html).toContain("that product is already in the comparison");
  });

  it("shows the type's rows from verified facts, and Unavailable for the rest including price", async () => {
    const r = await compare(["laptop", "laptop2"]);
    expect(r.row("Operating system")).toContain("Windows 11");
    expect(r.row("Operating system")).toContain("Unavailable");
    expect(r.row("Weight")).toContain("1.2 kg");
    // The type's rows stand even when neither product has a value.
    expect(r.row("Processor")?.match(/Unavailable/g)).toHaveLength(2);
    expect(r.row("Color") ?? "").not.toContain("Pink");
    for (const label of ["Price", "Seller", "Price last checked"]) expect(r.row(label)?.match(/Unavailable/g)).toHaveLength(2);
  });

  it("shows a fresh price with its seller, and hides a stale one", async () => {
    const offer = async (key: string, price: number, ageHours: number) => {
      const link = await db.contentEntity.findFirstOrThrow({ where: { normalizedReviewId: ids[key] } });
      const p = await db.commerceProduct.create({ data: { canonicalUrl: `https://frame.work/products/${key}`, name: key, productEntityId: link.productEntityId, identityStatus: "MATCHED", observedAt: new Date() } });
      await db.commerceOffer.create({ data: { productId: p.id, seller: `Seller ${key}`, sellerType: "RETAILER", destinationUrl: p.canonicalUrl, price, currency: "USD", observedAt: new Date(Date.now() - ageHours * HOUR), linkStatus: "OK" } });
    };
    await offer("laptop", 799, 1);
    await offer("laptop2", 555, 216);
    const r = await compare(["laptop", "laptop2"]);
    expect(r.row("Price")).toContain("$799.00");
    expect(r.row("Seller")).toContain("Seller laptop");
    expect(r.board).not.toContain("555");
    expect(r.board).not.toContain("Seller laptop2");
    expect(r.row("Price")).toContain("Unavailable");
  });

  it("compare links pick one group only", async () => {
    const pick = async (keys: string[]) => comparableSet(await compareCandidates(keys.map((k) => ids[k])));
    expect(await pick(["guideLaptop", "pillow", "laptop", "bag", "laptop2"])).toEqual([ids.laptop, ids.laptop2]);
    expect(await pick(["pillow", "mattress", "topper"])).toEqual([]);
  });

  it("reads a missing subcategory from the product's own name, never for a phone or an unclear name", async () => {
    await seed("packA", { name: "Kestrel Backpack 15L", category: "luggage-travel" });
    await seed("packB", { name: "Lumen Daypack", category: "luggage-travel" });
    await seed("tumbler", { name: "Mesa Tumbler", category: "luggage-travel" });
    await seed("topped", { name: "Nimbus Pillow Top Mattress", category: "mattresses" });
    await seed("phone", { name: "Orbit Phone 9", category: "phones", sub: "android-phones" });
    await seed("phoneCamera", { name: "Pico Thermal Cam", category: "phones" });
    const r = await compare(["packA", "packB", "backpack"]);
    expect(r.compared).toBe("Kestrel Backpack 15L, Lumen Daypack, Dune Pack 25");
    expect(r.row("Type")).toContain("Backpacks");
    expect(await comparisonFor(ids.tumbler)).toEqual([]);
    expect(await comparisonFor(ids.topped)).toEqual([]);
    expect((await compare(["phone", "phoneCamera"])).html).toContain("its product type is not known well enough to compare");
  });

  it("a compare link always opens at least two products, and is absent without a partner", async () => {
    expect(await comparisonFor(ids.laptop2, [ids.bag])).toEqual([ids.laptop2, ids.laptop]);
    expect(await comparisonFor(ids.headphones)).toEqual([]);
    expect(await comparisonFor(ids.guideLaptop)).toEqual([]);
  });

  it("offers no dead-end picks, and says when a product has nothing to compare with", async () => {
    const r = await compare(["headphones"]);
    expect(r.html).toContain("there is nothing to compare it with");
    expect(r.html).not.toContain("Add at least one more");
    expect(r.html).toMatch(/<strong>Acme Swift 14<\/strong>/);
    expect(r.html).not.toMatch(/<strong>Ivory Roller 55<\/strong>/);
    expect((await compare(["laptop"])).html).toContain("Add at least one more");
  });

  it("shows no platform row for physical goods, whatever platform tag is stored", async () => {
    const tag = await db.categoryTag.findUniqueOrThrow({ where: { type_slug: { type: "PLATFORM", slug: "windows" } } });
    for (const key of ["laptop", "laptop2", "pillow"]) await db.reviewCategoryAssignment.create({ data: { normalizedReviewId: ids[key], categoryTagId: tag.id, tagType: "PLATFORM", confidence: 1, reason: "test", source: "ADMIN" } });
    expect((await compare(["laptop", "laptop2"])).row("Platform")).toBeNull();
    await seed("pillow2", { name: "Quill Pillow", category: "mattresses", sub: "pillows" });
    expect((await compare(["pillow", "pillow2"])).board).not.toContain("Windows");
  });
});
