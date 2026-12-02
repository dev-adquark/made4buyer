import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { relatedSavedAnswers, reserveSearchSpend, searchSpendToday } from "@/lib/price-search/budget";
import { searchPrices } from "@/lib/price-search/client";
import { resetDb } from "../support/db";
import { withEnv } from "../support/env";
import { miniStub } from "../support/mini-stub";

const item = (name: string, over: Record<string, unknown> = {}) => ({ name, price: 100, currency: "USD", url: `https://frame.work/products/${encodeURIComponent(name)}`, seller: "Shop", image: "https://m.media-amazon.com/images/I/a.jpg", ...over });

let results: (q: string) => unknown[] = () => [];
let stub: Awaited<ReturnType<typeof miniStub>>;
let restore: () => void;

beforeAll(async () => {
  stub = await miniStub((r) => ({ body: { results: results(r.query.get("q") ?? "") } }));
  // 2 results asked at $0.10 each = $0.20 worst case per call; a $0.50 day allows two calls.
  restore = withEnv({ UNSAFE_ALLOW_LOOPBACK_FOR_TESTS: "true", PRICE_SEARCH_API_URL: `${stub.base}/search`, PRICE_SEARCH_CACHE_SECONDS: "0", PRICE_SEARCH_MAX_RESULTS: "2", PRICE_SEARCH_COST_PER_RESULT_USD: "0.1", PRICE_SEARCH_DAILY_CAP_USD: "0.5" });
});
afterAll(async () => {
  restore();
  await stub.close();
});
beforeEach(async () => {
  await resetDb();
  stub.requests.length = 0;
});

describe("live search daily limit", () => {
  it("counts the real cost (results returned), and stops calling the engine at the limit", async () => {
    results = (q) => [item(`${q} one`), item(`${q} two`)];
    expect((await searchPrices("alpha lamp")).status).toBe("OK");
    expect((await searchPrices("beta lamp")).status).toBe("OK");
    expect((await searchSpendToday()).spentUsd).toBeCloseTo(0.4, 5);
    const third = await searchPrices("gamma lamp"); // 0.4 + 0.2 > 0.5
    expect(third.status).toBe("LIMIT_REACHED");
    expect(stub.requests).toHaveLength(2); // no third engine call
  });

  it("gives back what was not spent: one result returned of two asked costs $0.10", async () => {
    results = (q) => [item(`${q} only`)];
    await searchPrices("single result");
    expect((await searchSpendToday()).spentUsd).toBeCloseTo(0.1, 5);
  });

  it("at the limit, the answer saved for the same query is still shown, then answers saved for related queries", async () => {
    results = (q) => [item(`${q} one`), item(`${q} two`)];
    await searchPrices("gaming laptop");
    await searchPrices("laptop stand");
    const again = await searchPrices("gaming laptop");
    expect(again.status).toBe("LIMIT_REACHED");
    const names = again.hits.map((h) => h.name);
    expect(names.slice(0, 2)).toEqual(["gaming laptop one", "gaming laptop two"]); // its own saved answer first
    expect(names).toContain("laptop stand one"); // related: shares the word "laptop"
    expect(stub.requests).toHaveLength(2);
    expect((await relatedSavedAnswers("laptop bag")).length).toBeGreaterThan(0);
  });

  it("a query never searched and with nothing saved returns no hits (the page shows the site's own products)", async () => {
    results = (q) => [item(`${q} one`), item(`${q} two`)];
    await searchPrices("first one");
    await searchPrices("second one");
    await searchPrices("third one");
    expect(await searchPrices("unrelated xylophone")).toMatchObject({ status: "LIMIT_REACHED", hits: [] });
  });

  it("concurrent searches cannot pass the limit: only as many calls as fit are made", async () => {
    results = (q) => [item(`${q} one`), item(`${q} two`)];
    const out = await Promise.all(Array.from({ length: 10 }, (_, i) => searchPrices(`query number ${i}`)));
    expect(stub.requests).toHaveLength(2); // $0.20 each, $0.50 limit
    expect(out.filter((r) => r.status === "OK")).toHaveLength(2);
    expect((await searchSpendToday()).spentUsd).toBeLessThanOrEqual(0.5);
  });

  it("the next business day starts at zero", async () => {
    expect(await reserveSearchSpend(0.5)).not.toBeNull();
    expect(await reserveSearchSpend(0.1)).toBeNull();
    expect(await reserveSearchSpend(0.5, Date.now() + 86_400_000)).not.toBeNull();
  });

  it("an amount above the whole day's limit is refused", async () => {
    expect(await reserveSearchSpend(0.6)).toBeNull();
  });
});
