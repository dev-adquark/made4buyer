import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as getPriceSearch } from "@/app/api/price-search/route";
import { db } from "@/lib/db";
import { MAX_SAVED_PER_SEARCH } from "@/lib/feed/live-publish";
import { latestFeedProducts, searchFeedProducts } from "@/lib/feed/products";
import { searchPrices } from "@/lib/price-search/client";
import { resetDb } from "../support/db";
import { withEnv } from "../support/env";
import { miniStub, type StubReply } from "../support/mini-stub";

const item = (over: Record<string, unknown> = {}) => ({ name: "Framework Laptop 13", price: 1049, currency: "USD", url: "https://frame.work/products/laptop13", seller: "Framework", image: "https://frame.work/img/laptop13.jpg", ...over });
const BROWSER = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15";

let reply: () => StubReply = () => ({ body: { results: [] } });
let stub: Awaited<ReturnType<typeof miniStub>>;
let restore: () => void;

beforeAll(async () => {
  stub = await miniStub(() => reply());
  restore = withEnv({ UNSAFE_ALLOW_LOOPBACK_FOR_TESTS: "true", PRICE_SEARCH_API_URL: `${stub.base}/search`, PRICE_SEARCH_API_KEY: "price-secret-value-123", PRICE_SEARCH_CACHE_SECONDS: "0", PRICE_SEARCH_DAILY_CAP_USD: undefined, TOTAL_PAID_DAILY_CAP_USD: undefined, PRODUCT_PRICE_MAX_AGE_HOURS: undefined });
});
afterAll(async () => {
  restore();
  await stub.close();
});
beforeEach(async () => {
  await resetDb();
  stub.requests.length = 0;
});
afterEach(() => vi.restoreAllMocks());

const rows = () => db.feedProduct.findMany({ orderBy: { title: "asc" } });

describe("a visitor's manual search publishes what it found", () => {
  it("saves the validated hits, and the stored product is then publicly listed with its price and seller link", async () => {
    reply = () => ({ body: { results: [item(), item({ name: "Free thing", url: "https://shop-x.com/free", price: 0 }), item({ name: "Insecure", url: "http://shop-x.com/i" }), item({ name: "No photo", url: "https://shop-x.com/np", image: null }), item({ name: "Bad currency", url: "https://shop-x.com/bc", currency: "ZZZ" })] } });
    const r = await searchPrices("secret visitor words", { live: true });
    expect(r.status).toBe("OK");
    expect(r.hits).toHaveLength(1);
    const saved = await rows();
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ title: "Framework Laptop 13", store: "Framework", price: 1049, currency: "USD", url: "https://frame.work/products/laptop13", source: "API", categorySlug: null });
    // The query text is never stored with the product.
    expect(JSON.stringify(saved)).not.toMatch(/secret visitor words/);
    const listed = await latestFeedProducts();
    expect(listed).toMatchObject([{ name: "Framework Laptop 13", price: 1049, seller: "Framework", url: "https://frame.work/products/laptop13", image: "https://frame.work/img/laptop13.jpg" }]);
    expect((await searchFeedProducts("framework laptop")).map((h) => h.name)).toEqual(["Framework Laptop 13"]);
  });

  it("a repeat search updates price and check time instead of duplicating the row", async () => {
    reply = () => ({ body: { results: [item()] } });
    await searchPrices("framework laptop", { live: true });
    const first = (await rows())[0];
    await new Promise((r) => setTimeout(r, 20));
    reply = () => ({ body: { results: [item({ price: 999, url: "https://frame.work/products/laptop13?utm_source=x#top" })] } });
    await searchPrices("framework laptop again", { live: true });
    const all = await rows();
    expect(all).toHaveLength(1);
    expect(all[0].price).toBe(999);
    expect(all[0].firstSeenAt.getTime()).toBe(first.firstSeenAt.getTime());
    expect(all[0].lastSeenAt.getTime()).toBeGreaterThan(first.lastSeenAt.getTime());
  });

  it("a product already stored under the feed's own key (same seller link) is refreshed, not duplicated", async () => {
    await db.feedProduct.create({ data: { externalKey: "amazon:US:B0AAA", store: "Amazon", market: "US", title: "Acme Purifier", categorySlug: "air-purifiers", image: "https://m.media-amazon.com/a.jpg", url: "https://www.amazon.com/dp/B0AAA", price: 120, currency: "USD", lastSeenAt: new Date(Date.now() - 5 * 86_400_000) } });
    reply = () => ({ body: { results: [item({ name: "Acme Purifier HEPA", url: "https://www.amazon.com/dp/B0AAA", seller: "Amazon", price: 99 })] } });
    await searchPrices("acme purifier", { live: true });
    const all = await rows();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ externalKey: "amazon:US:B0AAA", price: 99, title: "Acme Purifier", categorySlug: "air-purifiers" });
  });

  it("saves at most MAX_SAVED_PER_SEARCH rows per search", async () => {
    reply = () => ({ body: { results: Array.from({ length: 40 }, (_, i) => item({ name: `Lamp ${i}`, url: `https://lamps-shop.com/lamp/${i}` })) } });
    await searchPrices("lamps", { live: true });
    expect(await db.feedProduct.count()).toBe(MAX_SAVED_PER_SEARCH);
  });

  it.each([
    ["an empty answer", () => ({ body: { results: [] } })],
    ["an engine error", () => ({ status: 500, body: { error: "down" } })],
    ["only invalid results", () => ({ body: { results: [item({ price: -1 })] } })],
  ])("saves nothing for %s", async (_name, r) => {
    reply = r as () => StubReply;
    await searchPrices("anything", { live: true });
    expect(await db.feedProduct.count()).toBe(0);
  });

  it("saves nothing when the daily limit is reached (BUDGET_EXHAUSTED / LIMIT_REACHED): no engine call, no rows", async () => {
    const off = withEnv({ PRICE_SEARCH_DAILY_CAP_USD: "0" });
    reply = () => ({ body: { results: [item()] } });
    expect((await searchPrices("lamps", { live: true })).status).toBe("LIMIT_REACHED");
    off();
    expect(stub.requests).toHaveLength(0);
    expect(await db.feedProduct.count()).toBe(0);
  });

  it("saves nothing for a call that is not a visitor's own search (live: false): the engine is not called", async () => {
    reply = () => ({ body: { results: [item()] } });
    expect(await searchPrices("lamps", { live: false })).toMatchObject({ status: "NOT_LIVE", hits: [] });
    expect(stub.requests).toHaveLength(0);
    expect(await db.feedProduct.count()).toBe(0);
  });

  it("a database failure never breaks the live result", async () => {
    reply = () => ({ body: { results: [item()] } });
    vi.spyOn(db.feedProduct, "findMany").mockRejectedValue(new Error("db down"));
    const r = await searchPrices("framework laptop", { live: true });
    expect(r.status).toBe("OK");
    expect(r.hits.map((h) => h.name)).toEqual(["Framework Laptop 13"]);
  });
});

describe("GET /api/price-search only spends the key for this site's own browser fetch", () => {
  const call = (headers: Record<string, string>) => getPriceSearch(new Request("https://made4buyers.com/api/price-search?q=framework%20laptop", { headers: { "x-forwarded-for": `198.51.100.${Math.floor(Math.random() * 200)}`, ...headers } }));

  it.each([
    ["a script with no headers", {}],
    ["a crawler", { "user-agent": "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)", "sec-fetch-site": "same-origin" }],
    ["a cross-site fetch", { "user-agent": BROWSER, "sec-fetch-site": "cross-site" }],
    ["a prefetch", { "user-agent": BROWSER, "sec-fetch-site": "same-origin", "next-router-prefetch": "1" }],
  ])("%s: no engine call, nothing saved", async (_n, headers) => {
    reply = () => ({ body: { results: [item()] } });
    const body = await (await call(headers)).json();
    expect(body).toMatchObject({ status: "NOT_LIVE", hits: [] });
    expect(stub.requests).toHaveLength(0);
    expect(await db.feedProduct.count()).toBe(0);
  });

  it("a same-origin browser fetch gets the live result and it is saved", async () => {
    reply = () => ({ body: { results: [item()] } });
    const body = await (await call({ "user-agent": BROWSER, "sec-fetch-site": "same-origin" })).json();
    expect(body).toMatchObject({ status: "OK", hits: [{ name: "Framework Laptop 13" }] });
    expect(stub.requests).toHaveLength(1);
    expect(await db.feedProduct.count()).toBe(1);
  });
});
