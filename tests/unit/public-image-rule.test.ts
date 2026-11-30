import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { heroImage } from "@/lib/images/hero-image";
import { isVerifiedProductImage, publicImageCredit } from "@/lib/images/public-image-rule";
import { stockPhotoStillRelevant } from "@/lib/pipeline/images";
import type { CategoryPhoto } from "@/lib/public/category-images";

// SAMPLE data only: no network, no database.
const PHOTO: CategoryPhoto = { url: "https://images.pexels.com/photos/1/a.jpeg", landscape: "https://images.pexels.com/photos/1/b.jpeg", alt: "Suitcase", photographer: "Sam", photographerUrl: "https://www.pexels.com/@sam", pexelsUrl: "https://www.pexels.com/photo/1/" };
vi.mock("@/lib/public/category-images", async (orig) => ({ ...(await orig<typeof import("@/lib/public/category-images")>()), categoryFallbackPhoto: async () => PHOTO }));
const { cardImage, resolveCardImage } = await import("@/lib/public/queries");

const stock = { sourceType: "ENRICHMENT_SERVICE", sourceUrl: "https://images.pexels.com/photos/2/c.jpeg", cdnUrl: null, licenseState: "VERIFIED", width: 1200, height: 800, altText: "Pink sling bag on a wall", enrichmentStatus: "ENRICHED", subject: "ILLUSTRATIVE", searchQuery: "sling bag", imageType: "illustrative-product-type", attribution: "Photo by A on Pexels", attributionUrl: "https://www.pexels.com/photo/2/" };
const official = { ...stock, sourceType: "OFFICIAL_SITE", sourceUrl: "https://www.maker.example/p.jpg", licenseState: "PROVIDER_ASSERTED", subject: "PRODUCT", imageType: "official-product", altText: "Maker Sling 6L" };
const card = (kind: string, image: unknown, productName = "Maker Sling 6L") => ({ kind, productName, canonicalTitle: `${productName} review`, categorySlug: "luggage-travel", subcategorySlug: null, images: [image] }) as never;

describe("which stored image a page may show", () => {
  it("accepts only verified product photos as product photos", () => {
    expect(isVerifiedProductImage(official)).toBe(true);
    expect(isVerifiedProductImage({ ...official, sourceType: "RETAILER_SITE" })).toBe(true);
    expect(isVerifiedProductImage({ ...official, sourceType: "WIKIMEDIA_COMMONS" })).toBe(true);
    expect(isVerifiedProductImage({ sourceType: "CONTENT_API", subject: "PRODUCT", licenseState: "VERIFIED" })).toBe(true);
    expect(isVerifiedProductImage({ sourceType: "CONTENT_API", subject: "PRODUCT", licenseState: "UNVERIFIED" })).toBe(false);
    expect(isVerifiedProductImage({ sourceType: "CONTENT_API", subject: "ILLUSTRATIVE", licenseState: "VERIFIED" })).toBe(false);
    expect(isVerifiedProductImage(stock)).toBe(false);
    expect(isVerifiedProductImage({ ...stock, subject: "PRODUCT" })).toBe(false);
  });

  it("comparisons and guides show a representative photo that matches the item's type, labelled and credited", () => {
    for (const kind of ["COMPARISON", "AI_GUIDE", "BUYING_GUIDE"]) {
      expect(cardImage(card(kind, stock))).toMatchObject({ url: stock.sourceUrl, isFallback: false, representative: true, credit: "Photo by A on Pexels" });
    }
  });

  it("a single-product review never shows a stock or illustrative photo", () => {
    for (const image of [stock, { ...stock, subject: "PRODUCT" }, { ...official, subject: "ILLUSTRATIVE" }, { ...official, sourceType: "CONTENT_API", sourceUrl: stock.sourceUrl }]) {
      expect(cardImage(card("REVIEW", image))).toMatchObject({ url: "/placeholders/luggage-travel.svg", isFallback: true, representative: false, credit: null });
    }
    // An article linked to one primary product follows the same rule.
    expect(cardImage({ ...(card("AI_GUIDE", stock) as object), contentEntities: [{ role: "PRIMARY" }] } as never)).toMatchObject({ isFallback: true });
  });

  it("known-wrong photos stay hidden: the placeholder with meaningful alt text", () => {
    const wrong: Array<[string, string, string]> = [
      ["Maker Foldsack No. 1", "Pink sling bag on a wall", "illustrative-product-type"],
      ["Acme Pro Thermal Camera Attachment", "Two mirrorless cameras on a table", "illustrative-category"],
      ["Coway Airmega 250 Air Purifier", "Washing machine in a laundry room, home appliance", "illustrative-category"],
      ["Bellroy Daily Pouch", "Small coin purse on a table", "illustrative-product-type"],
    ];
    for (const [name, altText, imageType] of wrong) {
      const img = cardImage(card("COMPARISON", { ...stock, altText, imageType }, name));
      expect(img, name).toMatchObject({ url: "/placeholders/luggage-travel.svg", isFallback: true, representative: false });
      expect(img.alt).toContain(`No verified photo of ${name}`);
    }
  });

  it("a category photo stands in only on editorial content, when it matches the topic", async () => {
    // The mocked category photo shows a suitcase.
    expect(await resolveCardImage(card("COMPARISON", stock))).toMatchObject({ url: stock.sourceUrl, alternates: [] });
    expect(await resolveCardImage(card("COMPARISON", null, "Maker Carry On Suitcase"))).toMatchObject({ url: PHOTO.landscape, representative: true });
    expect(await resolveCardImage(card("COMPARISON", null, "Maker Sling 6L"))).toMatchObject({ isFallback: true });
    expect(await resolveCardImage(card("REVIEW", null, "Maker Carry On Suitcase"))).toMatchObject({ url: "/placeholders/luggage-travel.svg", isFallback: true, alternates: [] });
    expect(await resolveCardImage(card("REVIEW", stock))).toMatchObject({ isFallback: true, representative: false, alternates: [] });
  });
  it("a verified product photo is shown with no stock alternate", async () => {
    expect(await resolveCardImage(card("REVIEW", official))).toMatchObject({ url: official.sourceUrl, isFallback: false, representative: false, alternates: [] });
  });

  it("a guide's stock photo stays, labelled representative", () => {
    expect(cardImage(card("AI_GUIDE", { ...stock, altText: "A black backpack", searchQuery: "backpack", imageType: "illustrative-category" }, "Backpacks"))).toMatchObject({ isFallback: false, representative: true });
  });

  it("the hero takes a (matching) category photo only when no stored image can be shown", () => {
    const base = { url: "/placeholders/luggage-travel.svg", alt: "No verified photo", width: 1200, height: 675, attribution: null, attributionUrl: null, isFallback: true, subject: null };
    expect(heroImage(base, PHOTO).url).toBe(PHOTO.landscape);
    expect(heroImage(base, null).url).toBe(base.url);
  });

  it("maker and retailer credits name no site and carry no link; licence credits are unchanged", () => {
    for (const sourceType of ["OFFICIAL_SITE", "RETAILER_SITE"]) {
      const c = publicImageCredit({ sourceType, attribution: "Image: shop.example", attributionUrl: "https://shop.example/p" });
      expect(c.attributionUrl).toBeNull();
      expect(c.attribution).not.toContain("shop.example");
    }
    expect(publicImageCredit(stock)).toEqual({ attribution: stock.attribution, attributionUrl: stock.attributionUrl });
  });

  it("a stock photo is never relevant to a single product; editorial content is judged by its topic", () => {
    const input = { productName: "Maker Sling 6L", categorySlug: "luggage-travel", singleProduct: true };
    expect(stockPhotoStillRelevant(stock.altText, input)).toBe(false);
    expect(stockPhotoStillRelevant(stock.altText, { ...input, singleProduct: false })).toBe(true);
    expect(stockPhotoStillRelevant("Power drill on a workbench", { ...input, singleProduct: false })).toBe(false);
  });
});

describe("route availability", () => {
  const read = (p: string) => readFileSync(p, "utf8");
  it("serves /methodology and links it from the footer, sitemap and URL list", async () => {
    expect(existsSync("app/methodology/page.tsx")).toBe(true);
    expect(read("components/site-footer.tsx")).toContain('href="/methodology"');
    expect(read("lib/data-api/discover-urls.ts")).toContain('"/methodology"');
    vi.stubEnv("DATABASE_URL", "");
    const { default: sitemap } = await import("@/app/sitemap");
    expect((await sitemap()).some((e) => e.url.endsWith("/methodology"))).toBe(true);
    vi.unstubAllEnvs();
  });

  it("has the favicon and both apple icons", () => {
    expect(read("app/favicon.ico").length).toBeGreaterThan(0);
    for (const p of ["app/apple-icon.png", "public/apple-touch-icon.png", "public/apple-touch-icon-precomposed.png"]) expect(readFileSync(p).subarray(1, 4).toString()).toBe("PNG");
  });
});
