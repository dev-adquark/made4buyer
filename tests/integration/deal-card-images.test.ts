import type { ReactElement } from "react";
import { prerender } from "react-dom/static";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Outside Next: the data cache is a pass-through, revalidation a no-op, no router.
vi.mock("next/cache", () => ({ unstable_cache: <T>(fn: T) => fn, revalidatePath: () => undefined, revalidateTag: () => undefined }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  usePathname: () => "/deals",
  useRouter: () => ({ push: () => undefined, replace: () => undefined, prefetch: () => undefined }),
  useSearchParams: () => new URLSearchParams(),
}));

import { db } from "@/lib/db";
import { REPRESENTATIVE_CAPTION } from "@/lib/images/provenance";
import { loadDealCardImages } from "@/lib/images/deal-card-images";
import { runImageIntegrity } from "@/lib/images/integrity";
import { loadImageSlotCounts } from "@/lib/images/slot-counts";
import { loadOfficialDeals } from "@/lib/public/deals";
import { seedTaxonomy } from "@/lib/taxonomy/persist";
import { startStubServer } from "../../scripts/support/stub-server";
import { resetDb } from "../support/db";
import { withEnv } from "../support/env";

const { default: DealsPage } = await import("@/app/deals/page");

/**
 * Deal / price card images (SAMPLE data, local stub): a card shows a verified photo of the exact
 * product, else the "Image unavailable" placeholder (never a stored stock photo); the image-integrity
 * job records a broken photo. Admin → Images counts the same buckets.
 */

const HOUR = 3_600_000;
const SITE = "https://frame.work";
let stub: Awaited<ReturnType<typeof startStubServer>>;
let restore: () => void;

beforeAll(async () => {
  await seedTaxonomy();
  stub = await startStubServer({});
  restore = withEnv({
    UNSAFE_ALLOW_LOOPBACK_FOR_TESTS: "true",
    IMAGE_ENRICHMENT_URL: undefined,
    PRODUCT_PRICE_MAX_AGE_HOURS: undefined,
    AFFILIATE_PROVIDER: undefined,
    SITE_URL: "https://www.made4buyers.com",
  });
});
afterAll(async () => {
  restore();
  await stub.close();
});
beforeEach(() => resetDb());

async function seedDrop(name: string, slug: string, opts: { data?: Record<string, unknown>; categories?: string[] } = {}) {
  const brand = (await db.commerceBrand.findUnique({ where: { slug: "framework" } })) ?? (await db.commerceBrand.create({ data: { name: "Framework", slug: "framework", officialDomain: "frame.work", categories: opts.categories ?? ["laptops"] } }));
  const url = `${SITE}/products/${slug}`;
  const offers = [{ type: "Offer", price: 799, listPrice: 999, listPriceType: "ListPrice", priceCurrency: "USD", availability: "InStock", url }];
  const product = await db.commerceProduct.create({ data: { canonicalUrl: url, name, sku: slug, model: slug, brandId: brand.id, identityStatus: "UNMATCHED", observedAt: new Date(), data: { pageUrl: url, offers, ...(opts.data ?? {}) } } });
  await db.commerceOffer.create({ data: { productId: product.id, seller: "Framework", sellerType: "MANUFACTURER", destinationUrl: url, price: 799, listPrice: 999, currency: "USD", availability: "InStock", observedAt: new Date(Date.now() - HOUR), linkStatus: "OK", linkCheckedAt: new Date(Date.now() - HOUR) } });
  return product;
}

async function html(el: ReactElement | Promise<ReactElement>): Promise<string> {
  const { prelude } = await prerender(await el);
  return (await new Response(prelude).text()).replace(/<!-- -->/g, "");
}

const STOCK = "https://images.pexels.com/photos/1/laptop.jpeg";

describe("deal cards", () => {
  it("never shows a stored stock photo: the placeholder, counted as missing", async () => {
    const p = await seedDrop("Framework Laptop 13", "fw13", { data: { cardImage: { v: 1, kind: "illustrative", source: "pexels", src: STOCK, alt: "A laptop", productId: "x" } } });
    expect((await loadDealCardImages([p.id])).get(p.id)).toMatchObject({ kind: "category", src: "/placeholders/laptops.svg", exact: false });
    expect((await loadImageSlotCounts()).deals).toMatchObject({ required: 1, missing: 1, pexels: 0, categoryFallback: 0 });
  });

  it("shows the exact official photo", async () => {
    const brand = await db.commerceBrand.create({ data: { name: "Samsung", slug: "samsung", officialDomain: "samsung.com", categories: ["phones"] } });
    const url = "https://www.samsung.com/us/smartphones/galaxy-s26-ultra/buy/";
    const p = await db.commerceProduct.create({ data: { canonicalUrl: url, name: "Galaxy S26 Ultra", brandId: brand.id, identityStatus: "UNMATCHED", observedAt: new Date(), data: { pageUrl: url, productImages: [{ src: "https://images.samsung.com/us/s26-ultra.jpg", alt: "Galaxy S26 Ultra", source: "json-ld" }] } } });
    await db.commerceOffer.create({ data: { productId: p.id, seller: "Samsung", sellerType: "MANUFACTURER", destinationUrl: url, price: 999, listPrice: 1299, currency: "USD", availability: "InStock", observedAt: new Date(Date.now() - HOUR), linkStatus: "OK" } });
    expect((await loadDealCardImages([p.id])).get(p.id)).toMatchObject({ kind: "official", exact: true, src: "https://images.samsung.com/us/s26-ultra.jpg", caption: null });
  });
});

describe("image-integrity job: deal cards", () => {
  it("records a broken card photo and falls back to the placeholder at once", async () => {
    const src = `${SITE}/img/gone.jpg`;
    const p = await seedDrop("Framework Laptop 13", "fw13", { data: { productImages: [{ src, alt: "Framework Laptop 13", source: "json-ld" }], brokenImages: { [src]: new Date().toISOString() } } });
    expect((await loadDealCardImages([p.id])).get(p.id)).toMatchObject({ kind: "category", src: "/placeholders/laptops.svg" });
    // Recorded broken just now: not re-requested in this run.
    expect((await runImageIntegrity("test", { pauseMs: 0 })).deals).toMatchObject({ live: 1, checked: 0 });
    expect((await loadImageSlotCounts()).deals).toMatchObject({ required: 1, missing: 1, broken: 1 });
  });
});

describe("/deals render: no empty image slot and no stock photo", () => {
  it("every price-drop card has an exact photo or the placeholder, with no representative note", async () => {
    await seedDrop("Zx-9", "zx9", { categories: ["laptops", "accessories"] });
    await seedDrop("Framework Laptop 13", "fw13");
    const deals = await loadOfficialDeals();
    expect(deals.drops).toHaveLength(2);
    expect(deals.drops.every((d) => d.image && d.image.src)).toBe(true);
    const markup = await html(DealsPage());
    const cards = markup.match(/<article class="deal-card[\s\S]*?<\/article>/g) ?? [];
    expect(cards.length).toBe(2);
    for (const c of cards) {
      expect(c).not.toMatch(/no-media|pexels/);
      expect(c).toMatch(/<img[^>]+data-image-kind="category"/);
      expect(c).not.toContain(REPRESENTATIVE_CAPTION);
    }
  });
});
