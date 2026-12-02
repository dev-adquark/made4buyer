import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { startExternalScrape, startMultiBrandRun, startProductRun } from "@/lib/commerce/pipeline";
import { db } from "@/lib/db";
import { runProductFeed } from "@/lib/feed/products";
import { getFeedHealth } from "@/lib/feed/fallback";
import { runJob } from "@/lib/jobs/registry";
import { guardedApiCall, withApiInvocation, withBudgetStatus } from "@/lib/ops/api-guard";
import { paidSpendToday, reserveDailySpend, settleDailySpend } from "@/lib/ops/daily-ledger";
import { runLiveCheck } from "@/lib/ops/live-check";
import { generateGuide } from "@/lib/pipeline/ai-guides";
import { startCombinedRun, startSourceRun } from "@/lib/pipeline/apify";
import { fetchContentBatch, probeContentApi } from "@/lib/pipeline/content-source";
import { enrichImage } from "@/lib/pipeline/images";
import { rewriteReviewBody } from "@/lib/pipeline/rewrite";
import { probePriceSearch, searchPrices } from "@/lib/price-search/client";
import { resetDb } from "../support/db";
import { withEnv } from "../support/env";
import { miniStub, type StubRequest } from "../support/mini-stub";

/** The one daily limit across all paid APIs. Local stub only: every request it receives would have been billed. */
vi.mock("@/lib/commerce/deal-crawl", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/commerce/deal-crawl")>()),
  fetchBrandRobots: async () => ({ status: "NONE", body: "", rules: [] }),
}));

let stub: Awaited<ReturnType<typeof miniStub>>;
let restore: () => void;
let seq = 0;
let feedResults = 0;

/** Requests that cost money at a real provider (robots.txt and Apify status reads are free). */
const billed = () => stub.requests.filter((r: StubRequest) => r.path !== "/robots.txt" && !r.path.includes("/actor-runs/") && !r.path.includes("/users/me"));

beforeAll(async () => {
  stub = await miniStub((r) => {
    if (r.path === "/robots.txt") return { body: "User-agent: *\nAllow: /\n", headers: { "content-type": "text/plain" } };
    if (r.method === "POST" && r.path.endsWith("/runs")) {
      const id = `run-${++seq}`;
      return { status: 201, body: { data: { id, status: "READY", defaultDatasetId: `ds-${id}` } } };
    }
    if (r.path.endsWith("/deals")) return { body: { deals: Array.from({ length: feedResults }, (_, i) => ({ productKey: `p${i}` })) } };
    return { body: { results: [] } };
  });
  const b = stub.base;
  restore = withEnv({
    UNSAFE_ALLOW_LOOPBACK_FOR_TESTS: "true",
    TOTAL_PAID_DAILY_CAP_USD: undefined,
    PRICE_SEARCH_DAILY_CAP_USD: undefined,
    PRICE_SEARCH_API_URL: `${b}/search`,
    PRICE_SEARCH_CACHE_SECONDS: "0",
    RIGHTPRICE_API_BASE: `${b}/feed`,
    RIGHTPRICE_API_KEY: "feed-key",
    APIFY_API_TOKEN: "test-apify-token",
    APIFY_API_BASE_URL: `${b}/v2`,
    ANTHROPIC_API_KEY: "rewrite-key",
    ANTHROPIC_API_BASE_URL: `${b}/claude`,
    OPENROUTER_API_KEY: undefined,
    KEYWORD_TO_BLOG_API_URL: `${b}/ktb`,
    KEYWORD_TO_BLOG_API_KEY: "ktb-key",
    KEYWORD_TO_BLOG_PROBE: "true",
    GUIDE_AUTOGEN_ENABLED: "true",
    CONTENT_API_URL: `${b}/content`,
    IMAGE_ENRICHMENT_URL: `${b}/images`,
    PEXELS_API_KEY: undefined,
  });
});
afterAll(async () => {
  restore();
  await stub.close();
});
beforeEach(async () => {
  await resetDb();
  stub.requests.length = 0;
  feedResults = 0;
});

// Wall-clock independent: a Tuesday (no Monday headroom) unless a test says otherwise.
const TUESDAY = Date.parse("2026-12-08T09:00:00Z");
const MONDAY_EARLY = Date.parse("2026-12-07T01:00:00Z");
const MONDAY_LATE = Date.parse("2026-12-07T07:00:00Z");
const at = (now: number) => vi.useFakeTimers({ now, toFake: ["Date"] });
beforeEach(() => at(TUESDAY));
afterAll(() => vi.useRealTimers());

const fillDay = async (leftUsd = 0) => expect((await reserveDailySpend({ usd: 5 - leftUsd, api: "test" })).ok).toBe(true);
const brand = (slug: string) => db.commerceBrand.create({ data: { name: slug, slug, officialDomain: `${slug}.example`, productUrls: [`https://${slug}.example/products/a`], productUrlPatterns: [`https://${slug}.example/products/**`], maxProductsPerRun: 1 } });
const source = (slug: string) => db.reviewSource.create({ data: { slug, name: slug, homepageUrl: `${stub.base}/`, allowedDomains: ["example.test"], startUrls: [`${stub.base}/${slug}`], reviewUrlPatterns: ["https://reviews.example.test/**"], enabled: true } });
const guide = () => generateGuide({ productName: "Acme Lamp", keywords: ["desk lamp"], articleType: "GUIDE" });

describe("one daily ledger", () => {
  it("concurrent callers of every kind together cannot pass $5", async () => {
    const call = vi.fn(async () => "x");
    await Promise.all(
      Array.from({ length: 60 }, (_, i) =>
        i % 2 ? reserveDailySpend({ usd: 0.3, api: "rewrite" }) : guardedApiCall({ api: "apify", unit: `start:brand:${i}`, trigger: "test", estimatedUsd: 0.25, skipDbCheck: true, call }),
      ),
    );
    const today = await paidSpendToday();
    expect(today.spentUsd).toBeLessThanOrEqual(5 + 1e-9);
    expect(today.spentUsd).toBeGreaterThan(4.5);
  });

  it("settling gives back what was not spent and records a cost above the reservation", async () => {
    const r = await reserveDailySpend({ usd: 1, api: "rightprice" });
    if (!r.ok) throw new Error("refused");
    await settleDailySpend(r, 0.4);
    expect((await paidSpendToday()).spentUsd).toBeCloseTo(0.4);
    await settleDailySpend(r, 1.5);
    expect((await paidSpendToday()).spentUsd).toBeCloseTo(0.9);
  });

  it("a lower live search limit applies to live search only; jobs still use the total", async () => {
    const off = withEnv({ PRICE_SEARCH_DAILY_CAP_USD: "0.2" });
    expect((await searchPrices("first lamp")).status).toBe("OK"); // an empty answer keeps its $0.14
    expect((await searchPrices("second lamp")).status).toBe("LIMIT_REACHED");
    expect(billed()).toHaveLength(1);
    expect((await reserveDailySpend({ usd: 4, api: "rewrite" })).ok).toBe(true);
    off();
  });

  it("an Apify start reserves exactly the maximum charge it sends", async () => {
    expect((await startProductRun(await brand("acme"), ["https://acme.example/products/a"], "test")).status).toBe("STARTED");
    expect(billed()[0].query.get("maxTotalChargeUsd")).toBe("0.25");
    expect((await paidSpendToday()).spentUsd).toBeCloseTo(0.25);
  });

  it("the product feed reserves its worst case, asks for no more, and settles to the results returned", async () => {
    feedResults = 100;
    await runProductFeed("test");
    expect(billed()[0].query.get("limit")).toBe("500");
    expect((await paidSpendToday()).spentUsd).toBeCloseTo(0.35);
  });
});

/** Every way the app can spend money: each returns something that mentions the refusal, or a failed status. */
const PAID_PATHS: Array<[string, () => Promise<unknown>]> = [
  ["live search", () => searchPrices("desk lamp")],
  ["go-live price search probe", () => probePriceSearch()],
  ["product feed", () => runProductFeed("test")],
  ["commerce brand run", async () => startProductRun(await brand("acme"), ["https://acme.example/products/a"], "admin:owner")],
  ["commerce multi-brand run", async () => startMultiBrandRun([await brand("acme"), await brand("beta")], "admin:owner")],
  ["external scrape run", async () => startExternalScrape([await brand("acme")], "admin:owner")],
  ["review source run", async () => startSourceRun(await source("a"), "admin:owner")],
  ["combined review run", async () => startCombinedRun([await source("a"), await source("b")], "admin:owner")],
  ["Claude rewrite", () => rewriteReviewBody({ id: "r1", title: "T", productName: "P", brand: null, body: "body ".repeat(50), attempts: 0 }, "test")],
  ["Keyword-to-Blog", () => guide().catch((e: Error) => e.message)],
  ["content API", () => fetchContentBatch().catch((e: Error) => e.message)],
  ["content API probe", () => probeContentApi()],
  ["image service", () => enrichImage({ productName: "Lamps buying guide", title: "Lamps buying guide", kind: "BUYING_GUIDE" })],
];

describe("every paid path is refused at the limit and when the ledger is unavailable", () => {
  it.each(PAID_PATHS)("%s: called while there is room (so the refusal below is the limit's)", async (_name, run) => {
    await run().catch(() => undefined);
    expect(billed().length).toBeGreaterThan(0);
    expect((await paidSpendToday()).spentUsd).toBeGreaterThan(0);
  });

  it.each(PAID_PATHS)("%s: no request at the limit", async (_name, run) => {
    await fillDay();
    await run().catch(() => undefined);
    expect(billed()).toEqual([]);
    expect((await paidSpendToday()).spentUsd).toBeCloseTo(5);
  });

  it.each(PAID_PATHS)("%s: no request when the ledger cannot be read or written", async (_name, run) => {
    await db.$executeRawUnsafe(`ALTER TABLE "price_search_usage" RENAME TO "price_search_usage_off"`);
    try {
      await run().catch(() => undefined);
      expect(billed()).toEqual([]);
    } finally {
      await db.$executeRawUnsafe(`ALTER TABLE "price_search_usage_off" RENAME TO "price_search_usage"`);
    }
  });

  it("the go-live check calls neither paid provider at the limit", async () => {
    await fillDay();
    await runLiveCheck();
    expect(billed().filter((r) => r.path === "/search" || r.path === "/ktb")).toEqual([]);
  });

  it("a refused unit is not marked as called: it runs once there is room again", async () => {
    const call = vi.fn(async () => "x");
    const o = { api: "rewrite" as const, unit: "review:r1", idempotencyBasis: "attempt:0", trigger: "test", skipDbCheck: true, call };
    await fillDay();
    expect(await guardedApiCall(o)).toMatchObject({ status: "SKIPPED", code: "BUDGET_EXHAUSTED" });
    at(TUESDAY + 86_400_000);
    expect(await guardedApiCall(o)).toMatchObject({ status: "OK" });
  });

  it("free calls and free jobs are unaffected", async () => {
    await fillDay();
    const call = vi.fn(async () => "x");
    await withApiInvocation(async () => {
      expect(await guardedApiCall({ api: "pexels", unit: "search:x", trigger: "test", skipDbCheck: true, call })).toMatchObject({ status: "OK" });
      expect(await guardedApiCall({ api: "apify", unit: "dataset:run-1", trigger: "test", skipDbCheck: true, call })).toMatchObject({ status: "OK" });
    });
    expect(await runJob("cleanup-cache", "admin:owner")).not.toMatchObject({ status: "BUDGET_EXHAUSTED" });
  });
});

describe("blocked jobs are recorded", () => {
  it.each(["cron", "admin:owner"])("product feed (%s): BUDGET_EXHAUSTED, and not counted as a price API failure", async (trigger) => {
    await fillDay();
    expect(await runJob("daily-products", trigger)).toMatchObject({ status: "BUDGET_EXHAUSTED" });
    expect(await db.jobRun.findFirst({ where: { job: "daily-products" } })).toMatchObject({ status: "SKIPPED", outcome: "BUDGET_EXHAUSTED" });
    expect((await getFeedHealth()).consecutiveFailures).toBe(0);
  });

  it("daily article: BUDGET_EXHAUSTED, with no attempt or quota counted", async () => {
    await fillDay();
    expect(await runJob("daily-article", "admin:owner")).toMatchObject({ status: "BUDGET_EXHAUSTED" });
    expect(await db.automationSlot.findFirst()).toMatchObject({ attempts: 0, apiCalls: 0 });
    expect(billed()).toEqual([]);
  });

  it("a run that still made a paid call keeps its status and states the block", async () => {
    await fillDay(0.3);
    const start = (unit: string) => guardedApiCall({ api: "apify", unit, trigger: "test", estimatedUsd: 0.25, skipDbCheck: true, call: async () => "run" });
    const result = await withApiInvocation(async () => {
      await start("start:brand:a");
      await start("start:brand:b");
      return withBudgetStatus({ status: "OK", started: 1 });
    });
    expect(result).toMatchObject({ status: "OK", started: 1, reason: expect.stringContaining("BUDGET_EXHAUSTED") });
  });
});

describe("Monday headroom for the article and the product feed", () => {
  const other = (usd: number) => reserveDailySpend({ usd, api: "apify", job: "commerce-discover" });

  it("other calls leave $2.25 until 06:00 UTC; each priority job takes its own share", async () => {
    at(MONDAY_EARLY);
    expect((await other(2.75)).ok).toBe(true);
    expect((await other(0.25)).ok).toBe(false);
    expect((await reserveDailySpend({ usd: 0.5, api: "keyword-to-blog", job: "daily-article" })).ok).toBe(true);
    expect((await other(0.25)).ok).toBe(false); // the feed's share is still held
    expect((await reserveDailySpend({ usd: 1.75, api: "rightprice", job: "daily-products" })).ok).toBe(true);
    expect((await paidSpendToday()).spentUsd).toBeCloseTo(5);
  });

  it("after 06:00 UTC, and on other days, nothing is held", async () => {
    at(MONDAY_LATE);
    expect((await other(5)).ok).toBe(true);
    at(TUESDAY);
    expect((await other(5)).ok).toBe(true);
  });
});
