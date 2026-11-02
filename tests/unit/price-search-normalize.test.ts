import { describe, expect, it } from "vitest";
import { normalizePriceHit, normalizePriceResults, resultList } from "@/lib/price-search/normalize";

const NOW = Date.parse("2026-10-30T12:00:00Z");
const HOUR = 3_600_000;
const good = { name: "Framework Laptop 13", price: 1049, currency: "USD", url: "https://frame.work/products/laptop13", seller: "Framework", image: "https://frame.work/img/laptop13.jpg" };

describe("resultList", () => {
  it("finds the list in the body, under a known key, or one level down", () => {
    expect(resultList([1, 2])).toEqual([1, 2]);
    expect(resultList({ results: [1] })).toEqual([1]);
    expect(resultList({ data: { items: [1, 2, 3] } })).toEqual([1, 2, 3]);
    expect(resultList({ nothing: true })).toEqual([]);
    expect(resultList("x")).toEqual([]);
    expect(resultList(null)).toEqual([]);
  });
});

describe("normalizePriceHit", () => {
  it("accepts a complete result and formats the price", () => {
    expect(normalizePriceHit(good, NOW)).toMatchObject({ name: "Framework Laptop 13", seller: "Framework", price: 1049, currency: "USD", priceText: "$1,049.00", url: good.url, listPrice: null, savingPercent: null, checkedAt: null });
  });

  it("reads the alternative field names an engine may use", () => {
    const hit = normalizePriceHit({ title: "Pixel 9", sale_price: "$699.00", original_price: "$799.00", link: "https://store.google.com/pixel9", store: { name: "Google Store" }, updated_at: "2026-10-30T10:00:00Z", brand: { name: "Google" }, thumbnail: "https://store.google.com/img/pixel9.png", stars: "4.5", review_count: 88, category: "Phones" }, NOW, 48 * HOUR);
    expect(hit).toMatchObject({ name: "Pixel 9", brand: "Google", seller: "Google Store", price: 699, currency: "USD", listPrice: 799, listPriceText: "$799.00", savingPercent: 12, checkedAt: "2026-10-30T10:00:00.000Z", image: "https://store.google.com/img/pixel9.png", rating: 4.5, reviews: 88, category: "Phones" });
  });

  it("drops a result without a product photo (or with a non-https one), unless images are not required", () => {
    expect(normalizePriceHit({ ...good, image: undefined }, NOW)).toBeNull();
    expect(normalizePriceHit({ ...good, image: "http://frame.work/a.jpg" }, NOW)).toBeNull();
    expect(normalizePriceHit({ ...good, image: undefined }, NOW, undefined, false)).not.toBeNull();
  });

  it("names the seller by the link's host when the engine names none", () => {
    expect(normalizePriceHit({ ...good, seller: undefined }, NOW)?.seller).toBe("frame.work");
  });

  it("drops a result that cannot be shown truthfully", () => {
    expect(normalizePriceHit({ ...good, name: "" }, NOW)).toBeNull();
    expect(normalizePriceHit({ ...good, price: 0 }, NOW)).toBeNull();
    expect(normalizePriceHit({ ...good, price: "free" }, NOW)).toBeNull();
    expect(normalizePriceHit({ ...good, currency: undefined }, NOW)).toBeNull(); // a bare number states no currency
    expect(normalizePriceHit({ ...good, url: "http://frame.work/x" }, NOW)).toBeNull(); // https only
    expect(normalizePriceHit({ ...good, url: "/relative" }, NOW)).toBeNull();
    expect(normalizePriceHit({ ...good, url: "javascript:alert(1)" }, NOW)).toBeNull();
    expect(normalizePriceHit({ ...good, url: "https://localhost/x" }, NOW)).toBeNull();
    expect(normalizePriceHit("nope", NOW)).toBeNull();
  });

  it("takes the currency from a symbol that states it", () => {
    expect(normalizePriceHit({ ...good, price: "£20.00", currency: undefined }, NOW)).toMatchObject({ price: 20, currency: "GBP" });
  });

  it("shows a previous price only when it is above the price", () => {
    expect(normalizePriceHit({ ...good, list_price: 900 }, NOW)).toMatchObject({ listPrice: null, savingPercent: null });
    expect(normalizePriceHit({ ...good, list_price: 1049 }, NOW)?.listPrice).toBeNull();
    expect(normalizePriceHit({ ...good, list_price: 1200 }, NOW)).toMatchObject({ listPrice: 1200, savingPercent: 12 });
  });

  it("rejects a price whose stated check time is outside the window, and accepts one without a time", () => {
    expect(normalizePriceHit({ ...good, checked_at: "2026-10-25T12:00:00Z" }, NOW, 48 * HOUR)).toBeNull();
    expect(normalizePriceHit({ ...good, checked_at: "2026-10-30T06:00:00Z" }, NOW, 48 * HOUR)).not.toBeNull();
    expect(normalizePriceHit(good, NOW, 48 * HOUR)?.checkedAt).toBeNull();
  });
});

describe("normalizePriceResults", () => {
  it("keeps the engine's order, drops invalid and duplicate results, and caps the count", () => {
    const body = { results: [good, { ...good, price: 0 }, good, { ...good, name: "B", url: "https://frame.work/b", price: 10 }, { ...good, name: "C", url: "https://frame.work/c", price: 20 }] };
    expect(normalizePriceResults(body, { now: NOW }).map((h) => h.name)).toEqual(["Framework Laptop 13", "B", "C"]);
    expect(normalizePriceResults(body, { now: NOW, max: 2 })).toHaveLength(2);
  });

  it("returns nothing for an unusable body", () => {
    expect(normalizePriceResults({ error: "x" })).toEqual([]);
    expect(normalizePriceResults(undefined)).toEqual([]);
  });
});
