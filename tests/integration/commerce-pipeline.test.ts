import http from "node:http";
import type { AddressInfo } from "node:net";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { buildMultiBrandActorInput, collectCommerceRuns, markStaleOffers, startMultiBrandRun, startProductRun } from "@/lib/commerce/pipeline";
import { resetDb } from "../support/db";
import { withEnv } from "../support/env";

// startMultiBrandRun's own URL discovery (brandRunUrls) is covered by tests/unit/commerce-discovery.
// test.ts; here each test brand names its own product URL directly (productUrls) so discovery is
// skipped, and robots.txt (a real network fetch otherwise) is stubbed permissive.
vi.mock("@/lib/commerce/deal-crawl", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/commerce/deal-crawl")>()),
  fetchBrandRobots: async () => ({ status: "NONE", body: "", rules: [] }),
}));

// A local stand-in for the Apify API (runs, run status, dataset items). All data here is SAMPLE data.
type RunState = { status: string; usageTotalUsd?: number; items: unknown[]; statusMessage?: string };
const runs = new Map<string, RunState>();
const requests: Array<{ method: string; path: string; body?: unknown; auth?: string }> = [];
let nextItems: unknown[] = [];
let server: http.Server;
let base = "";
let restore: () => void;
let seq = 0;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const url = new URL(req.url ?? "/", "http://stub");
      requests.push({ method: req.method ?? "GET", path: url.pathname, body: body ? JSON.parse(body) : undefined, auth: req.headers.authorization });
      const send = (status: number, json: unknown) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(json));
      };
      if (req.headers.authorization !== "Bearer test-apify-token") return send(401, { error: { type: "token-not-valid" } });
      let m: RegExpExecArray | null;
      if (req.method === "POST" && (m = /^\/v2\/acts\/([^/]+)\/runs$/.exec(url.pathname))) {
        const id = `run-${++seq}`;
        runs.set(id, { status: "RUNNING", items: nextItems });
        return send(201, { data: { id, status: "RUNNING", defaultDatasetId: `ds-${id}`, actId: decodeURIComponent(m[1]) } });
      }
      if ((m = /^\/v2\/actor-runs\/([^/]+)$/.exec(url.pathname))) {
        const r = runs.get(m[1]);
        if (!r) return send(404, { error: { type: "record-not-found" } });
        return send(200, { data: { id: m[1], status: r.status, defaultDatasetId: `ds-${m[1]}`, finishedAt: r.status === "RUNNING" ? null : "2026-10-06T10:00:00.000Z", statusMessage: r.statusMessage ?? null, usageTotalUsd: r.usageTotalUsd ?? null } });
      }
      if ((m = /^\/v2\/datasets\/ds-([^/]+)\/items$/.exec(url.pathname))) {
        const r = runs.get(m[1]);
        const limit = Number(url.searchParams.get("limit") ?? 1000);
        return send(200, (r?.items ?? []).slice(0, limit));
      }
      send(404, { error: { type: "not-found" } });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  restore = withEnv({ APIFY_API_TOKEN: "test-apify-token", APIFY_API_BASE_URL: `${base}/v2`, COMMERCE_APIFY_ACTOR_ID: undefined, COMMERCE_MONTHLY_BUDGET_USD: undefined, PRODUCT_PRICE_MAX_AGE_HOURS: undefined });
});
afterAll(async () => {
  restore();
  await new Promise((r) => server.close(r));
});
beforeEach(async () => {
  await resetDb();
  runs.clear();
  requests.length = 0;
  nextItems = [];
});

const EXPRESS_URL = "https://www.breville.com/us/en/products/espresso/bes870.html";
const expressJsonLd = () => {
  const html = readFileSync(path.join(process.cwd(), "fixtures/product-pages/manufacturer-breville-barista-express.html"), "utf8");
  return [JSON.parse(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html)![1])];
};
const item = (over: Record<string, unknown> = {}) => ({
  m4bCommerce: 1,
  url: EXPRESS_URL,
  canonicalUrl: EXPRESS_URL,
  title: "the Barista Express™ | Breville",
  jsonLd: expressJsonLd(),
  meta: { "og:title": "the Barista Express™", "og:type": "product" },
  h1: "the Barista Express™",
  breadcrumbs: ["Home", "Espresso"],
  specTables: [{ name: "Bean Hopper Capacity", value: "250 g" }],
  images: [{ src: "https://www.breville.com/img/bes870.jpg", alt: "Barista Express" }],
  lang: "en-US",
  ...over,
});

const addBrand = () => db.commerceBrand.create({ data: { name: "Breville", slug: "breville", officialDomain: "breville.com", productUrls: [EXPRESS_URL], productUrlPatterns: ["https://www.breville.com/us/en/products/**"], maxProductsPerRun: 1, crawlFrequencyHours: 24 } });
const addEntity = (name: string, slug: string) => db.productEntity.create({ data: { slug, name, matchKey: slug, brand: "Breville", brandSlug: "breville" } });

/** Starts a run for the brand with the given dataset, marks it SUCCEEDED and collects it. */
async function crawl(brand: Awaited<ReturnType<typeof addBrand>>, items: unknown[], now = new Date(), usage = 0.05) {
  nextItems = items;
  const started = await startProductRun(brand, [EXPRESS_URL], "test");
  expect(started.status).toBe("STARTED");
  runs.get(started.apifyRunId!)!.status = "SUCCEEDED";
  runs.get(started.apifyRunId!)!.usageTotalUsd = usage;
  const collected = await collectCommerceRuns("test", now);
  return { started, collected };
}

describe("commerce product runs", () => {
  it("records a started run with depth-0 input limited to the discovered URLs", async () => {
    const brand = await addBrand();
    const r = await startProductRun(brand, [EXPRESS_URL, `${EXPRESS_URL}?utm_source=x`], "test");
    expect(r.status).toBe("STARTED");
    const post = requests.find((q) => q.method === "POST")!;
    expect(post.path).toBe("/v2/acts/moJRLRc85AitArpNN/runs");
    expect(post.body).toMatchObject({ startUrls: [{ url: EXPRESS_URL }], maxCrawlingDepth: 0, maxPagesPerCrawl: 1, maxConcurrency: 2, respectRobotsTxtFile: true, proxyConfiguration: { useApifyProxy: true }, customData: { brand: "breville" } });
    expect((post.body as { pageFunction: string }).pageFunction).toContain("m4bCommerce");
    const run = await db.commerceRun.findUniqueOrThrow({ where: { id: r.runId } });
    expect(run).toMatchObject({ purpose: "PRODUCT", actorId: "moJRLRc85AitArpNN", apifyRunId: r.apifyRunId, trigger: "test", status: "RUNNING", startUrls: 1, brandId: brand.id });
    // A second start while the first is still running does nothing.
    expect(await startProductRun(brand, [EXPRESS_URL], "test")).toMatchObject({ status: "SKIPPED", code: "ACTIVE_RUN" });
    // Still running: collect only polls.
    expect(await collectCommerceRuns("test")).toMatchObject({ checked: 1, collected: 0 });
  });

  it("stores raw items unchanged, matches exactly and writes facts and an offer with provenance", async () => {
    const brand = await addBrand();
    const entity = await addEntity("Breville Barista Express", "breville-barista-express");
    await db.productFact.create({ data: { productEntityId: entity.id, field: "mpn", value: "BES870XL", source: "REVIEW_SOURCE", sourceName: "Example Reviews", sourceKey: "https://reviews.example.test/x", sourceUrl: "https://reviews.example.test/x", observedAt: new Date(), matchBasis: "review-source" } });
    const raw = item();
    const { collected } = await crawl(brand, [raw]);
    expect(collected).toMatchObject({ collected: 1 });

    const stored = await db.commerceRawRecord.findMany();
    expect(stored).toHaveLength(1);
    expect(stored[0].payload).toEqual(raw);
    expect(stored[0]).toMatchObject({ url: EXPRESS_URL, purpose: "PRODUCT" });
    expect(stored[0].contentHash).toMatch(/^[0-9a-f]{64}$/);

    const product = await db.commerceProduct.findUniqueOrThrow({ where: { canonicalUrl: EXPRESS_URL } });
    expect(product).toMatchObject({ identityStatus: "MATCHED", productEntityId: entity.id, name: "Breville Barista Express", mpn: "BES870XL", gtin: "0021614062161", brandId: brand.id, lastRawId: stored[0].id });
    const log = await db.commerceMatchLog.findMany();
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ result: "MATCHED", basis: "mpn", productEntityId: entity.id });

    const price = await db.productFact.findFirstOrThrow({ where: { productEntityId: entity.id, field: "price" } });
    expect(price).toMatchObject({ value: 599.95, unit: "USD", source: "MANUFACTURER", sourceKey: EXPRESS_URL, sourceUrl: EXPRESS_URL, matchBasis: "mpn", confidence: 1, extractionMethod: "apify-web-scraper:json-ld" });
    expect(price.discoveredAt).toBeInstanceOf(Date);
    expect(price.verifiedAt).toBeInstanceOf(Date);
    expect(await db.productFact.findFirst({ where: { productEntityId: entity.id, field: "officialUrl", value: { equals: EXPRESS_URL } } })).not.toBeNull();

    const offers = await db.commerceOffer.findMany();
    expect(offers).toHaveLength(1);
    expect(offers[0]).toMatchObject({ productId: product.id, seller: "Breville USA", sellerType: "MANUFACTURER", destinationUrl: EXPRESS_URL, affiliateUrl: null, affiliateProvider: null, affiliateStatus: "NONE", price: 599.95, listPrice: 749.95, currency: "USD", availability: "InStock", status: "FRESH", sourceRawId: stored[0].id });

    const run = await db.commerceRun.findFirstOrThrow();
    expect(run).toMatchObject({ status: "COLLECTED", pagesProcessed: 1, extracted: 1, accepted: 1, rejected: 0, usageUsd: 0.05 });
    expect(run.collectedAt).toBeInstanceOf(Date);
    expect(run.finishedAt).toBeInstanceOf(Date);
    const b = await db.commerceBrand.findUniqueOrThrow({ where: { id: brand.id } });
    expect(b).toMatchObject({ crawlStatus: "OK", consecutiveFailures: 0 });
    expect(b.nextCrawlAt!.getTime() - b.lastCrawlAt!.getTime()).toBe(24 * 3_600_000);
    // The resolver's snapshot now shows the manufacturer price.
    const e = await db.productEntity.findUniqueOrThrow({ where: { id: entity.id } });
    expect((e.factSummary as { fields: { price: { value: number; source: string } } }).fields.price).toMatchObject({ value: 599.95, source: "MANUFACTURER" });
  });

  it("matches on brand + name with confidence 0.9 when no identifier is known", async () => {
    const brand = await addBrand();
    const entity = await addEntity("Breville Barista Express", "breville-barista-express");
    await crawl(brand, [item()]);
    const f = await db.productFact.findFirstOrThrow({ where: { productEntityId: entity.id, field: "productName" } });
    expect(f).toMatchObject({ matchBasis: "brand+name", confidence: 0.9 });
  });

  it("rejects a variant and an ambiguous match with a logged reason; no facts attached, the official page keeps its own offer", async () => {
    const brand = await addBrand();
    await addEntity("Breville Barista Pro", "breville-barista-pro");
    await crawl(brand, [item()]);
    let p = await db.commerceProduct.findUniqueOrThrow({ where: { canonicalUrl: EXPRESS_URL } });
    expect(p).toMatchObject({ identityStatus: "MATCH_REJECTED", productEntityId: null });
    expect(p.identityReason).toContain("Barista Pro");
    expect(await db.commerceMatchLog.count({ where: { result: "MATCH_REJECTED" } })).toBe(1);
    expect(await db.productFact.count()).toBe(0);
    // The official page (with its stated model/SKU) is a product in its own right: its offer is
    // stored for verified deals, but nothing is attached to a Made4Buyers product.
    expect(await db.commerceOffer.count()).toBe(1);

    // Two Made4Buyers products that both read as this page: ambiguous, never attached.
    await addEntity("Breville Barista Express", "breville-barista-express");
    await addEntity("Breville the Barista Express", "breville-the-barista-express");
    await crawl(brand, [item()]);
    p = await db.commerceProduct.findUniqueOrThrow({ where: { canonicalUrl: EXPRESS_URL } });
    expect(p).toMatchObject({ identityStatus: "MATCH_REJECTED", productEntityId: null });
    expect(p.identityReason).toMatch(/ambiguous: 2/);
    expect(await db.commerceMatchLog.count()).toBe(2);
    expect(await db.productFact.count()).toBe(0);
    expect(await db.commerceOffer.count()).toBe(1);
  });

  it("marks a product UNMATCHED when the brand has no Made4Buyers product, and counts unreadable items", async () => {
    const brand = await addBrand();
    await crawl(brand, [item(), { m4bCommerce: 1, url: "https://www.breville.com/us/en/products/espresso/none.html", jsonLd: [] }]);
    expect(await db.commerceProduct.findUniqueOrThrow({ where: { canonicalUrl: EXPRESS_URL } })).toMatchObject({ identityStatus: "UNMATCHED" });
    const run = await db.commerceRun.findFirstOrThrow();
    expect(run).toMatchObject({ pagesProcessed: 2, extracted: 1, accepted: 0, rejected: 2 });
    expect(JSON.stringify(run.errors)).toContain("NO_PRODUCT");
    expect(await db.commerceRawRecord.count()).toBe(2);
  });

  it("keeps all existing data and backs the brand off when a run fails", async () => {
    const brand = await addBrand();
    const entity = await addEntity("Breville Barista Express", "breville-barista-express");
    await crawl(brand, [item()]);
    const before = { facts: await db.productFact.count(), offers: await db.commerceOffer.findMany(), product: await db.commerceProduct.findFirstOrThrow() };

    const started = await startProductRun((await db.commerceBrand.findUniqueOrThrow({ where: { id: brand.id } })), [EXPRESS_URL], "test");
    runs.get(started.apifyRunId!)!.status = "FAILED";
    runs.get(started.apifyRunId!)!.statusMessage = "crawler crashed";
    const now = new Date();
    const r = await collectCommerceRuns("test", now);
    expect(r.results?.[0]).toMatchObject({ status: "FAILED" });
    expect(await db.commerceRun.findUniqueOrThrow({ where: { id: started.runId } })).toMatchObject({ status: "FAILED" });
    const b = await db.commerceBrand.findUniqueOrThrow({ where: { id: brand.id } });
    expect(b).toMatchObject({ crawlStatus: "FAILED", consecutiveFailures: 1 });
    expect(b.lastError).toContain("crawler crashed");
    expect(b.nextCrawlAt!.getTime() - now.getTime()).toBe(2 * 3_600_000);
    expect(await db.productFact.count()).toBe(before.facts);
    expect(await db.commerceOffer.findMany()).toEqual(before.offers);
    expect(await db.commerceProduct.findFirstOrThrow()).toEqual(before.product);
    expect((await db.productEntity.findUniqueOrThrow({ where: { id: entity.id } })).id).toBe(entity.id);
    // The next failure doubles the backoff.
    const again = await startProductRun(b, [EXPRESS_URL], "test");
    runs.get(again.apifyRunId!)!.status = "TIMED-OUT";
    await collectCommerceRuns("test", now);
    const b2 = await db.commerceBrand.findUniqueOrThrow({ where: { id: brand.id } });
    expect(b2.consecutiveFailures).toBe(2);
    expect(b2.nextCrawlAt!.getTime() - now.getTime()).toBe(4 * 3_600_000);
    // Admin "Retry failed" marks failed runs RETRY_QUEUED: never polled, never blocking a new run.
    await db.commerceRun.updateMany({ where: { status: { in: ["FAILED", "TIMED-OUT"] } }, data: { status: "RETRY_QUEUED" } });
    // Legacy COUPON-purpose runs (old rows) are never touched or polled here.
    await db.commerceRun.create({ data: { purpose: "COUPON", brandId: brand.id, actorId: "moJRLRc85AitArpNN", apifyRunId: "coupon-run-1", trigger: "test", status: "RUNNING" } });
    expect(await collectCommerceRuns("test", now)).toMatchObject({ checked: 0 });
    expect(await db.commerceRun.findUniqueOrThrow({ where: { apifyRunId: "coupon-run-1" } })).toMatchObject({ status: "RUNNING" });
    expect(await startProductRun(b2, [EXPRESS_URL], "test")).toMatchObject({ status: "STARTED" });
  });

  it("skips (and records why) when the monthly budget is spent or the switch is off", async () => {
    const brand = await addBrand();
    await db.commerceRun.create({ data: { purpose: "PRODUCT", brandId: brand.id, actorId: "moJRLRc85AitArpNN", trigger: "test", status: "COLLECTED", usageUsd: 30.01 } });
    const r = await startProductRun(brand, [EXPRESS_URL], "test");
    expect(r).toMatchObject({ status: "SKIPPED", code: "BUDGET_EXHAUSTED" });
    expect(await db.commerceRun.findUniqueOrThrow({ where: { id: r.runId } })).toMatchObject({ status: "SKIPPED", startUrls: 1 });
    expect(JSON.stringify((await db.commerceRun.findUniqueOrThrow({ where: { id: r.runId } })).errors)).toContain("budget");
    expect(requests.filter((q) => q.method === "POST")).toHaveLength(0);

    const env = withEnv({ COMMERCE_MONTHLY_BUDGET_USD: "10" });
    await db.automationSetting.create({ data: { key: "commerce_engine", value: "off" } });
    const off = await startProductRun(brand, [EXPRESS_URL], "test");
    env();
    expect(off).toMatchObject({ status: "SKIPPED", code: "SWITCH_OFF" });
    expect(await db.commerceRun.findUniqueOrThrow({ where: { id: off.runId } })).toMatchObject({ status: "SKIPPED" });
    expect(requests.filter((q) => q.method === "POST")).toHaveLength(0);
  });

  it("never repeats a call that already failed permanently (an Apify account/permission block), but a deliberate admin trigger always tries again", async () => {
    const brand = await db.commerceBrand.update({ where: { id: (await addBrand()).id }, data: { crawlStatus: "APIFY_ACTOR_NOT_APPROVED", consecutiveFailures: 3 } });
    const r = await startProductRun(brand, [EXPRESS_URL], "cron");
    expect(r).toMatchObject({ status: "SKIPPED", code: "APIFY_ACTOR_NOT_APPROVED" });
    expect(requests.filter((q) => q.method === "POST")).toHaveLength(0); // no call to Apify at all

    const admin = await startProductRun(brand, [EXPRESS_URL], "admin:owner");
    expect(admin.status).toBe("STARTED");
    expect(requests.filter((q) => q.method === "POST")).toHaveLength(1); // the admin's own "Crawl next" always tries again
  });

  it("skips without a token or without URLs", async () => {
    const brand = await addBrand();
    expect(await startProductRun(brand, [], "test")).toMatchObject({ status: "SKIPPED", code: "NO_URLS" });
    const env = withEnv({ APIFY_API_TOKEN: undefined });
    expect(await startProductRun(brand, [EXPRESS_URL], "test")).toMatchObject({ status: "SKIPPED", code: "APIFY_NOT_CONFIGURED" });
    expect(await collectCommerceRuns("test")).toMatchObject({ status: "BLOCKED_BY_ENVIRONMENT" });
    env();
    expect(await db.commerceRun.count({ where: { status: "SKIPPED" } })).toBe(2);
  });

  it("marks offers stale after the 192-hour window without deleting them", async () => {
    const brand = await addBrand();
    await addEntity("Breville Barista Express", "breville-barista-express");
    const now = new Date();
    await crawl(brand, [item()], now);
    expect(await markStaleOffers(new Date(now.getTime() + 191 * 3_600_000))).toBe(0);
    expect(await markStaleOffers(new Date(now.getTime() + 193 * 3_600_000))).toBe(1);
    expect(await db.commerceOffer.findFirstOrThrow()).toMatchObject({ status: "STALE", price: 599.95 });
  });

  it("is idempotent: re-collecting creates no duplicate raws, offers or facts", async () => {
    const brand = await addBrand();
    await addEntity("Breville Barista Express", "breville-barista-express");
    const first = new Date("2026-10-06T08:00:00Z");
    const { started } = await crawl(brand, [item()], first);
    const counts = async () => ({ raws: await db.commerceRawRecord.count(), offers: await db.commerceOffer.count(), facts: await db.productFact.count(), products: await db.commerceProduct.count() });
    const before = await counts();
    expect(await collectCommerceRuns("test")).toMatchObject({ checked: 0, collected: 0 });
    // Force a re-collect of the same run.
    await db.commerceRun.update({ where: { id: started.runId }, data: { status: "SUCCEEDED" } });
    const later = new Date("2026-10-06T09:00:00Z");
    expect(await collectCommerceRuns("test", later)).toMatchObject({ collected: 1 });
    expect(await counts()).toEqual(before);
    const f = await db.productFact.findFirstOrThrow({ where: { field: "price" } });
    expect(f.discoveredAt!.toISOString()).toBe(first.toISOString());
    expect(f.verifiedAt!.toISOString()).toBe(later.toISOString());
  });

  it("processing stored pages again is not a new check: the price keeps the time it was read", async () => {
    const brand = await addBrand();
    await addEntity("Breville Barista Express", "breville-barista-express");
    const read = new Date("2026-10-06T08:00:00Z");
    const { started } = await crawl(brand, [item()], read);
    await db.commerceRawRecord.updateMany({ data: { fetchedAt: read } });
    await db.commerceRun.update({ where: { id: started.runId }, data: { status: "SUCCEEDED" } });
    expect(await collectCommerceRuns("test", new Date("2026-10-20T08:00:00Z"))).toMatchObject({ collected: 1 });
    expect((await db.commerceOffer.findFirstOrThrow()).observedAt.toISOString()).toBe(read.toISOString());
  });

  it("keeps a previous value when the page no longer states it", async () => {
    const brand = await addBrand();
    await crawl(brand, [item()]);
    const ld = expressJsonLd() as Array<Record<string, unknown>>;
    delete ld[0].gtin13;
    delete ld[0].color;
    await crawl(await db.commerceBrand.findUniqueOrThrow({ where: { id: brand.id } }), [item({ jsonLd: ld })]);
    const p = await db.commerceProduct.findUniqueOrThrow({ where: { canonicalUrl: EXPRESS_URL } });
    expect(p.gtin).toBe("0021614062161");
    const data = p.data as { product: Record<string, unknown>; preservedFields: string[] };
    expect(data.product.color).toBe("Brushed Stainless Steel");
    expect(data.preservedFields.sort()).toEqual(["color", "gtin"]);
    expect(await db.commerceRawRecord.count()).toBe(2); // one per run, both unchanged
  });
});

describe("multi-brand run: one Apify call, many brands", () => {
  const ACME_URL = "https://www.acme.example/products/widget-1";
  const acmeItem = () => ({
    m4bCommerce: 1,
    url: ACME_URL,
    canonicalUrl: ACME_URL,
    title: "Widget One",
    jsonLd: [{ "@context": "https://schema.org", "@type": "Product", name: "Widget One", sku: "WID-1", offers: { "@type": "Offer", price: "19.99", priceCurrency: "USD", availability: "https://schema.org/InStock" } }],
    meta: {},
    h1: "Widget One",
    lang: "en-US",
  });
  const addAcme = () => db.commerceBrand.create({ data: { name: "Acme", slug: "acme", officialDomain: "www.acme.example", productUrls: [ACME_URL], productUrlPatterns: ["https://www.acme.example/products/**"], maxProductsPerRun: 1, crawlFrequencyHours: 24 } });

  it("buildMultiBrandActorInput: one run, every brand's own productPatterns keyed by its own host", () => {
    const body = buildMultiBrandActorInput([
      { brand: { productUrlPatterns: ["https://a.example/products/**"] }, host: "a.example", urls: ["https://a.example/products/x"] },
      { brand: { productUrlPatterns: [] }, host: "b.example", urls: ["https://b.example/p/y"] },
    ]);
    expect(body.startUrls).toEqual([{ url: "https://a.example/products/x" }, { url: "https://b.example/p/y" }]);
    expect(Object.keys(body.customData.brandsByHost)).toEqual(["a.example", "b.example"]);
    expect(body.customData.brandsByHost["b.example"].productPatterns).toEqual([expect.stringContaining("example")]); // falls back to an exact-URL pattern with no productUrlPatterns
  });

  it("one Apify call started for two brands at once, each page attributed to its own brand on collection", async () => {
    const breville = await addBrand();
    const acme = await addAcme();
    nextItems = [item(), acmeItem()];
    const started = await startMultiBrandRun([breville, acme], "test");
    expect(started).toMatchObject({ status: "STARTED", brands: 2, urls: 2 });
    expect(requests.filter((r) => r.method === "POST" && /\/runs$/.test(r.path))).toHaveLength(1); // exactly one Apify call for both brands
    expect((await db.commerceRun.findUniqueOrThrow({ where: { id: started.runId } })).brandId).toBeNull();

    runs.get(started.apifyRunId!)!.status = "SUCCEEDED";
    const collected = await collectCommerceRuns("test");
    expect(collected.collected).toBe(1);

    expect((await db.commerceProduct.findUniqueOrThrow({ where: { canonicalUrl: EXPRESS_URL } })).brandId).toBe(breville.id);
    const acmeProduct = await db.commerceProduct.findUniqueOrThrow({ where: { canonicalUrl: ACME_URL } });
    expect(acmeProduct.brandId).toBe(acme.id);
    expect((await db.commerceOffer.findFirstOrThrow({ where: { productId: acmeProduct.id } })).price).toBe(19.99);
    for (const id of [breville.id, acme.id]) expect((await db.commerceBrand.findUniqueOrThrow({ where: { id } })).crawlStatus).toBe("OK");
  });

  it("a brand with no product URLs is left out of the call (and said why), instead of failing the whole batch", async () => {
    const breville = await addBrand();
    // No productUrls of its own, and its domain can't be reached for sitemap discovery either: left out, not a batch-wide failure.
    const noUrls = await db.commerceBrand.create({ data: { name: "Empty", slug: "empty-brand", officialDomain: "empty.example", crawlFrequencyHours: 24 } });
    nextItems = [item()];
    const r = await startMultiBrandRun([breville, noUrls], "test");
    expect(r).toMatchObject({ status: "STARTED", brands: 1, urls: 1 });
    expect(r.skippedBrands).toHaveLength(1);
    expect(r.skippedBrands[0].slug).toBe("empty-brand");
  });

  it("a brand with a permanent error is left out automatically, but an admin trigger includes it", async () => {
    const breville = await addBrand();
    const blocked = await db.commerceBrand.update({ where: { id: (await addAcme()).id }, data: { crawlStatus: "APIFY_ACTOR_NOT_APPROVED", consecutiveFailures: 2 } });
    nextItems = [item()];
    const auto = await startMultiBrandRun([breville, blocked], "cron");
    expect(auto).toMatchObject({ brands: 1, urls: 1 });
    expect(auto.skippedBrands).toEqual([{ slug: "acme", reason: expect.stringContaining("permanent error") }]);

    nextItems = [item(), acmeItem()];
    const admin = await startMultiBrandRun([breville, blocked], "admin:owner");
    expect(admin).toMatchObject({ status: "STARTED", brands: 2, urls: 2 });
  });
});

describe("live-sample regressions", () => {
  it("an official-site page without a stated brand is that brand's product; non-USD offers are not written for a US brand", async () => {
    const brand = await addBrand();
    await addEntity("Breville Barista Express", "breville-barista-express");
    const ld = expressJsonLd()[0] as Record<string, unknown>;
    delete ld.brand;
    const offers = ([] as unknown[]).concat(ld.offers ?? []).map((o) => ({ ...(o as Record<string, unknown>), priceCurrency: "EUR" }));
    const { collected } = await crawl(brand, [item({ jsonLd: [{ ...ld, offers }] })]);
    expect(collected).toMatchObject({ collected: 1 });
    expect(await db.commerceProduct.findFirstOrThrow()).toMatchObject({ identityStatus: "MATCHED" });
    expect(await db.commerceOffer.count()).toBe(0);
  });
});

describe("standalone official products (no Made4Buyers review)", () => {
  it("stores the official price of an identified product for deals, but not for a page without an identifier", async () => {
    const brand = await addBrand();
    await crawl(brand, [item()]);
    const p = await db.commerceProduct.findUniqueOrThrow({ where: { canonicalUrl: EXPRESS_URL } });
    expect(p).toMatchObject({ identityStatus: "UNMATCHED", productEntityId: null });
    expect(await db.commerceOffer.count({ where: { productId: p.id } })).toBe(1);
    expect(await db.productFact.count()).toBe(0);

    const ld = { ...(expressJsonLd()[0] as Record<string, unknown>) };
    for (const k of ["sku", "gtin", "gtin13", "gtin12", "mpn", "model", "productID"]) delete ld[k];
    const url = "https://www.breville.com/us/en/products/espresso/no-identifier.html";
    await crawl(brand, [item({ url, canonicalUrl: url, jsonLd: [{ ...ld, url }] })]);
    const q = await db.commerceProduct.findUnique({ where: { canonicalUrl: url } });
    if (q) expect(await db.commerceOffer.count({ where: { productId: q.id } })).toBe(0);
  });
});

describe("standalone official products without a stated price", () => {
  it("store no offer row at all (nothing to list, nothing to redirect to)", async () => {
    const brand = await addBrand();
    const ld = { ...(expressJsonLd()[0] as Record<string, unknown>) };
    const offers = ([] as unknown[]).concat(ld.offers ?? []).map((o) => { const x = { ...(o as Record<string, unknown>) }; delete x.price; delete x.priceSpecification; return x; });
    await crawl(brand, [item({ jsonLd: [{ ...ld, offers }], meta: { "og:title": "the Barista Express™" } })]);
    expect(await db.commerceProduct.count()).toBe(1);
    expect(await db.commerceOffer.count()).toBe(0);
  });
});
