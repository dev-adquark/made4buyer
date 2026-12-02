import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { GET as getPriceSearch } from "@/app/api/price-search/route";
import { buildRequest, probePriceSearch, searchPrices } from "@/lib/price-search/client";
import { withEnv } from "../support/env";
import { miniStub, type StubReply } from "../support/mini-stub";

const item = (over: Record<string, unknown> = {}) => ({ name: "Framework Laptop 13", price: 1049, currency: "USD", url: "https://frame.work/products/laptop13", seller: "Framework", image: "https://frame.work/img/laptop13.jpg", ...over });

let reply: (q: string) => StubReply = () => ({ body: { results: [] } });
let stub: Awaited<ReturnType<typeof miniStub>>;
let restore: () => void;

beforeAll(async () => {
  stub = await miniStub((r) => reply(r.query.get("q") ?? ""));
  restore = withEnv({ UNSAFE_ALLOW_LOOPBACK_FOR_TESTS: "true", PRICE_SEARCH_API_URL: `${stub.base}/search`, PRICE_SEARCH_API_KEY: "price-secret-value-123", PRICE_SEARCH_CACHE_SECONDS: "0", PRODUCT_PRICE_MAX_AGE_HOURS: undefined });
});
afterAll(async () => {
  restore();
  await stub.close();
});
beforeEach(() => {
  stub.requests.length = 0;
});

describe("searchPrices", () => {
  it("sends the query with the key, and returns only valid results", async () => {
    reply = () => ({ body: { results: [item(), item({ name: "Bad", price: 0, url: "https://frame.work/bad" }), item({ name: "Plain link", url: "http://frame.work/plain" })] } });
    const r = await searchPrices("  framework   laptop ");
    expect(r.status).toBe("OK");
    expect(r.hits.map((h) => h.name)).toEqual(["Framework Laptop 13"]);
    expect(stub.requests).toHaveLength(1);
    expect(stub.requests[0].path).toBe("/search");
    expect(stub.requests[0].query.get("q")).toBe("framework laptop");
    expect(stub.requests[0].query.get("limit")).toBe("40");
    expect(stub.requests[0].headers.authorization).toBe("Bearer price-secret-value-123");
  });

  it("does not call the engine for a query that is too short", async () => {
    expect(await searchPrices("a")).toMatchObject({ status: "BAD_QUERY", hits: [] });
    expect(stub.requests).toHaveLength(0);
  });

  it("never throws: an error status and bad JSON give an empty ERROR result", async () => {
    reply = () => ({ status: 500, body: { error: "boom" } });
    expect(await searchPrices("laptop")).toMatchObject({ status: "ERROR", hits: [] });
    reply = () => ({ body: "<html>not json</html>" });
    expect(await searchPrices("laptop")).toMatchObject({ status: "ERROR", hits: [], reason: expect.stringMatching(/not JSON/) });
  });

  it("is NOT_CONFIGURED without PRICE_SEARCH_API_URL, and calls nothing", async () => {
    const r = withEnv({ PRICE_SEARCH_API_URL: undefined });
    expect(await searchPrices("laptop")).toMatchObject({ status: "NOT_CONFIGURED", hits: [] });
    r();
    expect(stub.requests).toHaveLength(0);
  });

  it("drops a result whose stated check time is outside the 8-day price window", async () => {
    reply = () => ({ body: { results: [item({ checked_at: new Date(Date.now() - 9 * 86_400_000).toISOString() }), item({ name: "Fresh", url: "https://frame.work/fresh", checked_at: new Date(Date.now() - 3_600_000).toISOString() })] } });
    expect((await searchPrices("laptop")).hits.map((h) => h.name)).toEqual(["Fresh"]);
  });

  it("supports POST with a JSON body and a bare-key header", async () => {
    const r = withEnv({ PRICE_SEARCH_API_METHOD: "POST", PRICE_SEARCH_API_AUTH_HEADER: "x-api-key", PRICE_SEARCH_API_AUTH_SCHEME: "", PRICE_SEARCH_API_QUERY_PARAM: "query" });
    const req = buildRequest("laptop");
    r();
    expect(req.method).toBe("POST");
    expect(req.headers["x-api-key"]).toBe("price-secret-value-123");
    expect(JSON.parse(req.body ?? "{}")).toEqual({ query: "laptop", limit: 40 });
  });
});

describe("probePriceSearch (go-live check)", () => {
  it("reports counts and a sample, no secrets", async () => {
    reply = () => ({ body: { items: [item(), { name: "x" }] } });
    const p = await probePriceSearch("laptop");
    expect(p).toMatchObject({ ok: true, raw: 2, valid: 1, sample: { name: "Framework Laptop 13", priceText: "$1,049.00", seller: "Framework" } });
    expect(JSON.stringify(p)).not.toContain("price-secret-value-123");
    reply = () => ({ status: 401, body: {} });
    expect(await probePriceSearch("laptop")).toMatchObject({ ok: false, httpStatus: 401 });
  });
});

describe("GET /api/price-search", () => {
  const get = (q: string) => getPriceSearch(new Request(`https://made4buyers.com/api/price-search?q=${encodeURIComponent(q)}`, { headers: { "x-forwarded-for": "203.0.113.9", "sec-fetch-site": "same-origin", "user-agent": "Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 Safari/605.1.15" } }));

  it("returns the validated hits without the key or any internal field", async () => {
    reply = () => ({ body: { results: [item({ internalId: "secret-row-1" })] } });
    const res = await get("framework laptop");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ status: "OK", query: "framework laptop", hits: [{ name: "Framework Laptop 13", priceText: "$1,049.00", url: "https://frame.work/products/laptop13" }] });
    expect(JSON.stringify(body)).not.toMatch(/secret/);
  });

  it("answers a short query with no hits and no engine call", async () => {
    const res = await get("a");
    expect((await res.json()).status).toBe("BAD_QUERY");
    expect(stub.requests).toHaveLength(0);
  });
});
