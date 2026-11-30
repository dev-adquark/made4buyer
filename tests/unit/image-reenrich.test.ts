import { beforeAll, describe, expect, it, vi } from "vitest";

/**
 * SAMPLE data only: a published backpack review whose stored primary image is a Pexels row gets the
 * maker's photo from its product's official page when the enrich-images job runs. The database is a
 * small in-memory fake (the query filters themselves are covered by the integration tests) and the
 * image probe never leaves the process.
 */
const PHOTO = "https://www.awaytravel.com/cdn/shop/files/backpack.jpg";
const store = vi.hoisted(() => ({ images: [] as Array<Record<string, unknown>> }));

vi.mock("@/lib/net/safe-fetch", () => ({ safeFetch: async (url: string) => ({ ok: true, status: 200, headers: { "content-type": "image/jpeg" }, finalUrl: url }) }));
vi.mock("@/lib/automation/settings", () => ({ getSwitches: async () => ({ image_enrichment: true }) }));
vi.mock("@/lib/pipeline/failures", () => ({ recordFailure: async () => undefined, resolveFailures: async () => undefined }));
vi.mock("@/lib/pipeline/render-model", () => ({ persistPageRenderModel: vi.fn(async () => undefined) }));
vi.mock("@/lib/pipeline/revalidate-paths", () => ({ revalidateReviewPaths: () => undefined }));

const review = { id: "r1", slug: "away-backpack-review", status: "PUBLISHED", kind: "REVIEW", source: "s", sourceId: "1", productName: "Away Featherlight Backpack", brand: "Away", canonicalTitle: "Away Featherlight Backpack review", categorySlug: "luggage-travel", summary: "", body: "", sourceUrl: null, canonicalUrl: null, sourcePublishedAt: null, author: null };
const product = { productEntityId: "p1", canonicalUrl: "https://www.awaytravel.com/products/backpack", name: "Featherlight Backpack", identityStatus: "MATCHED", brand: { officialDomain: "awaytravel.com", name: "Away" }, data: { productImages: [{ src: PHOTO, source: "admin-confirmed" }] } };
const primary = () => store.images.find((i) => i.isPrimary) ?? null;

vi.mock("@/lib/db", () => ({
  db: {
    contentEntity: { findMany: async () => [{ productEntityId: "p1" }], findFirst: async () => ({ productEntityId: "p1", confidence: 1, source: "ADMIN", entity: { name: review.productName, brand: review.brand } }) },
    commerceProduct: { findMany: async () => [product] },
    productFact: { findMany: async () => [] },
    contentItem: { findFirst: async () => null },
    normalizedReview: { findUniqueOrThrow: async () => review },
    imageAsset: {
      // The first query takes pages that can be improved; the second, waiting placeholders.
      findMany: async ({ where }: { where: { sourceType?: string; isPrimary: boolean } }) => (where.sourceType || where.isPrimary === false ? [] : [{ ...primary(), review }]),
      findFirst: async () => primary(),
      updateMany: async () => store.images.forEach((i) => (i.isPrimary = false)),
      create: async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: `i${store.images.length + 1}`, ...data };
        store.images.push(row);
        return row;
      },
      deleteMany: async () => undefined,
    },
  },
}));

const { runHeroCorrection } = await import("@/lib/images/hero-correction");
const { publicImageUrl, relevantImage } = await import("@/lib/pipeline/images");

describe("a stored stock photo is replaced by the product's official photo", () => {
  beforeAll(() => {
    store.images.push({ id: "i1", isPrimary: true, sourceType: "ENRICHMENT_SERVICE", sourceUrl: "https://images.pexels.com/photos/1/bag.jpeg", cdnUrl: null, licenseState: "VERIFIED", enrichmentStatus: "ENRICHED", subject: "ILLUSTRATIVE", isFallback: false, imageType: "illustrative-product-type", verifiedAt: new Date() });
  });

  it("shows the placeholder before the job and the maker's photo after it", async () => {
    // A stored stock photo that does not show this type of product is hidden.
    expect(relevantImage(primary() as never, { productName: review.productName, categorySlug: review.categorySlug, singleProduct: true })).toBeNull();
    expect(await runHeroCorrection("test")).toMatchObject({ checked: 1, other: 1, failed: 0 });
    expect(primary()).toMatchObject({ sourceType: "OFFICIAL_SITE", imageType: "official-product", sourceUrl: PHOTO });
    expect(publicImageUrl(primary() as never, review.categorySlug)).toEqual({ url: PHOTO, isFallback: false });
  });
});
