import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { mirrorApifyProducts } from "@/lib/feed/fallback";
import { feedProductsForCategory, latestFeedProducts, searchFeedProducts } from "@/lib/feed/products";
import { resetDb } from "../support/db";

const day = (n: number) => new Date(Date.now() - n * 86_400_000);
const stored = (over: Record<string, unknown> = {}) => ({ externalKey: "k:1", store: "Amazon", market: "US", title: "Acme Air Purifier HEPA", image: "https://m.media-amazon.com/images/I/a.jpg", url: "https://www.amazon.com/dp/B0AAA", price: 99.99, listPrice: 280.99, currency: "USD", rating: 4.8, reviews: 344, category: "Home", lastSeenAt: day(0.2), ...over });

afterAll(() => undefined);
beforeEach(resetDb);

describe("stored products", () => {
  it("lists valid stored products, hides products with no photo or not seen within the window, and drops a list price that is not above the price", async () => {
    await db.feedProduct.createMany({ data: [stored(), stored({ externalKey: "k:2", title: "No photo", image: null }), stored({ externalKey: "k:3", title: "Old thing", lastSeenAt: day(40) }), stored({ externalKey: "k:4", title: "Zed Kettle", price: 20, listPrice: 10, url: "https://www.amazon.com/dp/B0EEE" })] });
    const names = (await latestFeedProducts()).map((p) => p.name).sort();
    expect(names).toEqual(["Acme Air Purifier HEPA", "Zed Kettle"]);
    const kettle = (await latestFeedProducts()).find((p) => p.name === "Zed Kettle")!;
    expect(kettle.listPrice).toBeNull();
    expect(kettle.seller).toBe("Amazon");
  });

  it("search finds stored products by every word, and ignores products not seen within the window", async () => {
    await db.feedProduct.createMany({ data: [stored(), stored({ externalKey: "k:5", title: "Acme Old Purifier", url: "https://www.amazon.com/dp/B0OLD", lastSeenAt: day(6) }), stored({ externalKey: "k:6", title: "Acme Ancient Purifier", url: "https://www.amazon.com/dp/B0ANC", lastSeenAt: day(40) })] });
    expect((await searchFeedProducts("acme purifier")).map((h) => h.name).sort()).toEqual(["Acme Air Purifier HEPA", "Acme Old Purifier"]);
    expect(await searchFeedProducts("acme toaster")).toEqual([]);
    expect(await searchFeedProducts("a")).toEqual([]);
  });
});

describe("Apify mirror (database only, no price API)", () => {
  it("mirrors the engine's fresh products (photo and category required)", async () => {
    const brand = await db.commerceBrand.create({ data: { name: "Acme", slug: "acme", officialDomain: "acme.com", categories: ["laptops"] } });
    const mk = async (n: string, over: { image?: boolean; observedDaysAgo?: number } = {}) => {
      const p = await db.commerceProduct.create({ data: { canonicalUrl: `https://acme.com/p/${n}`, name: `Acme ${n}`, brandId: brand.id, observedAt: new Date(), data: over.image === false ? {} : { productImages: [{ src: `https://acme.com/img/${n}.jpg`, alt: null, source: "json-ld" }] } } });
      await db.commerceOffer.create({ data: { productId: p.id, seller: "Acme", sellerType: "MANUFACTURER", destinationUrl: `https://acme.com/p/${n}`, price: 899, currency: "USD", observedAt: new Date(Date.now() - (over.observedDaysAgo ?? 3) * 86_400_000), status: "FRESH" } });
    };
    await mk("Book 14");
    await mk("No Photo", { image: false });
    await mk("Old", { observedDaysAgo: 30 });
    expect(await mirrorApifyProducts()).toMatchObject({ mirrored: 1 });
    const shown = await feedProductsForCategory("laptops");
    expect(shown.map((h) => h.name)).toEqual(["Acme Book 14"]);
    expect(shown[0]).toMatchObject({ seller: "Acme", category: "Laptops" });
  });
});
