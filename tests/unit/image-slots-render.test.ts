import { createElement } from "react";
import { prerender } from "react-dom/static";
import { describe, expect, it, vi } from "vitest";
import type { CategoryPhoto } from "@/lib/public/category-images";

// The category's licensed Pexels photo (normally from the daily data cache): SAMPLE data.
const PHOTOS: Record<string, CategoryPhoto> = {
  phones: { url: "https://images.pexels.com/photos/11/p.jpeg?fit=crop&h=1200&w=800", landscape: "https://images.pexels.com/photos/11/p.jpeg?fit=crop&h=627&w=1200", alt: "Person holding a smartphone", photographer: "Jane", photographerUrl: "https://www.pexels.com/@jane", pexelsUrl: "https://www.pexels.com/photo/11/" },
  "luggage-travel": { url: "https://images.pexels.com/photos/12/s.jpeg?fit=crop&h=1200&w=800", landscape: "https://images.pexels.com/photos/12/s.jpeg?fit=crop&h=627&w=1200", alt: "Suitcase at an airport", photographer: "Sam", photographerUrl: "https://www.pexels.com/@sam", pexelsUrl: "https://www.pexels.com/photo/12/" },
};
vi.mock("@/lib/public/category-images", async (orig) => {
  const real = await orig<typeof import("@/lib/public/category-images")>();
  return { ...real, allCategoryPhotos: async () => PHOTOS, categoryFallbackPhoto: async (slug: string | null | undefined) => (slug ? (PHOTOS[slug] ?? null) : null) };
});

const { default: ReviewCard, FeatureStory, ReviewGrid } = await import("@/components/review-card");
const { DealCard } = await import("@/components/deal-ledger");
const { heroImage } = await import("@/lib/images/hero-image");
const { resolveCardImage } = await import("@/lib/public/queries");

async function html(el: React.ReactElement): Promise<string> {
  const { prelude } = await prerender(el);
  return (await new Response(prelude).text()).replace(/<!-- -->/g, "");
}
const imgSrcs = (markup: string) => [...markup.matchAll(/<img[^>]*\ssrc="([^"]*)"/g)].map((m) => decodeURIComponent(m[1].replace(/&amp;/g, "&")));

const placeholderAsset = { sourceType: "PLACEHOLDER", sourceUrl: "/placeholders/phones.svg", cdnUrl: null, licenseState: "OWNED_PLACEHOLDER", width: 1200, height: 675, altText: null, enrichmentStatus: "FALLBACK", subject: null, searchQuery: null, imageType: "neutral-category", attribution: null, attributionUrl: null };
const card = (over: Record<string, unknown> = {}) =>
  ({
    id: "r1",
    slug: "google-pixel-11-review",
    kind: "REVIEW",
    canonicalTitle: "Google Pixel 11 review",
    productName: "Google Pixel 11",
    brand: "Google",
    brandSlug: "google",
    categorySlug: "phones",
    subcategorySlug: null,
    summary: "",
    generationMeta: null,
    entities: null,
    author: null,
    sourcePublishedAt: null,
    publishedAt: new Date("2026-10-01T00:00:00Z"),
    images: [placeholderAsset],
    ...over,
  }) as never;

const noStock = (markup: string) => {
  expect(imgSrcs(markup).length).toBeGreaterThan(0);
  expect(markup).not.toMatch(/pexels|Representative photo/i);
  for (const s of imgSrcs(markup)) expect(s).toMatch(/\/placeholders\/.+\.svg/);
};

describe("product slots show the placeholder, never a category stock photo, even when one exists", () => {
  it("review card, feature story and the grids of product / brand hubs", async () => {
    for (const el of [createElement(ReviewCard, { review: card() }), createElement(FeatureStory, { review: card() }), createElement(ReviewGrid, { reviews: [card(), card({ id: "r2", slug: "b", images: [] })] })]) noStock(await html(el));
  });

  it("a stored exact photo has no stock alternate for a load failure", async () => {
    const commons = { ...placeholderAsset, sourceType: "WIKIMEDIA_COMMONS", sourceUrl: "https://upload.wikimedia.org/wikipedia/commons/a/ab/Pixel_11.jpg", licenseState: "VERIFIED", enrichmentStatus: "ENRICHED", subject: "PRODUCT", imageType: "commons-product" };
    expect(await resolveCardImage(card({ images: [commons] }))).toMatchObject({ url: commons.sourceUrl, representative: false, alternates: [] });
  });

  it("deal ledger cards (category pages)", async () => {
    const row = { offerId: "o1", seller: "Google Store", sellerType: "OFFICIAL", price: 799, currency: "USD", availability: "InStock", observedAt: new Date(), affiliated: false, review: card() };
    noStock(await html(createElement(DealCard, { d: row as never })));
  });

  it("a guide card still gets the on-topic category photo, noted and credited", async () => {
    const markup = await html(createElement(ReviewCard, { review: card({ kind: "BUYING_GUIDE", productName: "Smartphones", canonicalTitle: "Best smartphones" }) }));
    expect(imgSrcs(markup)[0]).toContain("images.pexels.com/photos/11/");
    expect(markup).toContain(">Representative photo<");
    expect(markup).toContain("Photo by Jane on Pexels");
  });

  it("hero: the category photo only when the caller passes one (editorial pages)", () => {
    const stored = { url: "/placeholders/phones.svg", alt: "Phones illustration", width: 1200, height: 675, attribution: null, attributionUrl: null, isFallback: true, subject: null } as const;
    expect(heroImage(stored, PHOTOS.phones)).toMatchObject({ url: PHOTOS.phones.landscape, caption: "Photo by Jane on Pexels", representative: true });
    expect(heroImage(stored, null)).toMatchObject({ url: "/placeholders/phones.svg", alternates: [], representative: false });
  });
});
