import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { feedProductsForCategory, latestFeedProducts, runProductFeed, searchFeedProducts } from "@/lib/feed/products";
import { resetDb } from "../support/db";
import { withEnv } from "../support/env";
import { miniStub, type StubReply } from "../support/mini-stub";

const iso = (hoursAgo: number) => new Date(Date.now() - hoursAgo * 3_600_000).toISOString();
const deal = (over: Record<string, unknown> = {}) => ({ store: "amazon", market: "US", productKey: "B0AAA", title: "Acme Air Purifier HEPA", image: "https://m.media-amazon.com/images/I/a.jpg", url: "https://www.amazon.com/dp/B0AAA", price: 99.99, listPrice: 280.99, currency: "USD", rating: 4.8, reviews: 344, category: "Home", brand: null, inStock: true, lastSeen: iso(5), ...over });

let reply: (path: string, query: URLSearchParams) => StubReply = () => ({ body: { deals: [] } });
const search = (id: string, title: string, over: Record<string, unknown> = {}) => ({ store: "Best Buy", id, title, price: 199.99, listPrice: null, currency: "USD", rating: 4.4, reviews: 51, image: "https://encrypted-tbn1.gstatic.com/shopping?q=tbn:abc", url: `https://www.google.com/search?ibp=oshop&q=${id}`, ...over });
let stub: Awaited<ReturnType<typeof miniStub>>;
let restore: () => void;

beforeAll(async () => {
  stub = await miniStub((r) => reply(r.path, r.query));
  restore = withEnv({ UNSAFE_ALLOW_LOOPBACK_FOR_TESTS: "true", RIGHTPRICE_API_BASE: `${stub.base}/api/v1`, RIGHTPRICE_API_KEY: "feed-secret-value-123", PRODUCT_FEED_QUERY_DELAY_MS: "0" });
});
afterAll(async () => {
  restore();
  await stub.close();
});
beforeEach(async () => {
  await resetDb();
  stub.requests.length = 0;
});

describe("daily product feed", () => {
  it("stores valid products, skips invalid and stale ones, and sends the key", async () => {
    reply = () => ({ body: { deals: [deal(), deal({ productKey: "B0BBB", title: "Free thing", price: 0 }), deal({ productKey: "B0CCC", url: "http://insecure.example/x" }), deal({ productKey: "B0DDD", lastSeen: iso(24 * 20) }), deal({ productKey: "B0FFF", title: "No photo", image: null }), deal({ productKey: "B0EEE", title: "Zed Kettle", price: 20, listPrice: 10 })] } });
    const r = await runProductFeed("test");
    expect(r).toMatchObject({ status: "OK", fetched: 6, valid: 2, added: 2, skipped: 4 });
    expect(stub.requests[0].path).toBe("/api/v1/deals");
    expect(stub.requests[0].headers.authorization).toBe("Bearer feed-secret-value-123");
    const kettle = (await latestFeedProducts()).find((p) => p.name === "Zed Kettle")!;
    expect(kettle.listPrice).toBeNull(); // a list price not above the price is not a previous price
    expect(kettle.seller).toBe("Amazon");
  });

  it("a second run updates the same product instead of duplicating it, and counts only new ones as added", async () => {
    reply = () => ({ body: { deals: [deal()] } });
    await runProductFeed("test");
    reply = () => ({ body: { deals: [deal({ price: 89.99 }), deal({ productKey: "B0NEW", title: "Brand New Lamp" })] } });
    expect(await runProductFeed("test")).toMatchObject({ status: "OK", added: 1, updated: 1 });
    const all = await latestFeedProducts();
    expect(all).toHaveLength(2);
    expect(all.find((p) => p.name.startsWith("Acme"))?.price).toBe(89.99);
  });

  it("search finds feed products by every word, and ignores products not seen for a week", async () => {
    reply = () => ({ body: { deals: [deal(), deal({ productKey: "B0OLD", title: "Acme Old Purifier", lastSeen: iso(24 * 6) })] } });
    await runProductFeed("test");
    expect((await searchFeedProducts("acme purifier")).map((h) => h.name)).toEqual(["Acme Air Purifier HEPA", "Acme Old Purifier"]);
    expect(await searchFeedProducts("acme toaster")).toEqual([]);
    expect(await searchFeedProducts("a")).toEqual([]);
  });

  it("reports a failing or empty feed as a status, never throws, and keeps stored products", async () => {
    reply = () => ({ body: { deals: [deal()] } });
    await runProductFeed("test");
    reply = () => ({ status: 401, body: { error: "unauthorized" } });
    expect(await runProductFeed("test")).toMatchObject({ status: "AUTH_FAILED" });
    reply = () => ({ body: { deals: [] } });
    expect(await runProductFeed("test")).toMatchObject({ status: "SKIPPED" });
    expect(await latestFeedProducts()).toHaveLength(1);
  });

  it("does nothing without a key", async () => {
    const off = withEnv({ RIGHTPRICE_API_KEY: undefined, PRICE_SEARCH_API_KEY: undefined });
    expect(await runProductFeed("test")).toMatchObject({ status: "NOT_CONFIGURED" });
    off();
  });

  it("syncs the products of every category from the price search, stored under that category, photo required", async () => {
    reply = (path, query) => {
      if (path.endsWith("/deals")) return { body: { deals: [] } };
      const q = query.get("q") ?? "";
      if (q === "laptop") return { body: { checkedAt: new Date().toISOString(), results: [search("L1", "Acer Aspire Laptop"), search("L2", "No photo laptop", { image: null })] } };
      if (q === "mattress") return { body: { checkedAt: new Date().toISOString(), results: [search("M1", "Foam Mattress Queen")] } };
      return { body: { results: [] } };
    };
    const r = await runProductFeed("test");
    expect(r.status).toBe("OK");
    expect(r.categories).toMatchObject({ products: 2, added: 2, failed: 0, notReached: 0 });
    const laptops = await feedProductsForCategory("laptops");
    expect(laptops.map((h) => h.name)).toEqual(["Acer Aspire Laptop"]);
    expect(laptops[0]).toMatchObject({ category: "Laptops", seller: "Best Buy", rating: 4.4, reviews: 51 });
    expect((await feedProductsForCategory("mattresses")).map((h) => h.name)).toEqual(["Foam Mattress Queen"]);
    expect(await feedProductsForCategory("furniture")).toEqual([]);
    expect((await searchFeedProducts("laptops")).map((h) => h.name)).toEqual(["Acer Aspire Laptop"]); // a plural finds the singular
  });
});
