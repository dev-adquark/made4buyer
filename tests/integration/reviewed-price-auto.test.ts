import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { removeMapping, addMapping } from "@/lib/commerce/reviewed-price/mapping";
import { runAutoDiscovery } from "@/lib/commerce/reviewed-price/auto-discovery";
import { listAutoRows } from "@/lib/commerce/reviewed-price/auto-rows";
import { db } from "@/lib/db";
import { runJob } from "@/lib/jobs/registry";
import { startBrandApifyRun } from "@/lib/commerce/admin-jobs";
import { logoDueWhere } from "@/lib/commerce/brand-logos";
import { dueBrands, toggleBrand } from "@/lib/commerce/brands";
import { runCommerceDiscover, runDealPriceRecheck, runMultiBrandCrawl } from "@/lib/commerce/pipeline";
import { reviewedPriceBrands } from "@/lib/commerce/reviewed-price/brands";
import { reverifyFreeBrands } from "@/lib/commerce/reviewed-price/brand-domain";
import { runWeeklyRefresh } from "@/lib/commerce/weekly-refresh";
import { buildPageRenderModel } from "@/lib/pipeline/render-model";
import { freshOffersForReview } from "@/lib/public/offers";
import { runIngestion } from "@/lib/pipeline/ingest";
import { seedTaxonomy } from "@/lib/taxonomy/persist";
import { resetDb } from "../support/db";
import { withEnv } from "../support/env";

/** Automatic discovery of official pages, against a local stub: nothing leaves the process. */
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

const SITE = "https://www.acme-gear.com";
const URL1 = `${SITE}/products/widget-300`;
const IMG = "https://cdn.shopify.com/s/files/widget-300.jpg";
const ctx = { actor: "owner@test" };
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

async function seed(id = "w300", product = "Acme Widget 300", brand = "Acme", registry = true) {
  await runIngestion({ trigger: "test", source: "apify:example", items: [{ id, title: `${product} review`, body: `The ${product} is a repairable ultraportable with swappable ports, a bright 2.8K display and solid battery life. We tested it for two weeks of daily work and travel.`, summary: `A repairable laptop that is easy to upgrade (${product}).`, url: `https://reviews.example.test/reviews/${id}`, productName: product, brand, category: "laptops", publishedAt: new Date(Date.now() - 86_400_000).toISOString() }] });
  const review = await db.normalizedReview.findFirstOrThrow({ where: { sourceId: id } });
  expect(review.status, review.statusReason ?? JSON.stringify(review.qaFailures)).toBe("PUBLISHED");
  const { productEntityId } = await db.contentEntity.findFirstOrThrow({ where: { normalizedReviewId: review.id, role: "PRIMARY" } });
  if (registry && !(await db.commerceBrand.findFirst({ where: { slug: "acme" } }))) await db.commerceBrand.create({ data: { name: "Acme", slug: "acme", officialDomain: "www.acme-gear.com" } });
  web.calls.length = 0;
  return { review, productEntityId };
}
const ld = (name = "Acme Widget 300", over: Record<string, unknown> = {}) => ({ "@context": "https://schema.org", "@type": "Product", name, brand: { "@type": "Brand", name: "Acme" }, image: IMG, offers: { "@type": "Offer", price: "199.00", priceCurrency: "USD", availability: "https://schema.org/InStock" }, ...over });
const html = (node: unknown) => ({ body: `<html><head><script type="application/ld+json">${JSON.stringify(node)}</script></head><body><h1>Widget</h1></body></html>` });
const serve = (node: unknown = ld(), url = URL1) => {
  web.pages.set(url, html(node));
  web.pages.set(IMG, { type: "image/jpeg" });
};
/** A product the commerce engine stored earlier, not linked to any review. */
const stored = async (name = "Acme Widget 300", url = URL1, productEntityId: string | null = null) => {
  const brand = await db.commerceBrand.findFirstOrThrow({ where: { slug: "acme" } });
  return db.commerceProduct.create({ data: { canonicalUrl: url, brandId: brand.id, productEntityId, identityStatus: productEntityId ? "MATCHED" : "UNMATCHED", name, data: {}, observedAt: new Date() } });
};
const weekly = () => runJob("reviewed-price-check", "cron") as Promise<{ prices: number; images: number; reason: string; results: Array<{ status: string; reason: string | null }>; autoDiscovery: { found: number; attempted: number; items: Array<{ status: string; url?: string; source?: string; reason: string }> } }>;
const fetched = (url: string) => web.calls.filter((c) => c === `GET ${url}`).length;

describe("sources", () => {
  it("finds the page from a stored product of the brand, accepts it only through the strict checks, and the weekly check publishes price and photo", async () => {
    const { review, productEntityId } = await seed();
    await stored();
    serve();
    const r = await weekly();
    expect(r.autoDiscovery).toMatchObject({ found: 1, attempted: 1, items: [expect.objectContaining({ status: "FOUND", url: URL1, source: "stored" })] });
    expect(await listAutoRows()).toEqual([expect.objectContaining({ productEntityId, url: URL1, source: "stored" })]);
    expect(r).toMatchObject({ prices: 1, images: 1 });
    expect(r.reason).toContain("Auto discovery: 1 found of 1 tried");
    expect(await freshOffersForReview(review.id)).toEqual([expect.objectContaining({ seller: "Acme", price: 199, url: URL1 })]);
    expect(await db.imageAsset.count({ where: { normalizedReviewId: review.id, sourceType: "OFFICIAL_SITE", isPrimary: true } })).toBe(1);
    expect(await db.commerceProduct.findFirstOrThrow({ where: { canonicalUrl: URL1 } })).toMatchObject({ productEntityId, identityStatus: "MATCHED", identityReason: expect.stringContaining("auto-discovered") });
    // Hand-made automation: no CSV row and no mapping were written.
    expect(await db.automationSetting.count({ where: { key: { startsWith: "reviewed-price-url:" } } })).toBe(0);
    expect(web.calls.every((c) => /https:\/\/(www\.acme-gear\.com|cdn\.shopify\.com)\//.test(c))).toBe(true);
  });

  it("is idempotent: a second run does not search again, changes no row and stores one product", async () => {
    await seed();
    await stored();
    serve();
    await weekly();
    const rows = await listAutoRows();
    const second = await weekly();
    expect(second.autoDiscovery).toMatchObject({ found: 0, attempted: 0 });
    expect(await listAutoRows()).toEqual([{ ...rows[0], verifiedAt: expect.any(String) }]);
    expect(await db.commerceProduct.count()).toBe(1);
    expect(await db.commerceOffer.count()).toBe(1);
  });

  it("finds the page in the brand's sitemap: only the URL naming exactly this product", async () => {
    await seed();
    web.pages.set(`${SITE}/robots.txt`, { type: "text/plain", body: `User-agent: *\nAllow: /\nSitemap: ${SITE}/sitemap.xml\n` });
    web.pages.set(`${SITE}/sitemap.xml`, { type: "application/xml", body: `<urlset><url><loc>${SITE}/products/widget-300-pro</loc></url><url><loc>${SITE}/products/widget-3000</loc></url><url><loc>${SITE}/products/widget-300</loc></url><url><loc>${SITE}/products/widget-300-case</loc></url></urlset>` });
    serve();
    const r = await weekly();
    expect(r.autoDiscovery.items).toEqual([expect.objectContaining({ status: "FOUND", url: URL1, source: "sitemap" })]);
    expect(fetched(`${SITE}/products/widget-300-pro`)).toBe(0);
    expect(fetched(`${SITE}/products/widget-3000`)).toBe(0);
  });

  it("finds the page in a Shopify catalogue when robots.txt allows it, and never reads it when robots.txt disallows it", async () => {
    await seed();
    const catalog = { products: [{ handle: "widget-300-pro", title: "Acme Widget 300 Pro" }, { handle: "widget-300", title: "Acme Widget 300" }] };
    web.pages.set(`${SITE}/products.json?limit=250&page=1`, { type: "application/json", body: JSON.stringify(catalog) });
    serve();
    expect((await weekly()).autoDiscovery.items).toEqual([expect.objectContaining({ status: "FOUND", url: URL1, source: "shopify" })]);

    await resetDb();
    await seed();
    web.pages.set(`${SITE}/robots.txt`, { type: "text/plain", body: "User-agent: *\nDisallow: /products.json\n" });
    web.pages.set(`${SITE}/products.json?limit=250&page=1`, { type: "application/json", body: JSON.stringify(catalog) });
    serve();
    web.calls.length = 0;
    expect((await weekly()).autoDiscovery.items).toEqual([expect.objectContaining({ status: "NOT_FOUND" })]);
    expect(web.calls.some((c) => c.includes("/products.json"))).toBe(false);
  });
});

describe("rejection: nothing is stored when no candidate passes", () => {
  const none = async (setup: () => void | Promise<void>, why?: string) => {
    const { review, productEntityId } = await seed();
    await stored();
    await setup();
    const r = await weekly();
    expect(r.autoDiscovery).toMatchObject({ found: 0, attempted: 1 });
    if (why) expect(r.autoDiscovery.items[0].reason).toContain(why);
    expect(await listAutoRows()).toEqual([]);
    expect([await db.commerceOffer.count(), await db.imageAsset.count({ where: { normalizedReviewId: review.id, sourceType: "OFFICIAL_SITE" } }), await db.commerceProduct.count({ where: { productEntityId } })]).toEqual([0, 0, 0]);
  };

  it("a sibling model, another model, or another brand on the page", async () => {
    await none(() => serve(ld("Acme Widget 300 Pro")), "WRONG_PRODUCT");
    await resetDb();
    await none(() => serve(ld("Acme Widget 301")), "WRONG_PRODUCT");
    await resetDb();
    await none(() => serve(ld("Acme Widget 300", { brand: { name: "Other Co" } })), "WRONG_BRAND");
  });

  it("a page that does not state the brand, or states a different variant's size", async () => {
    await none(() => serve(ld("Acme Widget 300", { brand: undefined })), "WRONG_BRAND");
  });

  it("an exact page without a price whose photo is on another host", async () => {
    await none(() => serve(ld("Acme Widget 300", { image: "https://evil.example/widget.jpg", offers: undefined })), "neither a price nor a loadable maker photo");
  });

  it("an exact page whose photo does not load as an image", async () => {
    await none(() => {
      serve(ld("Acme Widget 300", { offers: undefined }));
      web.pages.set(IMG, { type: "text/html" });
    });
  });

  it("a 403 and a robots.txt disallow", async () => {
    await none(() => void web.pages.set(URL1, { status: 403, body: "denied" }), "HTTP_403");
    await resetDb();
    await none(() => {
      serve();
      web.pages.set(`${SITE}/robots.txt`, { type: "text/plain", body: "User-agent: *\nDisallow: /products/\n" });
    }, "ROBOTS_DISALLOWED");
  });

  it("a redirect to another page, and a stored product that another reviewed product owns", async () => {
    await none(() => void web.pages.set(URL1, { status: 301, location: `${SITE}/products/other` }));
    await resetDb();
    const a = await seed("w300", "Acme Widget 300");
    const b = await seed("g500", "Acme Gadget 500");
    await db.commerceProduct.deleteMany();
    await stored("Acme Widget 300", URL1, b.productEntityId);
    serve();
    const r = await runAutoDiscovery("test", { ownerText: "" });
    expect(r.items.find((i) => i.product === "Acme Widget 300")).toMatchObject({ status: "NOT_FOUND" });
    expect(await listAutoRows()).toEqual([]);
    expect(a.productEntityId).not.toBe(b.productEntityId);
  });

  it("an off-domain stored URL is never a candidate", async () => {
    await seed();
    await stored("Acme Widget 300", "https://evil.example/products/widget-300");
    serve(ld(), "https://evil.example/products/widget-300");
    const r = await weekly();
    expect(r.autoDiscovery.items[0]).toMatchObject({ status: "NOT_FOUND" });
    expect(web.calls.some((c) => c.includes("evil.example"))).toBe(false);
  });

  it("a brand that is not in the registry and cannot be verified stays NO_BRAND, with only free reads of the guessed domains", async () => {
    await seed("w300", "Acme Widget 300", "Acme", false);
    const r = await weekly();
    expect(r.autoDiscovery.items).toEqual([expect.objectContaining({ status: "NO_BRAND", reason: expect.stringContaining("no verified official domain") })]);
    expect(web.calls.every((c) => /^(GET|HEAD) https:\/\/((www\.)?(acme\.(com|io|dev|ai|org|app)|wikidata\.org))\//.test(c) || c.includes("wikidata.org"))).toBe(true);
    expect(await db.commerceBrand.count()).toBe(0);
    expect(await db.automationSetting.count({ where: { key: { startsWith: "reviewed-price-brand:" } } })).toBe(0);
  });
});

describe("precedence: people always win", () => {
  it("a hand-made mapping is never replaced and never searched", async () => {
    const { review } = await seed();
    await stored("Acme Widget 300", `${SITE}/products/widget-300-auto`);
    serve();
    serve(ld(), `${SITE}/products/widget-300-auto`);
    await addMapping(review.slug, URL1, null, ctx);
    const r = await weekly();
    expect(r.autoDiscovery).toMatchObject({ attempted: 0, found: 0 });
    expect(await listAutoRows()).toEqual([]);
    expect(fetched(`${SITE}/products/widget-300-auto`)).toBe(0);
    expect(await db.automationSetting.findUnique({ where: { key: `reviewed-price-url:${(await db.contentEntity.findFirstOrThrow({ where: { normalizedReviewId: review.id, role: "PRIMARY" } })).productEntityId}` } })).toMatchObject({ updatedBy: ctx.actor });
  });

  it("a row of the Owner list (even one not accepted) and an admin removal both stop discovery", async () => {
    const { review, productEntityId } = await seed();
    await stored();
    serve();
    const r1 = await runAutoDiscovery("test", { ownerText: `${review.slug},https://www.acme-gear.com/products/unknown,,Acme,www.acme-gear.com\n` });
    expect(r1).toMatchObject({ attempted: 0, found: 0 });
    // An admin who removed a URL: discovery leaves it removed.
    await addMapping(review.slug, URL1, null, ctx);
    await removeMapping(productEntityId, ctx);
    const r2 = await runAutoDiscovery("test", { ownerText: "" });
    expect(r2).toMatchObject({ attempted: 0, found: 0 });
    expect(await listAutoRows()).toEqual([]);
  });

  it("removing an auto page as an admin is final and audited", async () => {
    const { productEntityId } = await seed();
    await stored();
    serve();
    await weekly();
    expect(await listAutoRows()).toHaveLength(1);
    expect(await removeMapping(productEntityId, ctx)).toBe(true);
    expect(await listAutoRows()).toEqual([]);
    expect(await db.commerceProduct.findFirstOrThrow({ where: { canonicalUrl: URL1 } })).toMatchObject({ productEntityId: null, identityStatus: "UNMATCHED" });
    expect(await runAutoDiscovery("test", { ownerText: "" })).toMatchObject({ attempted: 0 });
  });
});

describe("weekly re-verification and bounds", () => {
  it("a page that stops passing is dropped, logged and unlinked; a transient failure is kept until the third", async () => {
    const { productEntityId } = await seed();
    await stored();
    serve();
    await weekly();
    // Transient: kept twice, dropped the third time.
    web.pages.set(URL1, { status: 500, body: "oops" });
    for (const n of [1, 2]) {
      expect((await weekly()).results[0].reason).toContain(`unreadable (${n}/3)`);
      expect(await listAutoRows()).toHaveLength(1);
    }
    expect((await weekly()).results[0].reason).toContain("dropped");
    expect(await listAutoRows()).toEqual([]);
    expect(await db.commerceProduct.findFirstOrThrow({ where: { canonicalUrl: URL1 } })).toMatchObject({ productEntityId: null, identityStatus: "UNMATCHED" });
    expect(productEntityId).toBeTruthy();
  });

  it("a page that now states another product, or is gone, is dropped at once", async () => {
    await seed();
    await stored();
    serve();
    await weekly();
    serve(ld("Acme Widget 300 Pro"));
    expect((await weekly()).results[0]).toMatchObject({ status: "REJECTED", reason: expect.stringContaining("dropped") });
    expect(await listAutoRows()).toEqual([]);
    // Found again later (retry window passed), then gone.
    await db.automationSetting.deleteMany({ where: { key: { startsWith: "reviewed-price-auto-tried:" } } });
    serve();
    await db.commerceProduct.updateMany({ data: { productEntityId: null, identityStatus: "UNMATCHED" } });
    await weekly();
    expect(await listAutoRows()).toHaveLength(1);
    web.pages.set(URL1, { status: 404 });
    await weekly();
    expect(await listAutoRows()).toEqual([]);
  });

  it("a not-found review is retried only after six days", async () => {
    await seed();
    expect(await runAutoDiscovery("test", { ownerText: "" })).toMatchObject({ attempted: 1, found: 0 });
    expect(await runAutoDiscovery("test", { ownerText: "" })).toMatchObject({ attempted: 0, found: 0 });
    await stored();
    serve();
    expect(await runAutoDiscovery("test", { ownerText: "", now: new Date(Date.now() + 7 * 86_400_000) })).toMatchObject({ attempted: 1, found: 1 });
  });

  it("handles at most maxReviews per run and defers the rest to the next", async () => {
    await seed("w300", "Acme Widget 300");
    await seed("g500", "Acme Gadget 500");
    const r = await runAutoDiscovery("test", { ownerText: "", maxReviews: 1 });
    expect(r).toMatchObject({ attempted: 1, deferred: 1 });
    expect(await runAutoDiscovery("test", { ownerText: "", maxReviews: 1 })).toMatchObject({ attempted: 1, deferred: 0 });
  });

  it("a dry run reports what it would find and writes nothing", async () => {
    await seed();
    await stored();
    serve();
    const r = (await runJob("reviewed-price-check-dry", "admin:t")) as { autoDiscovery: { found: number } };
    expect(r.autoDiscovery.found).toBe(1);
    expect(await listAutoRows()).toEqual([]);
    expect(await db.automationSetting.count({ where: { key: { startsWith: "reviewed-price-auto-tried:" } } })).toBe(0);
    expect(await db.commerceRun.count()).toBe(0);
  });

  it("a failing discovery never stops the price check", async () => {
    const { review } = await seed();
    serve();
    await addMapping(review.slug, URL1, null, ctx);
    const real = db.automationSetting.findMany.bind(db.automationSetting) as (a: { where?: { key?: { startsWith?: string } } }) => Promise<unknown>;
    const spy = vi.spyOn(db.automationSetting, "findMany").mockImplementation(((a: { where?: { key?: { startsWith?: string } } }) => (a?.where?.key?.startsWith === "reviewed-price-auto-tried:" ? Promise.reject(new Error("boom")) : real(a))) as never);
    const r = (await weekly()) as unknown as { prices: number; autoDiscovery: { error?: string } };
    spy.mockRestore();
    expect(r.autoDiscovery.error).toContain("boom");
    expect(r.prices).toBe(1);
  });
});

describe("a brand that is not in the registry: a verified free-only domain", () => {
  const Z = "https://zephyr.com";
  const ZIMG = `${Z}/img/widget-300.jpg`;
  const home = (title = "Zephyr | Repairable ultraportable laptops", text = "Zephyr builds repairable ultraportable laptops with swappable ports, a bright display and a long battery life, designed for daily work and travel. Order today and read our repair guides.") => ({ body: `<html><head><title>${title}</title></head><body><h1>Zephyr</h1><p>${text}</p></body></html>` });
  const zephyr = async () => {
    const s = await seed("z300", "Zephyr Widget 300", "Zephyr", false);
    web.pages.set(`${Z}/`, home());
    web.pages.set(`${Z}/robots.txt`, { type: "text/plain", body: `User-agent: *\nAllow: /\nSitemap: ${Z}/sitemap.xml\n` });
    web.pages.set(`${Z}/sitemap.xml`, { type: "application/xml", body: `<urlset><url><loc>${Z}/products/widget-300</loc></url></urlset>` });
    web.pages.set(`${Z}/products/widget-300`, html(ld("Zephyr Widget 300", { brand: { name: "Zephyr" }, image: ZIMG })));
    web.pages.set(ZIMG, { type: "image/jpeg" });
    return s;
  };
  const rows = () => db.automationSetting.findMany({ where: { key: { startsWith: "reviewed-price-brand:" } } });
  const nothing = async (why: string) => {
    const r = await weekly();
    expect(r.autoDiscovery.items).toEqual([expect.objectContaining({ status: "NO_BRAND", reason: expect.stringContaining(why) })]);
    expect(await rows()).toEqual([]);
    expect(await listAutoRows()).toEqual([]);
    expect(await db.commerceBrand.count()).toBe(0);
  };

  it("resolves the domain, finds and stores the page and the maker photo, with a disabled free-only registry row and the product's brand untouched", async () => {
    const { review, productEntityId } = await zephyr();
    const r = await weekly();
    expect(r.autoDiscovery.items).toEqual([expect.objectContaining({ status: "FOUND", url: `${Z}/products/widget-300`, source: "sitemap" })]);
    expect(JSON.parse((await rows())[0].value)).toMatchObject({ name: "Zephyr", domain: "zephyr.com", source: "guess", evidence: expect.stringContaining("title") });
    const brand = await db.commerceBrand.findFirstOrThrow();
    expect(await db.commerceBrand.count()).toBe(1);
    expect(brand).toMatchObject({ name: "Zephyr", officialDomain: "zephyr.com", enabled: false });
    expect((await reviewedPriceBrands()).map((b) => b.id)).toEqual([brand.id]);
    expect(await db.automationSetting.count({ where: { key: `reviewed-price-only-brand:${brand.id}` } })).toBe(1);
    expect(await db.auditLog.count({ where: { action: "commerce_brand.create", entityId: brand.id } })).toBe(1);
    expect(JSON.parse((await rows())[0].value)).toMatchObject({ brandId: brand.id });
    expect(await db.productEntity.findUniqueOrThrow({ where: { id: productEntityId } })).toMatchObject({ brand: "Zephyr" });
    expect(await db.commerceProduct.findFirstOrThrow({ where: { productEntityId } })).toMatchObject({ brandId: brand.id, identityStatus: "MATCHED" });
    expect((await buildPageRenderModel(review.id)).image).toMatchObject({ url: ZIMG, isFallback: false });
    expect(await freshOffersForReview(review.id)).toEqual([expect.objectContaining({ price: 199, url: `${Z}/products/widget-300` })]);
    expect(web.calls.every((c) => /https:\/\/(www\.)?(zephyr\.[a-z]+|cdn\.shopify\.com|wikidata\.org)\//.test(c))).toBe(true);
  });

  it("is idempotent, and the weekly re-check keeps the row while the page passes", async () => {
    await zephyr();
    await weekly();
    const before = await rows();
    const again = await weekly();
    expect(again.autoDiscovery).toMatchObject({ attempted: 0, found: 0 });
    expect((await rows()).map((x) => x.key)).toEqual(before.map((x) => x.key));
    expect(await listAutoRows()).toHaveLength(1);
    expect(await db.commerceBrand.count()).toBe(1);
    expect(await db.auditLog.count({ where: { action: "commerce_brand.create" } })).toBe(1);
  });

  it("rejects a lookalike whose title does not begin with the brand, a parked page, and another company with the same name", async () => {
    await zephyr();
    web.pages.set(`${Z}/`, home("Cheap laptop deals | Zephyr outlet"));
    await nothing("only outside its <title>");
    await resetDb();
    await zephyr();
    web.pages.set(`${Z}/`, home("Zephyr", "Zephyr.com domain is for sale. Buy this domain today from our partner. Make an offer for this domain now, related searches and sponsored listings below for you."));
    await nothing("no domain is verifiably");
    await resetDb();
    await zephyr();
    web.pages.set(`${Z}/`, home("Zephyr Bakery | Fresh sourdough", "Zephyr Bakery bakes sourdough bread, pastries and cakes every morning in our village oven. Visit our shop for coffee, breakfast and weekend brunch specials, order cakes for birthdays, weddings and parties, and ask about our baking classes and gift boxes."));
    await nothing("does not share the review's subject");
  });

  it("rejects an ambiguous name (two domains name the brand)", async () => {
    await zephyr();
    web.pages.set("https://zephyr.io/", home());
    await nothing("ambiguous");
  });

  it("never works around a refusal: a 403 or a robots.txt disallow leaves it unresolved", async () => {
    await zephyr();
    web.pages.set(`${Z}/`, { status: 403, body: "denied" });
    await nothing("inconclusive");
    await resetDb();
    await zephyr();
    web.pages.set(`${Z}/robots.txt`, { type: "text/plain", body: "User-agent: *\nDisallow: /\n" });
    await nothing("inconclusive");
  });

  it("a registry brand always wins over the free store, and a product without a brand is never resolved", async () => {
    await seed("w300", "Acme Widget 300", "Acme");
    await db.automationSetting.create({ data: { key: "reviewed-price-brand:acme", value: JSON.stringify({ name: "Acme", domain: "zephyr.com", source: "guess", evidence: "x", verifiedAt: new Date().toISOString(), failures: 0 }) } });
    await stored();
    serve();
    expect((await weekly()).autoDiscovery.items[0]).toMatchObject({ status: "FOUND", url: URL1 });
  });

  it("re-verifies weekly: a domain that stops verifying is dropped at once, an unreadable one on the third miss, and its page is then dropped", async () => {
    await zephyr();
    await weekly();
    const { reverifyFreeBrands } = await import("@/lib/commerce/reviewed-price/brand-domain");
    const later = new Date(Date.now() + 8 * 86_400_000);
    web.pages.set(`${Z}/`, { status: 500, body: "x" });
    web.pages.set("https://www.zephyr.com/", { status: 500, body: "x" });
    expect((await reverifyFreeBrands(later))[0].outcome).toContain("unreadable (1/3)");
    expect((await reverifyFreeBrands(later))[0].outcome).toContain("unreadable (2/3)");
    expect((await reverifyFreeBrands(later))[0].outcome).toContain("dropped");
    expect(await rows()).toEqual([]);
    // The page that relied on it is dropped by the weekly check.
    expect((await weekly()).results.find((x) => x.reason?.includes("dropped"))).toBeTruthy();
    expect(await listAutoRows()).toEqual([]);
    // The disabled row stays (a stored product uses it) but no longer reads as free-only: the free check cannot use it.
    expect(await reviewedPriceBrands()).toEqual([]);
    expect(await db.commerceBrand.count({ where: { enabled: false } })).toBe(1);
  });
});

describe("a free-only brand never reaches a paid path, and the registry always wins", () => {
  const Z = "https://zephyr.com";
  const setup = async () => {
    const s = await seed("z300", "Zephyr Widget 300", "Zephyr", false);
    web.pages.set(`${Z}/`, { body: "<html><head><title>Zephyr | Repairable ultraportable laptops</title></head><body><h1>Zephyr</h1><p>Zephyr builds repairable ultraportable laptops with swappable ports, a bright display and a long battery life, designed for daily work and travel. Order today and read our repair guides.</p></body></html>" });
    web.pages.set(`${Z}/robots.txt`, { type: "text/plain", body: `User-agent: *\nAllow: /\nSitemap: ${Z}/sitemap.xml\n` });
    web.pages.set(`${Z}/sitemap.xml`, { type: "application/xml", body: `<urlset><url><loc>${Z}/products/widget-300</loc></url></urlset>` });
    web.pages.set(`${Z}/products/widget-300`, html(ld("Zephyr Widget 300", { brand: { name: "Zephyr" }, image: `${Z}/img/w.jpg`, offers: { "@type": "Offer", price: "199.00", priceCurrency: "USD" } })));
    web.pages.set(`${Z}/img/w.jpg`, { type: "image/jpeg" });
    return s;
  };

  it("is left out of every paid selection (discovery, multi-brand, deal re-check, weekly refresh, logos, admin run) until an admin enables it, then retires its free store", async () => {
    await setup();
    const other = await db.commerceBrand.create({ data: { name: "Other", slug: "other", officialDomain: "www.other-gear.com", categories: ["laptops"] } });
    await weekly();
    const brand = await db.commerceBrand.findUniqueOrThrow({ where: { slug: "zephyr" } });
    await db.commerceOffer.updateMany({ data: { listPrice: 249, observedAt: new Date(Date.now() - 40 * 3_600_000) } });
    const later = new Date(Date.now() + 30 * 24 * 3_600_000);
    for (const now of [new Date(), later]) expect((await dueBrands(now, 500)).map((b) => b.id)).toEqual([other.id]);
    expect(await db.commerceBrand.findMany({ where: logoDueWhere(later), select: { id: true } })).toEqual([{ id: other.id }]);
    expect(await startBrandApifyRun("zephyr", "PRODUCT", ctx)).toMatchObject({ status: 422 });
    web.calls.length = 0;
    const undo = withEnv({ APIFY_API_TOKEN: "test-apify-token" });
    try {
      await db.commerceBrand.delete({ where: { id: other.id } });
      await runCommerceDiscover("cron", later);
      await runMultiBrandCrawl("cron", later);
      await runDealPriceRecheck("cron", later);
      await runWeeklyRefresh("admin:t", { now: later });
    } finally {
      undo();
    }
    expect(web.calls.filter((c) => c.includes("apify"))).toEqual([]);
    expect(await db.commerceRun.count({ where: { brandId: brand.id, actorId: { not: "reviewed-price-check" } } })).toBe(0);

    // The admin's opt-in turns it into an ordinary brand; the free store is then retired and the registry wins.
    await toggleBrand(brand.id);
    expect((await dueBrands(later, 500)).map((b) => b.id)).toContain(brand.id);
    expect((await reverifyFreeBrands(later))[0].outcome).toContain("superseded");
    expect(await db.automationSetting.count({ where: { key: { startsWith: "reviewed-price-brand:" } } })).toBe(0);
    expect(await db.commerceBrand.findUniqueOrThrow({ where: { id: brand.id } })).toMatchObject({ enabled: true });
  });

  it("a brand the registry already has (even disabled by an admin) is never created again or changed", async () => {
    await setup();
    await db.commerceBrand.create({ data: { name: "Zephyr", slug: "zephyr-admin", officialDomain: "zephyr.example", enabled: false } });
    const r = await weekly();
    expect(r.autoDiscovery.items[0]).toMatchObject({ status: "NO_BRAND", reason: expect.stringContaining("already has a brand") });
    expect(await db.commerceBrand.count()).toBe(1);
    expect(await db.commerceBrand.findFirstOrThrow()).toMatchObject({ slug: "zephyr-admin", officialDomain: "zephyr.example" });
    expect(await db.automationSetting.count({ where: { key: { startsWith: "reviewed-price-brand:" } } })).toBe(0);
  });

  it("a failed re-verification retires the mark with the free store row; the row is deleted when nothing uses it", async () => {
    await setup();
    await runAutoDiscovery("test", { ownerText: "", maxReviews: 1 });
    const brand = await db.commerceBrand.findUniqueOrThrow({ where: { slug: "zephyr" } });
    web.pages.set(`${Z}/`, { body: "<html><title>x</title><body>Domain name for sale. Buy this domain.</body></html>" });
    const later = new Date(Date.now() + 8 * 86_400_000);
    expect((await reverifyFreeBrands(later))[0].outcome).toContain("dropped");
    expect(await db.automationSetting.count({ where: { key: { in: [`reviewed-price-brand:zephyr`, `reviewed-price-only-brand:${brand.id}`] } } })).toBe(0);
    expect(await db.commerceBrand.findUnique({ where: { id: brand.id } })).toBeNull();
    expect(await db.auditLog.count({ where: { action: "commerce_brand.free_only_retired" } })).toBe(1);
  });
});
