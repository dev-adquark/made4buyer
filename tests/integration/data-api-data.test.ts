import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { handleDataApi } from "@/lib/data-api/handler";
import { createKey } from "@/lib/data-api/keys";
import { seedTaxonomy } from "@/lib/taxonomy/persist";
import { resetDb } from "../support/db";

type Json = { data?: any; meta?: any; error?: any }; // eslint-disable-line @typescript-eslint/no-explicit-any
let key = "";
const get = async (path: string) => {
  const res = await handleDataApi(new Request(`http://localhost/api/data/v1${path}`, { headers: { authorization: `Bearer ${key}` } }), path.split("?")[0].split("/").filter(Boolean));
  return { status: res.status, text: await res.clone().text(), json: (await res.json()) as Json };
};

const review = (slug: string, status: "PUBLISHED" | "NEEDS_REVIEW", over: Record<string, unknown> = {}) =>
  db.normalizedReview.create({
    data: { source: "ThirdPartySiteName", sourceId: slug, sourceUrl: "https://thirdparty-reviews.example/p/" + slug, canonicalUrl: "https://thirdparty-reviews.example/c/" + slug, dedupeKey: slug, slug, canonicalTitle: `Title ${slug}`, productName: `Product ${slug}`, summary: `Summary ${slug}`, body: `Body of ${slug}. See https://thirdparty-reviews.example/more for more.`, kind: "REVIEW", categorySlug: "laptops", status, publishedAt: status === "PUBLISHED" ? new Date() : null, confidence: 1, ...over },
  });

beforeAll(() => seedTaxonomy());
beforeEach(async () => {
  await resetDb();
  key = (await createKey({ name: "t", createdBy: "a", ratePerMinute: 6000, dailyQuota: 0 })).key;
  await review("pub-one", "PUBLISHED");
  await review("draft-one", "NEEDS_REVIEW");
  await db.feedProduct.create({ data: { externalKey: "k1", store: "Best Buy", market: "US", title: "Acme Gaming Laptop", category: "Laptops", categorySlug: "laptops", image: "https://m.media-amazon.com/images/I/a.jpg", url: "https://www.bestbuy.com/x", price: 999, currency: "USD", lastSeenAt: new Date(), source: "APIFY" } });
  await db.feedProduct.create({ data: { externalKey: "k2", store: "Best Buy", market: "US", title: "No Photo Laptop", categorySlug: "laptops", url: "https://www.bestbuy.com/y", price: 500, currency: "USD", lastSeenAt: new Date() } });
  await db.priceSearchAnswer.create({ data: { queryKey: "gaming laptop", query: "gaming laptop", hits: [{ name: "Saved Laptop", seller: "Best Buy", price: 1, priceText: "$1", currency: "USD", url: "https://www.bestbuy.com/z", image: "https://m.media-amazon.com/images/I/b.jpg" }] } });
});

describe("data API: only published, public, saved data", () => {
  it("lists and opens published content; a draft is neither listed nor reachable", async () => {
    const list = await get("/content");
    expect(list.status).toBe(200);
    expect(list.json.data.map((c: { slug: string }) => c.slug)).toEqual(["pub-one"]);
    expect((await get("/content/pub-one")).status).toBe(200);
    expect((await get("/content/draft-one")).status).toBe(404);
    expect((await get("/content/Bad_Slug!")).status).toBe(400);
  });

  it("never exposes a source name, a source link, or internal columns, in any content route", async () => {
    for (const p of ["/content", "/content/pub-one", "/categories", "/categories/laptops", "/search?q=laptop", "/urls"]) {
      const { text } = await get(p);
      expect(text, p).not.toMatch(/ThirdPartySiteName|thirdparty-reviews|sourceUrl|canonicalUrl|dedupeKey|generationMeta|qaFailures|statusReason|keyHash/);
    }
  });

  it("feed products: photo required, the data source and engine names never appear", async () => {
    const { json, text } = await get("/feed-products");
    expect(json.data.map((p: { title: string }) => p.title)).toEqual(["Acme Gaming Laptop"]);
    expect(JSON.stringify(json.data)).not.toMatch(/APIFY|Apify|apify|RightPrice|externalKey|"source"/);
    expect(text).not.toMatch(/APIFY|Apify|apify|RightPrice|externalKey/);
  });

  it("saved answers of live search are served from the database", async () => {
    const { json } = await get("/price-answers?q=gaming");
    expect(json.data[0].query).toBe("gaming laptop");
    expect(json.data[0].hits[0].name).toBe("Saved Laptop");
  });

  it("search answers from saved data only and says live search was not used", async () => {
    const { status, json } = await get("/search?q=gaming%20laptop");
    expect(status).toBe(200);
    expect(json.meta.liveSearch).toBe(false);
    expect(JSON.stringify(json.data)).toContain("Acme Gaming Laptop");
    expect(JSON.stringify(json.data)).toContain("Saved Laptop");
    expect((await get("/search")).status).toBe(400);
  });

  it("/urls lists every published page and no draft", async () => {
    const { json } = await get("/urls?pageSize=1000");
    const urls = json.data.map((u: { url: string }) => u.url);
    expect(urls.some((u: string) => u.endsWith("/review/pub-one"))).toBe(true);
    expect(urls.some((u: string) => u.includes("draft-one"))).toBe(false);
    expect(urls.some((u: string) => u.endsWith("/category/laptops"))).toBe(true);
    expect(urls.some((u: string) => u.endsWith("/deals"))).toBe(true);
    expect(urls.some((u: string) => u.endsWith("/match"))).toBe(true);
  });

  it("deals, brands and products answer (empty is fine) without error", async () => {
    for (const p of ["/deals", "/deals/brands", "/deals/categories", "/commerce-brands", "/brands", "/products", "/categories"]) {
      const r = await get(p);
      expect(r.status, p).toBe(200);
    }
  });
});
