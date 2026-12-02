import { renderToReadableStream } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { addMapping, importMappings, listMappings, removeMapping } from "@/lib/commerce/reviewed-price/mapping";
import { runReviewedPriceCheck } from "@/lib/commerce/reviewed-price/check";
import { runOwnerList, runWeeklyOwnerList } from "@/lib/commerce/reviewed-price/owner-list";
import { db } from "@/lib/db";
import { updateProductEntity } from "@/lib/admin/content-entities";
import { resolveEntity } from "@/lib/entities/resolve";
import { loadDealCardImages } from "@/lib/images/deal-card-images";
import { cardImage, cardSelect } from "@/lib/public/queries";
import { JOBS, runJob } from "@/lib/jobs/registry";
import { CRON_GROUPS } from "@/lib/jobs/cron-groups";
import { freeFetchOnly } from "@/lib/net/outbound-block";
import { safeFetch } from "@/lib/net/safe-fetch";
import { guardedApiCall, reservePaidCall } from "@/lib/ops/api-guard";
import { runIngestion } from "@/lib/pipeline/ingest";
import { enrichProduct } from "@/lib/products/enrich";
import { buildPageRenderModel } from "@/lib/pipeline/render-model";
import { freshOffersForReview, publishedFreshOffers, reviewedPriceStats } from "@/lib/public/offers";
import { GET as goRedirect } from "@/app/go/[id]/route";
import { seedTaxonomy } from "@/lib/taxonomy/persist";
import { resetDb } from "../support/db";
import { withEnv } from "../support/env";
import { startBrandApifyRun } from "@/lib/commerce/admin-jobs";
import { logoDueWhere } from "@/lib/commerce/brand-logos";
import { dueBrands, toggleBrand } from "@/lib/commerce/brands";
import { runCommerceDiscover, runDealPriceRecheck, runMultiBrandCrawl } from "@/lib/commerce/pipeline";
import { reviewedPriceBrands } from "@/lib/commerce/reviewed-price/brands";
import { runWeeklyRefresh } from "@/lib/commerce/weekly-refresh";

/**
 * reviewed-price-check against a local stub: the network library itself is replaced, so every real
 * guard of safeFetch (host gate, redirects) still runs and nothing leaves the process.
 */
type Reply = { status?: number; type?: string; body?: string; location?: string };
const web = vi.hoisted(() => ({ pages: new Map<string, Reply>(), calls: [] as string[] }));
vi.mock("undici", async (importOriginal) => ({
  ...(await importOriginal<typeof import("undici")>()),
  fetch: async (url: string, init: { method?: string }) => {
    web.calls.push(`${init.method ?? "GET"} ${url}`);
    const p = web.pages.get(url) ?? (url.endsWith("/robots.txt") ? { type: "text/plain", body: "User-agent: *\nAllow: /\n" } : { status: 404 });
    const headers: Record<string, string> = { "content-type": p.type ?? "text/html" };
    if (p.location) headers.location = p.location;
    return new Response(init.method === "HEAD" ? null : (p.body ?? ""), { status: p.status ?? 200, headers });
  },
}));
vi.mock("next/cache", () => ({ unstable_cache: <T>(fn: T) => fn, revalidatePath: () => undefined, revalidateTag: () => undefined }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  permanentRedirect: () => undefined,
  redirect: () => undefined,
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));
const { default: ReviewPage } = await import("@/app/review/[slug]/page");

const SITE = "https://www.acme-gear.com";
const URL1 = `${SITE}/products/widget-300`;
const IMG = "https://cdn.shopify.com/s/files/widget-300.jpg";
const HOUR = 3_600_000;
const ctx = { actor: "owner@test" };
const withEnvDuring = async (env: Record<string, string>, fn: () => Promise<void>) => {
  const undo = withEnv(env);
  try {
    await fn();
  } finally {
    undo();
  }
};
let restore: () => void;

beforeAll(async () => {
  await seedTaxonomy();
  restore = withEnv({ CONTENT_API_URL: undefined, AUTO_PUBLISH_ENABLED: undefined, AFFILIATE_PROVIDER: undefined, PRODUCT_PRICE_MAX_AGE_HOURS: undefined, PEXELS_API_KEY: undefined, UNSAFE_ALLOW_LOOPBACK_FOR_TESTS: "false" });
});
afterAll(() => restore());
beforeEach(async () => {
  await resetDb();
  web.pages.clear();
  web.calls.length = 0;
});

async function seed() {
  await runIngestion({ trigger: "test", source: "apify:example", items: [{ id: "w300", title: "Acme Widget 300 review", body: "The Acme Widget 300 is a repairable ultraportable with swappable ports, a bright 2.8K display and solid battery life. We tested it for two weeks of daily work and travel.", summary: "A repairable laptop that is easy to upgrade.", url: "https://reviews.example.test/reviews/w300", productName: "Acme Widget 300", brand: "Acme", category: "laptops", publishedAt: new Date(Date.now() - 86_400_000).toISOString() }] });
  const review = await db.normalizedReview.findFirstOrThrow({ where: { sourceId: "w300" } });
  expect(review.status, review.statusReason ?? JSON.stringify(review.qaFailures)).toBe("PUBLISHED");
  const { productEntityId } = await db.contentEntity.findFirstOrThrow({ where: { normalizedReviewId: review.id, role: "PRIMARY" } });
  await db.commerceBrand.create({ data: { name: "Acme", slug: "acme", officialDomain: "www.acme-gear.com" } });
  web.calls.length = 0;
  return { review, productEntityId };
}

const ld = (over: Record<string, unknown> = {}) => ({ "@context": "https://schema.org", "@type": "Product", name: "Acme Widget 300", brand: { "@type": "Brand", name: "Acme" }, image: IMG, offers: { "@type": "Offer", price: "199.00", priceCurrency: "USD", availability: "https://schema.org/InStock", seller: { name: "Some Marketplace" } }, ...over });
const html = (node: unknown, extra = "") => ({ body: `<html><head>${extra}<script type="application/ld+json">${JSON.stringify(node)}</script></head><body><h1>Widget</h1></body></html>` });
const serve = (node: unknown = ld(), url = URL1) => {
  web.pages.set(url, html(node));
  web.pages.set(IMG, { type: "image/jpeg" });
};
const confirm = (ref: string, url = URL1, variant: string | null = null) => addMapping(ref, url, variant, ctx);
const run = () => runJob("reviewed-price-check", "admin:t") as Promise<{ prices: number; rejected: number; results: Array<{ status: string; reason: string | null; image?: string | null }> }>;

describe("exact hit", () => {
  it("shows the maker's price and photo on the review page, once per page fetch, idempotently", async () => {
    const { review, productEntityId } = await seed();
    await db.imageAsset.updateMany({ where: { normalizedReviewId: review.id }, data: { isPrimary: false } });
    const placeholder = await db.imageAsset.create({ data: { normalizedReviewId: review.id, sourceType: "PLACEHOLDER", sourceUrl: "/placeholders/laptops.svg", licenseState: "OWNED_PLACEHOLDER", enrichmentStatus: "FALLBACK", isFallback: true } });
    serve();
    expect(await confirm(review.slug)).toMatchObject({ ok: true, change: "ADD" });
    expect(web.calls).toEqual([]);

    expect(await run()).toMatchObject({ prices: 1, images: 1, rejected: 0 });
    expect(web.calls.filter((c) => c === `GET ${URL1}`)).toHaveLength(1);
    expect(await freshOffersForReview(review.id)).toEqual([expect.objectContaining({ seller: "Acme", sellerType: "MANUFACTURER", price: 199, currency: "USD", url: URL1 })]);
    const model = await buildPageRenderModel(review.id);
    expect(model.image).toMatchObject({ url: IMG, isFallback: false, attribution: "Image: official maker image", attributionUrl: null });
    const stream = await renderToReadableStream(await ReviewPage({ params: Promise.resolve({ slug: review.slug }) }));
    await stream.allReady;
    const page = (await new Response(stream).text()).replace(/<!-- -->/g, "");
    expect(page).toContain("$199");
    expect(page).toContain("at Acme");
    expect(page).toContain("checked <time");
    expect(page).toContain(IMG);
    expect(page).not.toContain("Some Marketplace");

    expect(await run()).toMatchObject({ prices: 1 });
    expect(await db.commerceProduct.count()).toBe(1);
    expect(await db.commerceOffer.count()).toBe(1);
    expect(await db.commerceMatchLog.count({ where: { productEntityId } })).toBe(1);
    expect(await db.imageAsset.count({ where: { normalizedReviewId: review.id, sourceType: "OFFICIAL_SITE" } })).toBe(1);
    // Both reads are kept as history, and no existing image row was removed.
    expect(await db.commerceRawRecord.count()).toBe(2);
    expect(await db.imageAsset.findUnique({ where: { id: placeholder.id } })).toMatchObject({ isPrimary: false });
    expect(web.calls.every((c) => /https:\/\/(www\.acme-gear\.com|cdn\.shopify\.com)\//.test(c))).toBe(true);
  });

  it("replaces a stored Pexels row: the official photo reaches the card, the article page and the deal card", async () => {
    const { review, productEntityId } = await seed();
    await db.imageAsset.updateMany({ where: { normalizedReviewId: review.id }, data: { isPrimary: false } });
    await db.imageAsset.create({ data: { normalizedReviewId: review.id, sourceType: "ENRICHMENT_SERVICE", sourceUrl: "https://images.pexels.com/photos/1/bag.jpeg", licenseState: "VERIFIED", enrichmentStatus: "ENRICHED", isFallback: false, subject: "ILLUSTRATIVE" } });
    expect((await buildPageRenderModel(review.id)).image.isFallback).toBe(true);
    serve();
    await confirm(review.slug);
    expect(await run()).toMatchObject({ images: 1 });
    expect((await buildPageRenderModel(review.id)).image).toMatchObject({ url: IMG, isFallback: false });
    const row = await db.normalizedReview.findUniqueOrThrow({ where: { id: review.id }, select: cardSelect });
    expect(cardImage(row)).toMatchObject({ url: IMG, isFallback: false, representative: false });
    const product = await db.commerceProduct.findFirstOrThrow({ where: { productEntityId } });
    expect((await loadDealCardImages([product.id])).get(product.id)).toMatchObject({ kind: "official", src: IMG });
  });

  it("stores the page's stated specs with provenance, shows them, and withdraws what it stops stating", async () => {
    const { review, productEntityId } = await seed();
    const serveSpecs = (table: string) => web.pages.set(URL1, { body: `${html(ld()).body}<table>${table}</table>` });
    web.pages.set(IMG, { type: "image/jpeg" });
    serveSpecs("<tr><th>Weight</th><td>1.3 kg</td></tr><tr><th>Processor</th><td>Acme M1</td></tr>");
    await confirm(review.slug);
    await runJob("reviewed-price-check", "admin:t");
    const specs = () => db.productFact.findMany({ where: { productEntityId, extractionMethod: "spec:table" }, orderBy: { field: "asc" }, select: { field: true, value: true, source: true, sourceUrl: true } });
    expect(await specs()).toEqual([
      { field: "processor", value: "Acme M1", source: "MANUFACTURER", sourceUrl: URL1 },
      { field: "weight", value: "1.3 kg", source: "MANUFACTURER", sourceUrl: URL1 },
    ]);
    expect((await buildPageRenderModel(review.id)).productData?.fields.weight).toMatchObject({ value: "1.3 kg" });

    serveSpecs("<tr><th>Weight</th><td>1.3 kg</td></tr><tr><th>Weight</th><td>1.6 kg</td></tr>");
    const r = (await runJob("reviewed-price-check", "admin:t")) as { results: Array<{ specConflicts?: string[] }> };
    expect(r.results[0].specConflicts).toEqual(["weight: 1.3 kg | 1.6 kg"]);
    expect(await specs()).toEqual([]);
    expect((await buildPageRenderModel(review.id)).productData?.fields.weight).toBeUndefined();
  });

  it("the free enrich job fills stored products from their name and stored source specs", async () => {
    const { productEntityId } = await seed();
    await db.productEntity.update({ where: { id: productEntityId }, data: { name: "Acme Pack 15L", categorySlug: "luggage-travel" } });
    const brand = await db.commerceBrand.findFirstOrThrow({ where: { slug: "acme" } });
    await db.commerceProduct.create({ data: { canonicalUrl: URL1, brandId: brand.id, productEntityId, identityStatus: "MATCHED", name: "Acme Pack 15L", data: { specs: [{ name: "Material", value: "Nylon" }] }, observedAt: new Date() } });
    await enrichProduct(productEntityId);
    const summary = (await db.productEntity.findUniqueOrThrow({ where: { id: productEntityId } })).factSummary as unknown as { fields: Record<string, { value: unknown; source: string }> };
    expect(summary.fields.capacity).toMatchObject({ value: "15 L", source: "REVIEW_SOURCE" });
    expect(summary.fields.material).toMatchObject({ value: "Nylon", source: "MANUFACTURER" });
  });

  it("a dry run reports the price and photo and writes nothing", async () => {
    const { review } = await seed();
    serve();
    await confirm(review.slug);
    const images = await db.imageAsset.count();
    const r = (await runJob("reviewed-price-check-dry", "admin:t")) as { prices: number; results: unknown[]; reason: string };
    expect(r.results).toEqual([expect.objectContaining({ status: "PRICE", price: 199, currency: "USD", image: IMG })]);
    expect(r.reason).toContain("Dry run, nothing written");
    expect([await db.commerceProduct.count(), await db.commerceOffer.count(), await db.commerceRun.count(), await db.imageAsset.count()]).toEqual([0, 0, 0, images]);
  });

  it("hides the price after the 8-day window, and removing the URL hides it at once without deleting", async () => {
    const { review, productEntityId } = await seed();
    serve();
    await confirm(review.slug);
    await runReviewedPriceCheck("admin:t", { now: new Date(Date.now() - 193 * HOUR) });
    expect(await db.commerceOffer.count()).toBe(1);
    expect(await freshOffersForReview(review.id)).toEqual([]);
    await run();
    expect(await freshOffersForReview(review.id)).toHaveLength(1);
    expect(await removeMapping(productEntityId, ctx)).toBe(true);
    expect(await freshOffersForReview(review.id)).toEqual([]);
    expect(await db.commerceOffer.count()).toBe(1);
  });
});

describe("shared page, photo only and the owner list", () => {
  it("gives two reviews on one page only distinct confirmed variants", async () => {
    const { review } = await seed();
    await runIngestion({ trigger: "test", source: "apify:example", items: [{ id: "w500", title: "Acme Widget 500 review", body: "The Acme Widget 500 is a larger repairable laptop with swappable ports, a bright 2.8K display and long battery life. We tested it for two weeks of daily work and travel.", summary: "A larger repairable laptop that is easy to upgrade.", url: "https://reviews.example.test/reviews/w500", productName: "Acme Widget 500", brand: "Acme", category: "laptops", publishedAt: new Date(Date.now() - 86_400_000).toISOString() }] });
    const second = await db.normalizedReview.findFirstOrThrow({ where: { sourceId: "w500" } });
    expect(await confirm(review.slug, URL1, "A-3")).toMatchObject({ ok: true });
    expect(await confirm(second.slug, URL1, null)).toMatchObject({ ok: false });
    expect(await confirm(second.slug, URL1, "a-3")).toMatchObject({ ok: false });
    expect(await confirm(second.slug, URL1, "A-5")).toMatchObject({ ok: true });
    expect(await addMapping(second.slug, URL1, "A-5", ctx, { image: "https://images.publisher.com/a.jpg" })).toMatchObject({ ok: false });
  });

  it("creates the missing brand and imports its page once, audited; the dry run writes nothing", async () => {
    const { review } = await seed();
    await db.commerceBrand.deleteMany();
    const text = `${review.slug},${URL1},,Acme,www.acme-gear.com,photo-only,${IMG}`;
    expect(await runOwnerList(ctx, { text })).toMatchObject({ applied: false, valid: 1, rejected: 0, brands: ["Acme (www.acme-gear.com)"] });
    expect([await db.commerceBrand.count(), await db.automationSetting.count({ where: { key: { startsWith: "reviewed-price-url:" } } })]).toEqual([0, 0]);
    expect(await runOwnerList(ctx, { text, apply: true })).toMatchObject({ valid: 1, rows: [expect.objectContaining({ change: "ADD", photoOnly: true, image: IMG })] });
    expect(await runOwnerList(ctx, { text, apply: true })).toMatchObject({ brands: [], rows: [expect.objectContaining({ change: "UNCHANGED" })] });
    expect(await db.commerceBrand.count()).toBe(1);
    expect(await db.auditLog.count({ where: { action: "commerce_brand.create" } })).toBe(1);
    web.pages.set(URL1, { body: `<html><head><meta property="og:title" content="Widget 300 | Acme"></head><body><img src="${IMG}"></body></html>` });
    web.pages.set(IMG, { type: "image/jpeg" });
    expect(await run()).toMatchObject({ prices: 0, results: [expect.objectContaining({ status: "NO_PRICE", image: IMG })] });
    expect(await db.commerceOffer.count()).toBe(0);
    expect(await db.imageAsset.count({ where: { normalizedReviewId: review.id, sourceType: "OFFICIAL_SITE" } })).toBe(1);
  });
});

describe("the weekly run applies the owner list", () => {
  it("adds once, updates only what it saved, and never undoes an admin's removal or edit", async () => {
    const { review, productEntityId } = await seed();
    await db.commerceBrand.deleteMany();
    const row = (url: string) => `${review.slug},${url},,Acme,www.acme-gear.com`;
    expect(await runWeeklyOwnerList({ text: row(URL1) })).toMatchObject({ valid: 1, changed: 1, brandsAdded: 1 });
    expect(await db.commerceBrand.findFirstOrThrow()).toMatchObject({ enabled: false });
    expect(await runWeeklyOwnerList({ text: row(URL1) })).toMatchObject({ valid: 1, changed: 0, brandsAdded: 0 });
    expect(await runWeeklyOwnerList({ text: row(`${URL1}-v2`) })).toMatchObject({ changed: 1 });
    // An admin saves another URL: the list leaves it alone.
    await confirm(review.slug, `${SITE}/products/widget-admin`);
    expect(await runWeeklyOwnerList({ text: row(URL1) })).toMatchObject({ changed: 0, keptAdminMapping: 1 });
    // An admin removes it: the list does not add it again.
    await removeMapping(productEntityId, ctx);
    expect(await runWeeklyOwnerList({ text: row(URL1) })).toMatchObject({ changed: 0, keptAdminRemoval: 1 });
    expect(await db.automationSetting.count({ where: { key: { startsWith: "reviewed-price-url:" } } })).toBe(0);
    expect(web.calls).toEqual([]);
  });
});

describe("the owner list sets a missing product brand", () => {
  const row = (slug: string) => `${slug},${URL1},,Acme,www.acme-gear.com`;
  const brandless = async () => {
    const s = await seed();
    await db.commerceBrand.deleteMany();
    await db.productEntity.update({ where: { id: s.productEntityId }, data: { brand: null, brandSlug: null } });
    await db.extractedEntities.updateMany({ data: { overrides: {} } });
    return s;
  };
  const brandOf = async (id: string) => (await db.productEntity.findUniqueOrThrow({ where: { id } })).brand;

  it("is reported by the dry run, applied once with an audit entry, and kept by reprocessing; the brand stays free-check-only", async () => {
    const { review, productEntityId } = await brandless();
    expect(await runOwnerList(ctx, { text: row(review.slug) })).toMatchObject({ applied: false, valid: 1, rejected: 0, productBrands: [expect.stringMatching(/: Acme$/)], brands: ["Acme (www.acme-gear.com)"] });
    expect([await brandOf(productEntityId), await db.commerceBrand.count(), await db.auditLog.count({ where: { action: "reviewed_price.product_brand_set" } })]).toEqual([null, 0, 0]);

    expect(await runWeeklyOwnerList({ text: row(review.slug) })).toMatchObject({ valid: 1, changed: 1, brandsAdded: 1, productBrandsSet: 1 });
    expect(await db.productEntity.findUniqueOrThrow({ where: { id: productEntityId } })).toMatchObject({ brand: "Acme", brandSlug: "acme" });
    expect(await runWeeklyOwnerList({ text: row(review.slug) })).toMatchObject({ changed: 0, productBrandsSet: 0 });
    expect(await db.auditLog.count({ where: { action: "reviewed_price.product_brand_set", entityId: productEntityId } })).toBe(1);
    expect(await db.commerceBrand.findFirstOrThrow()).toMatchObject({ enabled: false });

    const name = (await db.productEntity.findUniqueOrThrow({ where: { id: productEntityId } })).name;
    await resolveEntity(name, { brand: "Somebody Else" });
    expect(await brandOf(productEntityId)).toBe("Acme");
    expect(web.calls).toEqual([]);
  });

  it("never overwrites a brand or an editor's decision, and needs the review to name the brand and the row to be valid", async () => {
    const { review, productEntityId } = await brandless();
    const untouched = async (text: string, expected: string | null = null) => {
      expect(await runOwnerList(ctx, { text, apply: true })).toMatchObject({ productBrands: [] });
      expect(await brandOf(productEntityId)).toBe(expected);
    };
    // The review does not name this brand.
    await untouched(`${review.slug},https://www.other-gear.com/p/1,,Other,www.other-gear.com`);
    // The row itself is rejected (not on the brand's domain).
    await untouched(`${review.slug},https://elsewhere.example/p/1,,Acme,www.acme-gear.com`);
    // An editor said the article has no brand.
    await db.extractedEntities.updateMany({ where: { normalizedReviewId: review.id }, data: { overrides: { brand: { value: "", source: "ADMIN" } } } });
    await untouched(row(review.slug));
    await db.extractedEntities.updateMany({ data: { overrides: {} } });
    // An editor cleared it on the product.
    await updateProductEntity(productEntityId, { brand: "Wrong" }, ctx);
    await untouched(row(review.slug), "Wrong");
    await updateProductEntity(productEntityId, { brand: null }, ctx);
    await untouched(row(review.slug));
    expect(await db.auditLog.count({ where: { action: "reviewed_price.product_brand_set" } })).toBe(0);
  });
});

describe("the owner list is fully automatic for image-only rows", () => {
  it("sets the maker as brand even when the article was marked as having none, but never over another brand", async () => {
    const { review, productEntityId } = await seed();
    await db.commerceBrand.deleteMany();
    await db.productEntity.update({ where: { id: productEntityId }, data: { brand: null, brandSlug: null } });
    const text = `${review.slug},https://www.acme-gear.com/,,Acme,www.acme-gear.com,official-image,https://images.icecat.biz/img/gallery/shot.jpg`;
    await db.extractedEntities.updateMany({ where: { normalizedReviewId: review.id }, data: { overrides: { brand: { value: "Somebody Else", source: "ADMIN" } } } });
    expect(await runWeeklyOwnerList({ text })).toMatchObject({ productBrandsSet: 0, rejected: 1, rejectedRows: [expect.stringContaining("has no brand")] });
    await db.extractedEntities.updateMany({ where: { normalizedReviewId: review.id }, data: { overrides: { brand: { value: "", source: "ADMIN" } } } });
    expect(await runWeeklyOwnerList({ text })).toMatchObject({ productBrandsSet: 1, valid: 1, rejected: 0 });
    expect(await db.productEntity.findUniqueOrThrow({ where: { id: productEntityId } })).toMatchObject({ brand: "Acme" });
  });
});

describe("an owner-confirmed page name", () => {
  it("is saved with the mapping and prices a page that calls the product something else", async () => {
    const { review } = await seed();
    serve(ld({ name: "Pack & Hang Kit" }));
    expect(await confirm(review.slug)).toMatchObject({ ok: true });
    expect(await run()).toMatchObject({ prices: 0, rejected: 1 });
    expect(await importMappings(`${review.slug},${URL1},,,,page-name=Pack & Hang Kit`, ctx, { apply: true })).toMatchObject({ valid: 1, rows: [expect.objectContaining({ change: "REPLACE", pageName: "Pack & Hang Kit" })] });
    expect(await run()).toMatchObject({ prices: 1, rejected: 0 });
    expect((await db.commerceProduct.findFirstOrThrow()).identityReason).toMatch(/owner-confirmed page name "Pack & Hang Kit"/);
  });
});

describe("owner-list brands never reach a paid path", () => {
  it("are left out of every paid selection while the free check works, until an admin enables one", async () => {
    const { review } = await seed();
    await db.commerceBrand.deleteMany();
    const other = await db.commerceBrand.create({ data: { name: "Other", slug: "other", officialDomain: "www.other-gear.com", categories: ["laptops"] } });
    await runOwnerList(ctx, { text: `${review.slug},${URL1},,Acme,www.acme-gear.com`, apply: true });
    const brand = await db.commerceBrand.findUniqueOrThrow({ where: { slug: "acme" } });
    expect(brand.enabled).toBe(false);
    serve(ld({ offers: { "@type": "Offer", price: "199.00", priceCurrency: "USD" } }));
    expect(await run()).toMatchObject({ prices: 1, images: 1 });
    // A stored deal price that is old enough to be due for every kind of re-check.
    await db.commerceOffer.updateMany({ data: { listPrice: 249, observedAt: new Date(Date.now() - 40 * HOUR) } });

    const later = new Date(Date.now() + 30 * 24 * HOUR);
    for (const now of [new Date(), later]) expect((await dueBrands(now, 500)).map((b) => b.id)).toEqual([other.id]);
    expect(await db.commerceBrand.findMany({ where: logoDueWhere(later), select: { id: true } })).toEqual([{ id: other.id }]);
    expect(await startBrandApifyRun("acme", "PRODUCT", ctx)).toMatchObject({ status: 422 });
    web.calls.length = 0;
    await withEnvDuring({ APIFY_API_TOKEN: "test-apify-token" }, async () => {
      await db.commerceBrand.delete({ where: { id: other.id } });
      await runCommerceDiscover("cron", later);
      await runMultiBrandCrawl("cron", later);
      await runDealPriceRecheck("cron", later);
      await runWeeklyRefresh("admin:t", { now: later });
    });
    // No paid call at all. (The weekly refresh still checks the stored offer link with a free request.)
    expect(web.calls.filter((c) => c.includes("apify"))).toEqual([]);
    expect(await db.commerceRun.count({ where: { brandId: brand.id, actorId: { not: "reviewed-price-check" } } })).toBe(0);

    // The explicit opt-in: enabling makes it an ordinary brand; disabling again turns it off completely.
    await toggleBrand(brand.id);
    expect((await dueBrands(later, 500)).map((b) => b.id)).toContain(brand.id);
    await toggleBrand(brand.id);
    expect((await reviewedPriceBrands()).map((b) => b.id)).not.toContain(brand.id);
  });
});

describe("rejections", () => {
  const nothingStored = async (reviewId: string) => {
    expect(await db.commerceOffer.count()).toBe(0);
    expect(await db.commerceProduct.count()).toBe(0);
    expect(await db.imageAsset.count({ where: { normalizedReviewId: reviewId, sourceType: "OFFICIAL_SITE" } })).toBe(0);
    expect((await buildPageRenderModel(reviewId)).image.url).not.toBe(IMG);
  };

  it.each([
    ["another model", ld({ name: "Acme Widget 300 Pro" }), "WRONG_PRODUCT"],
    ["another brand", ld({ brand: { name: "Other" } }), "WRONG_BRAND"],
    ["several variants", { "@context": "https://schema.org", "@type": "ProductGroup", name: "Acme Widget 300", hasVariant: [ld({ sku: "A" }), ld({ sku: "B" })] }, "VARIANT_AMBIGUOUS"],
  ])("rejects %s: no price, no photo", async (_label, node, code) => {
    const { review } = await seed();
    serve(node);
    await confirm(review.slug);
    expect((await run()).results[0]).toMatchObject({ status: "REJECTED", reason: expect.stringContaining(code) });
    await nothingStored(review.id);
  });

  it("Shopify: needs a confirmed variant, rejects a wrong one, takes the confirmed one", async () => {
    const { review } = await seed();
    const shop = html(ld(), '<script>window.Shopify = {}; Shopify.currency = {"active":"USD"}</script>');
    for (const q of ["", "?variant=2222222", "?variant=3333333"]) web.pages.set(URL1 + q, shop);
    web.pages.set(`${URL1}.js`, { type: "application/json", body: JSON.stringify({ title: "Acme Widget 300", variants: [{ id: 1111111, title: "Black", price: 19900, available: true }, { id: 2222222, title: "XL", price: 24900, available: true }] }) });
    await confirm(review.slug);
    expect((await run()).results[0].reason).toContain("VARIANT_AMBIGUOUS");
    await confirm(review.slug, URL1, "Green");
    expect((await run()).results[0].reason).toContain("VARIANT_AMBIGUOUS");
    await confirm(review.slug, URL1, "3333333");
    expect((await run()).results[0].reason).toContain("VARIANT_MISSING");
    await nothingStored(review.id);
    await confirm(review.slug, URL1, "2222222");
    // The page's own JSON-LD still states the other variant's price: no price rather than a guess.
    expect((await run()).results[0]).toMatchObject({ status: "NO_PRICE", reason: expect.stringContaining("disagrees") });
    web.pages.set(`${URL1}?variant=2222222`, html(ld({ offers: { "@type": "Offer", price: "249.00", priceCurrency: "USD" } }), '<script>window.Shopify = {}; Shopify.currency = {"active":"USD"}</script>'));
    await run();
    expect(await freshOffersForReview(review.id)).toEqual([expect.objectContaining({ price: 249, url: `${URL1}?variant=2222222` })]);
  });

  it("reads the product JSON from the same market as the page, and skips award graphics", async () => {
    const { review } = await seed();
    const badge = "https://cdn.shopify.com/s/files/site.2026_recommended.png";
    web.pages.set(`${URL1}?country=US`, html(ld({ image: badge }), '<script>window.Shopify = {}; Shopify.currency = {"active":"USD"}</script>'));
    web.pages.set(`${URL1}.js?country=US`, { type: "application/json", body: JSON.stringify({ title: "Acme Widget 300", variants: [{ id: 1111111, title: "Default Title", price: 19900, available: true }] }) });
    web.pages.set(badge, { type: "image/png" });
    await confirm(review.slug, `${URL1}?country=US`);
    expect((await run()).results[0]).toMatchObject({ status: "PRICE", image: null });
    expect(web.calls).toContain(`GET ${URL1}.js?country=US`);
  });

  it("shows no price when the page states several prices or another currency", async () => {
    const { review } = await seed();
    await confirm(review.slug);
    for (const offers of [[{ "@type": "Offer", price: "199", priceCurrency: "USD" }, { "@type": "Offer", price: "249", priceCurrency: "USD" }], { "@type": "Offer", price: "199", priceCurrency: "EUR" }]) {
      serve(ld({ offers }));
      expect((await run()).results[0].status).toBe("NO_PRICE");
    }
    expect(await db.commerceOffer.count()).toBe(0);
  });

  it("rejects off-domain, tracked and non-https URLs before anything is fetched", async () => {
    const { review } = await seed();
    for (const url of ["https://shop.other.com/products/widget-300", "http://www.acme-gear.com/products/widget-300", `${URL1}?utm_source=x`, `${URL1}?ref=abc`, SITE]) {
      expect(await confirm(review.slug, url)).toMatchObject({ ok: false });
    }
    expect(await db.automationSetting.count({ where: { key: { startsWith: "reviewed-price-url:" } } })).toBe(0);
    expect(web.calls).toEqual([]);
  });

  it("never follows a redirect off the official domain", async () => {
    const { review } = await seed();
    web.pages.set(URL1, { status: 302, location: "https://shop.other.com/widget" });
    await confirm(review.slug);
    expect((await run()).results[0].status).toBe("FETCH_FAILED");
    expect(web.calls.some((c) => c.includes("other.com"))).toBe(false);
    await nothingStored(review.id);
  });

  it("rejects an off-domain image; the price still shows and the placeholder stays", async () => {
    const { review } = await seed();
    serve(ld({ image: "https://images.publisher.com/widget.jpg" }));
    await confirm(review.slug);
    expect((await run()).results[0]).toMatchObject({ status: "PRICE", image: null });
    expect(web.calls.some((c) => c.includes("publisher.com"))).toBe(false);
    expect(await db.imageAsset.count({ where: { normalizedReviewId: review.id, sourceType: "OFFICIAL_SITE" } })).toBe(0);
  });

  it("rejects an image URL that does not serve an image", async () => {
    const { review } = await seed();
    serve();
    web.pages.set(IMG, { type: "text/html" });
    await confirm(review.slug);
    expect((await run()).results[0]).toMatchObject({ status: "PRICE", image: null });
  });

  it("respects robots.txt: the page is never requested", async () => {
    const { review } = await seed();
    serve();
    web.pages.set(`${SITE}/robots.txt`, { type: "text/plain", body: "User-agent: *\nDisallow: /products/\n" });
    await confirm(review.slug);
    expect((await run()).results[0]).toMatchObject({ status: "FETCH_FAILED", reason: expect.stringContaining("ROBOTS_DISALLOWED") });
    expect(web.calls).toEqual([`GET ${SITE}/robots.txt`]);
    await nothingStored(review.id);
  });

  it("does not retry a failed page", async () => {
    const { review } = await seed();
    web.pages.set(URL1, { status: 500 });
    await confirm(review.slug);
    await run();
    expect(web.calls.filter((c) => c === `GET ${URL1}`)).toHaveLength(1);
  });

  it("a linked page that no admin confirmed needs an identifier, not just the name", async () => {
    const { review, productEntityId } = await seed();
    serve();
    const brand = await db.commerceBrand.findUniqueOrThrow({ where: { slug: "acme" } });
    await db.commerceProduct.create({ data: { brandId: brand.id, canonicalUrl: URL1, name: "Acme Widget 300", productEntityId, identityStatus: "MATCHED", observedAt: new Date() } });
    expect((await run()).results[0].reason).toContain("NOT_CONFIRMED");
    expect(await freshOffersForReview(review.id)).toEqual([]);
  });
});

describe("free only, weekly, importable", () => {
  it("inside the check no paid call and no other host is possible", async () => {
    const paid = vi.fn(async () => 1);
    await freeFetchOnly((u) => u.hostname === "www.acme-gear.com", async () => {
      expect(await guardedApiCall({ api: "apify", unit: "t", trigger: "t", call: paid })).toMatchObject({ status: "SKIPPED", code: "FREE_ONLY" });
      expect(await reservePaidCall("rightprice")).toMatchObject({ ok: false, code: "FREE_ONLY" });
      expect((await safeFetch("https://api.apify.com/v2/acts")).error?.kind).toBe("BLOCKED_HOST");
    });
    expect(paid).not.toHaveBeenCalled();
    expect(web.calls).toEqual([]);
  });

  it("is attached to an existing weekly cron group and honours the commerce switch", async () => {
    expect(CRON_GROUPS["weekly-content"]).toContain("reviewed-price-check");
    await db.automationSetting.create({ data: { key: "commerce_engine", value: "off" } });
    expect(await runJob("reviewed-price-check", "cron")).toMatchObject({ status: "PAUSED" });
    expect(JOBS["reviewed-price-check"].locked).toBe(true);
  });

  it("imports a seed list: dry run first, then apply, repeatably", async () => {
    const { review } = await seed();
    const list = `product,url,variant\n# note\n${review.slug},${URL1},\nunknown,${URL1},\n`;
    expect(await importMappings(list, ctx)).toMatchObject({ applied: false, valid: 1, rejected: 1 });
    expect(await db.automationSetting.count({ where: { key: { startsWith: "reviewed-price-url:" } } })).toBe(0);
    expect(await importMappings(list, ctx, { apply: true })).toMatchObject({ applied: true, valid: 1 });
    expect(await importMappings(list, ctx, { apply: true })).toMatchObject({ rows: [expect.objectContaining({ change: "UNCHANGED" }), expect.objectContaining({ ok: false })] });
    expect(await db.auditLog.count({ where: { action: "reviewed_price.url_set" } })).toBe(1);
    expect(web.calls).toEqual([]);
  });
});

describe("retired starting-price data (modes from and subscription)", () => {
  const key = (id: string) => `reviewed-price-url:${id}`;
  const render = async (slug: string) => {
    const stream = await renderToReadableStream(await ReviewPage({ params: Promise.resolve({ slug }) }));
    await stream.allReady;
    return (await new Response(stream).text()).replace(/<!-- -->/g, "");
  };

  it.each(["from", "subscription"])('a stored "%s" mapping is photo-only: no price is read from its page', async (mode) => {
    const { review, productEntityId } = await seed();
    serve();
    await db.automationSetting.create({ data: { key: key(productEntityId), value: JSON.stringify({ url: URL1, mode, addedBy: "owner@test" }) } });
    expect(await listMappings()).toEqual([expect.objectContaining({ photoOnly: true })]);
    expect(await run()).toMatchObject({ prices: 0, rejected: 0 });
    expect(await db.commerceOffer.count()).toBe(0);
    expect(await freshOffersForReview(review.id)).toEqual([]);
  });

  it("a stored STARTING offer never shows as a price, also after the next check", async () => {
    const { review, productEntityId } = await seed();
    serve();
    await confirm(review.slug);
    await run();
    await db.commerceOffer.updateMany({ data: { status: "STARTING", price: 179 } });
    await db.automationSetting.update({ where: { key: key(productEntityId) }, data: { value: JSON.stringify({ url: URL1, mode: "from" }) } });
    expect(await run()).toMatchObject({ prices: 0 });
    const offer = await db.commerceOffer.findFirstOrThrow();
    expect(offer).toMatchObject({ status: "STARTING", price: 179 });
    expect(await freshOffersForReview(review.id)).toEqual([]);
    expect(await publishedFreshOffers()).toEqual([]);
    expect((await reviewedPriceStats()).products).toBe(0);
    expect(await render(review.slug)).not.toContain("$179");
    const go = await goRedirect(new Request(`http://localhost/go/${offer.id}`), { params: Promise.resolve({ id: offer.id }) });
    expect(go.headers.get("location")).not.toContain("acme-gear.com");
  });

  it("an Owner list row can no longer ask for a starting price", async () => {
    const { review } = await seed();
    for (const mode of ["from", "subscription"]) expect(await importMappings(`${review.slug},${URL1},,Acme,acme-gear.com,${mode}`, ctx, { apply: true })).toMatchObject({ valid: 0, rejected: 1, rows: [expect.objectContaining({ error: expect.stringContaining("unknown mode") })] });
    expect(await listMappings()).toEqual([]);
  });
});
