import { readFileSync } from "node:fs";
import { createElement } from "react";
import { prerender } from "react-dom/static";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import HomeDealCard from "@/components/home-deal-card";
import { CurrentPriceCard, PriceDropCard } from "@/components/official-deals";
import ReviewCard from "@/components/review-card";
import { categoryCardImage, dealCardImage, type DealCardImage, type DealCardImageInput } from "@/lib/images/deal-card-image";
import { REPRESENTATIVE_CAPTION } from "@/lib/images/provenance";
import { dealBucket, reviewBucket } from "@/lib/images/slot-counts";
import { enrichImage } from "@/lib/pipeline/images";
import type { CurrentPrice, PriceDrop } from "@/lib/public/deals";
import { startStubServer } from "../../scripts/support/stub-server";
import { withEnv } from "../support/env";

const SAMSUNG = "https://www.samsung.com/us/smartphones/galaxy-s26-ultra/buy/";
const SAMSUNG_IMG = "https://images.samsung.com/us/galaxy-s26-ultra.jpg";
const BESTBUY = "https://www.bestbuy.com/site/galaxy-s26-ultra/6600001.p";
const BESTBUY_IMG = "https://www.bestbuy.com/images/s26-ultra-front.jpg";
const PEXELS = "https://images.pexels.com/photos/123/pexels-photo-123.jpeg?auto=compress&cs=tinysrgb&fit=crop&h=627&w=1200";

/** Every layer present: each test removes the better ones to reach the next. */
function input(layers: { own?: boolean; official?: boolean; retailer?: boolean; internal?: boolean; pexels?: boolean; onRetailer?: boolean }): DealCardImageInput {
  const onRetailer = layers.onRetailer ?? !layers.own;
  const productImages = [
    ...(layers.own ? [{ src: SAMSUNG_IMG, alt: "Galaxy S26 Ultra", source: "json-ld" }] : []),
    ...(layers.retailer ? [{ src: BESTBUY_IMG, alt: "Galaxy S26 Ultra", source: "json-ld" }] : []),
  ];
  return {
    product: { id: "p1", name: "Galaxy S26 Ultra", canonicalUrl: onRetailer ? BESTBUY : SAMSUNG, identityStatus: "MATCHED", brand: { officialDomain: "samsung.com" }, data: { productImages, ...(layers.pexels ? { cardImage: { v: 1, kind: "illustrative", source: "pexels", src: PEXELS, productId: "p1" } } : {}) } },
    official: layers.official ? { canonicalUrl: SAMSUNG, brand: { officialDomain: "samsung.com" }, data: { productImages: [{ src: SAMSUNG_IMG, alt: "Galaxy S26 Ultra", source: "json-ld" }] } } : null,
    internal: layers.internal ? { url: "https://upload.wikimedia.org/wikipedia/commons/a/ab/Galaxy_S26_Ultra.jpg", imageType: "commons-product", matchConfidence: 0.95, licenseState: "VERIFIED", enrichmentStatus: "ENRICHED", sourceType: "WIKIMEDIA_COMMONS" } : null,
    categories: ["phones"],
  };
}

describe("priority chain: exact official > retailer > internal verified > placeholder", () => {
  it("takes the best exact photo available, else the placeholder: a stored stock photo is never used", () => {
    expect(dealCardImage(input({ own: true, onRetailer: false, internal: true, pexels: true }))).toMatchObject({ kind: "official", exact: true, src: SAMSUNG_IMG, caption: null });
    // A retailer page of an identity-matched product: the official page's photo of the same product first.
    expect(dealCardImage(input({ official: true, retailer: true, internal: true, pexels: true }))).toMatchObject({ kind: "official", exact: true, src: SAMSUNG_IMG, sourceUrl: SAMSUNG });
    expect(dealCardImage(input({ retailer: true, internal: true, pexels: true }))).toMatchObject({ kind: "retailer", exact: true, src: BESTBUY_IMG });
    expect(dealCardImage(input({ internal: true, pexels: true }))).toMatchObject({ kind: "internal", exact: true });
    expect(dealCardImage(input({ pexels: true }))).toMatchObject({ kind: "category", exact: false, src: "/placeholders/phones.svg", caption: null });
  });

  it("an internal image counts only when it is a verified, confident photo of the exact product", () => {
    const base = input({ internal: true });
    for (const bad of [{ imageType: "illustrative-product-type" }, { url: PEXELS }, { matchConfidence: 0.5 }, { licenseState: "UNVERIFIED" }, { enrichmentStatus: "FAILED" }]) {
      expect(dealCardImage({ ...base, internal: { ...base.internal!, ...bad } }).kind).toBe("category");
    }
  });
});

describe("wrong-image prevention: never another product's photo", () => {
  it("a retailer page's photo needs an identity match and the retailer's own domain; the official counterpart needs a match too", () => {
    const i = input({ official: true, retailer: true });
    expect(dealCardImage({ ...i, product: { ...i.product, identityStatus: "MATCH_REJECTED" } }).kind).toBe("category");
    const offDomain = input({});
    offDomain.product.data = { productImages: [{ src: "https://cdn.othershop.com/s26.jpg", source: "json-ld" }] };
    expect(dealCardImage(offDomain).kind).toBe("category");
  });

  it("an official photo recorded broken by the integrity job is skipped", () => {
    const i = input({ own: true, onRetailer: false });
    i.product.data = { ...(i.product.data as object), brokenImages: { [SAMSUNG_IMG]: "2026-10-07T00:00:00Z" } };
    expect(dealCardImage(i).kind).toBe("category");
  });
});

describe("single-product review heroes: no stock photo", () => {
  let stub: Awaited<ReturnType<typeof startStubServer>>;
  let restore: () => void;
  beforeAll(async () => {
    stub = await startStubServer({});
    restore = withEnv({ PEXELS_API_KEY: "test-pexels-key", PEXELS_API_BASE_URL: `${stub.base}/pexels/v1`, UNSAFE_ALLOW_LOOPBACK_FOR_TESTS: "true", IMAGE_ENRICHMENT_URL: undefined, IMAGE_REQUIRE_LICENSE: "true" });
  });
  afterAll(async () => {
    restore();
    await stub.close();
  });

  it("without a verified photo a review gets the placeholder and Pexels is not asked", async () => {
    const pouch = await enrichImage({ productName: "Laneway Daily Pouch", brand: "Bellroy", title: "Bellroy Laneway Daily Pouch Review", categorySlug: "luggage-travel", kind: "REVIEW", imageUrl: PEXELS, imageLicense: "Pexels License", imageLicenseVerified: true });
    expect(pouch).toMatchObject({ sourceType: "PLACEHOLDER", sourceUrl: "/placeholders/luggage-travel.svg", isFallback: true });
    expect(stub.requests.filter((r) => r.path.startsWith("/pexels/"))).toEqual([]);
  });
});

// ── Render tests ──────────────────────────────────────────────────────────

const drop = (image: DealCardImage): PriceDrop => ({
  id: "o1",
  productName: "Galaxy S26 Ultra",
  brandName: "Samsung",
  brandSlug: "samsung",
  categories: ["phones"],
  seller: "Samsung",
  official: true,
  label: "Official Samsung store price",
  price: 999,
  listPrice: 1299,
  listPriceLabel: "Regular price",
  currency: "USD",
  priceText: "$999.00",
  listPriceText: "$1,299.00",
  saving: 300,
  savingText: "$300.00",
  savingPercent: 23,
  observedAt: new Date().toISOString(),
  linkCheckedAt: null,
  verified: "Official site (samsung.com)",
  verifiedKind: "official",
  sellerDomain: "samsung.com",
  availability: "In stock",
  validUntil: null,
  url: SAMSUNG,
  affiliated: false,
  source: "samsung.com (official site)",
  review: null,
  image,
});

/** Async render (the brand logo is an async server component). */
async function html(el: React.ReactElement): Promise<string> {
  const { prelude } = await prerender(el);
  return (await new Response(prelude).text()).replace(/<!-- -->/g, "");
}

const exact = dealCardImage(input({ own: true, onRetailer: false }));
const category = categoryCardImage("phones");

describe("render: no stock photo or note on product cards, no empty slot", () => {
  for (const [name, img] of [["exact", exact], ["placeholder", category]] as const) {
    it(`price-drop, current-price and home cards always render an image (${name})`, async () => {
      const d = drop(img);
      const p: CurrentPrice = { id: d.id, productName: d.productName, brandName: d.brandName, brandSlug: d.brandSlug, categories: d.categories, seller: d.seller, official: d.official, label: d.label, price: d.price, currency: d.currency, priceText: d.priceText, observedAt: d.observedAt, linkCheckedAt: d.linkCheckedAt, verified: d.verified, verifiedKind: d.verifiedKind, sellerDomain: d.sellerDomain, availability: d.availability, url: d.url, affiliated: d.affiliated, source: d.source, review: d.review, image: d.image };
      for (const markup of await Promise.all([html(createElement(PriceDropCard, { d })), html(createElement(CurrentPriceCard, { p })), html(createElement(HomeDealCard, { d }))])) {
        expect(markup).toMatch(new RegExp(`<img[^>]+data-image-kind="${img.kind}"`));
        expect(markup).not.toMatch(/no-media|hd-mono|pexels/);
        expect(markup).not.toContain(REPRESENTATIVE_CAPTION);
      }
    });
  }

  it("a guide card's stock photo carries the small note (with its credit); a review card never shows it", async () => {
    const card = {
      id: "r1",
      slug: "galaxy-s26-ultra-review",
      kind: "BUYING_GUIDE",
      canonicalTitle: "Best Galaxy smartphones",
      productName: "Galaxy S26 Ultra",
      categorySlug: "phones",
      subcategorySlug: null,
      summary: "",
      generationMeta: null,
      entities: null,
      author: null,
      sourcePublishedAt: null,
      publishedAt: new Date(),
      images: [{ sourceType: "ENRICHMENT_SERVICE", sourceUrl: PEXELS, cdnUrl: null, licenseState: "VERIFIED", width: 1200, height: 627, altText: "Person holding a smartphone in hand", enrichmentStatus: "ENRICHED", subject: "ILLUSTRATIVE", searchQuery: "smartphone in hand", imageType: "illustrative-product-type", attribution: "Photo by Jane on Pexels", attributionUrl: "https://www.pexels.com/photo/123/" }],
    };
    const markup = await html(createElement(ReviewCard, { review: card as never }));
    expect(markup).toMatch(/<img[^>]+src="[^"]*pexels/);
    expect(markup).toContain(">Representative photo<");
    expect(markup).toContain('title="Representative photo · Photo by Jane on Pexels"');
    expect(markup).not.toMatch(/Illustrative/);
    const review = await html(createElement(ReviewCard, { review: { ...card, kind: "REVIEW" } as never }));
    expect(review).toContain('src="/placeholders/phones.svg"');
    expect(review).not.toMatch(/pexels|Representative photo/);
    // An exact product photo carries no note.
    const exactCard = { ...card, kind: "REVIEW", images: [{ ...card.images[0], sourceType: "WIKIMEDIA_COMMONS", sourceUrl: "https://upload.wikimedia.org/wikipedia/commons/a/ab/S26.jpg", subject: "PRODUCT", imageType: "commons-product" }] };
    expect(await html(createElement(ReviewCard, { review: exactCard as never }))).not.toContain("Representative photo");
  });

  it("the review hero's caption and the card chip use the one shared wording", () => {
    expect(REPRESENTATIVE_CAPTION).toBe("Representative photo");
    expect(readFileSync("components/review-chrome.tsx", "utf8")).toContain(`REPRESENTATIVE_CAPTION = "${REPRESENTATIVE_CAPTION}"`);
    for (const f of ["components/review-chrome.tsx", "components/review-card.tsx", "lib/images/provenance.ts"]) expect(readFileSync(f, "utf8")).not.toMatch(/Illustrative image — not the/);
  });
});

describe("Admin → Images slot buckets (same as the audit)", () => {
  it("maps deal images and review card images to the audit's classes", () => {
    expect(dealBucket(exact)).toBe("exactOfficial");
    expect(dealBucket(dealCardImage(input({ retailer: true })))).toBe("retailer");
    expect(dealBucket(dealCardImage(input({ internal: true })))).toBe("internal");
    // The placeholder is a missing image.
    expect(dealBucket(category)).toBe("missing");
    expect(dealBucket(null)).toBe("missing");
    expect(reviewBucket({ url: "/placeholders/phones.svg", isFallback: true }, null)).toBe("missing");
    expect(reviewBucket({ url: "/placeholders/phones.svg", isFallback: true }, null, true)).toBe("categoryFallback");
    expect(reviewBucket({ url: "https://www.samsung.com/x.jpg", isFallback: false }, { sourceType: "OFFICIAL_SITE", imageType: "official-product" })).toBe("exactOfficial");
    expect(reviewBucket({ url: PEXELS, isFallback: false }, { sourceType: "ENRICHMENT_SERVICE", imageType: "illustrative-product-type" })).toBe("pexels");
    expect(reviewBucket({ url: "https://upload.wikimedia.org/x.jpg", isFallback: false }, { sourceType: "WIKIMEDIA_COMMONS", imageType: "commons-product" })).toBe("internal");
  });
});
