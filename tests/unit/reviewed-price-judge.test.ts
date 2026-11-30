import { describe, expect, it } from "vitest";
import { embeddedVariants } from "@/lib/commerce/reviewed-price/embedded";
import { judgePage, type JudgeTarget } from "@/lib/commerce/reviewed-price/judge";
import { looksLikeGraphic, pageNamesImage } from "@/lib/commerce/reviewed-price/names";
import { officialImageUrl } from "@/lib/images/deal-image";

/** Admin-confirmed official pages whose names omit the brand or size, or carry their own variant data. Pure. */

const URL1 = "https://www.acme.com/products/duffel";
const target = (name: string, variant: string | null, over: Partial<JudgeTarget> = {}): JudgeTarget => ({ identity: { id: "p", name, brand: "Acme", gtin: null, mpn: null, model: null }, url: URL1, variant, confirmed: true, brand: { name: "Acme", officialDomain: "www.acme.com", currency: "USD", market: "US" }, ...over });
const ld = (name: string, price: number, sku?: string) => ({ "@context": "https://schema.org", "@type": "Product", name, brand: { name: "Acme" }, ...(sku ? { sku } : {}), offers: { "@type": "Offer", price, priceCurrency: "USD" } });
const page = (name: string, price: number, over: Record<string, unknown> = {}) => ({ m4bCommerce: 1, url: URL1, requestUrl: URL1, jsonLd: [ld(name, price)], meta: {}, h1: name, ...over });
const shop = (name: string, variants: Array<[string, string, number]>, options = [{ name: "Color" }]) => page(name, variants[0][2], { shopifyCurrency: "USD", shopifyProduct: { title: name, options, variants: variants.map(([sku, title, price], i) => ({ id: 1000001 + i, sku, title, price: price * 100, available: true })) } });
const outcome = (j: ReturnType<typeof judgePage>) => (j.ok ? (j.price ? j.price.price : `NO_PRICE ${j.priceReason}`) : j.code);

describe("brand and size left out of the page name", () => {
  it("accepts when one variant states no other size and its SKU is confirmed, never unconfirmed", () => {
    const p = shop("Sports Duffel", [["A1", "Black", 129]]);
    expect(outcome(judgePage(p, target("Acme Sports Duffel 35L", "A1")))).toBe(129);
    expect(outcome(judgePage(p, target("Acme Sports Duffel 35L", null)))).toBe("SIZE_UNPROVEN");
  });

  it("accepts a size the confirmed variant states; rejects another size or an unsized choice among sizes", () => {
    const p = shop("City Bag", [["B15", "15L / Black", 160], ["B22", "22L / Black", 180]], [{ name: "Size" }, { name: "Color" }]);
    expect(outcome(judgePage(p, target("Acme City Bag 15L", "B15")))).toBe(160);
    expect(outcome(judgePage(p, target("Acme City Bag 15L", "B22")))).toBe("SIZE_CONFLICT");
    expect(outcome(judgePage(shop("City Bag", [["S", "Small", 90], ["L", "Large", 99]], [{ name: "Size" }]), target("Acme City Bag 15L", "S")))).toBe("SIZE_UNPROVEN");
    expect(outcome(judgePage(shop("City Bag 30L", [["B", "Black", 90]]), target("Acme City Bag 15L", "B")))).toBe("SIZE_CONFLICT");
  });

  it.each([
    ["Acme Sports Duffel 35L", "Sports Duffel Max"],
    ["Acme Sports Duffel Max 45L", "Sports Duffel"],
    ["Acme Sports Duffel", "Sports Duffel Pro"],
    ["Acme imini 2", "imini 2 Pro Flashlight"],
    ["Acme imini 2", "imini 2 Mini"],
    ["Acme imini 2", "imini 3 Rechargeable Flashlight"],
    ["Acme imini 2", "imini 2 3 Pack"],
  ])("never takes %s for %s, even with a confirmed SKU", (review, name) => {
    expect(outcome(judgePage(shop(name, [["A1", "Black", 50]]), target(review, "A1")))).toBe("WRONG_PRODUCT");
  });

  it("allows category words after the exact model only with a confirmed SKU", () => {
    const p = page("imini 2 Rechargeable Mini Flashlight", 19.99, { jsonLd: [ld("imini 2 Rechargeable Mini Flashlight", 19.99, "I2BK")] });
    expect(outcome(judgePage(p, target("Acme imini 2", "I2BK")))).toBe(19.99);
    expect(outcome(judgePage(p, target("Acme imini 2", null)))).toBe("WRONG_PRODUCT");
    expect(outcome(judgePage(shop("Magic Pro Thermal Camera | 512x384", [["AF02", "Default Title", 199]]), target("Acme Magic Pro (AF02)", "AF02")))).toBe(199);
  });

  it("accepts the exact model followed by exactly the confirmed variant words, on a single-variant page", () => {
    const p = page("Galaxy Watch9, 44mm, Bluetooth, Silver", 409.99);
    expect(outcome(judgePage(p, target("Acme Galaxy Watch 9", "44mm Bluetooth Silver")))).toBe(409.99);
    expect(outcome(judgePage(p, target("Acme Galaxy Watch 9", null)))).toBe("WRONG_PRODUCT");
    expect(outcome(judgePage(p, target("Acme Galaxy Watch 9", "44mm Bluetooth Silver", { confirmed: false })))).toBe("NOT_CONFIRMED");
    // Another size, connection or colour than the confirmed one; words the variant does not cover.
    expect(outcome(judgePage(p, target("Acme Galaxy Watch 9", "40mm Bluetooth Silver")))).toBe("VARIANT_UNVERIFIED");
    expect(outcome(judgePage(p, target("Acme Galaxy Watch 9", "44mm Silver")))).toBe("VARIANT_UNVERIFIED");
    expect(outcome(judgePage(p, target("Acme Galaxy Watch 9", "Bluetooth Silver")))).toBe("WRONG_PRODUCT");
    expect(outcome(judgePage(page("Galaxy Watch9 Classic, 44mm, Bluetooth, Silver", 499.99), target("Acme Galaxy Watch 9", "44mm Bluetooth Silver")))).toBe("WRONG_PRODUCT");
    // An edition or a bare number is a different model, never a variant.
    expect(outcome(judgePage(page("Galaxy Fold8 Ultra", 2099.99), target("Acme Galaxy Fold 8", "Ultra")))).toBe("WRONG_PRODUCT");
    expect(outcome(judgePage(page("imini 2", 19.99), target("Acme imini", "2")))).toBe("WRONG_PRODUCT");
    // Another currency is still no price.
    const eur = page("Galaxy Watch9, 44mm, Bluetooth, Silver", 409.99, { jsonLd: [{ ...ld("Galaxy Watch9, 44mm, Bluetooth, Silver", 409.99), offers: { "@type": "Offer", price: 409.99, priceCurrency: "EUR" } }] });
    expect(outcome(judgePage(eur, target("Acme Galaxy Watch 9", "44mm Bluetooth Silver")))).toMatch(/^NO_PRICE price currency/);
  });

  it("relaxes nothing on a page no admin confirmed", () => {
    expect(outcome(judgePage(shop("Sports Duffel", [["A1", "Black", 129]]), target("Acme Sports Duffel 35L", "A1", { confirmed: false })))).toBe("NOT_CONFIRMED");
  });
});

describe("variant data embedded in the page", () => {
  const node = (sku: string, size: string, price: string) => ({ sku, title: `${size} / Black`, price: { amount: price, currencyCode: "USD" }, compareAtPrice: { amount: "199.00", currencyCode: "USD" }, selectedOptions: [{ name: "Size", value: size }], image: { url: `https://cdn.shopify.com/${sku}.jpg` } });
  const html = `<script nonce="x">window.__ctx = ${JSON.stringify({ a: { variants: [node("B15", "15L", "161.89"), node("B22", "22L", "179.89")] } })};__ctx.x=1;</script>`;
  const withData = (ldPrice: number) => page("City Bag", ldPrice, { embeddedVariants: embeddedVariants(html) });

  it("reads the stated variants", () => {
    expect(embeddedVariants(html).map((v) => [v.sku, v.price, v.currency])).toEqual([["B15", 161.89, "USD"], ["B22", 179.89, "USD"]]);
    const olight = `<script type="application/json">${JSON.stringify({ skuInfo: [{ sku: "I2", priceInfo: { price: 19.99, markPrice: 19.99, currencyCode: "USD" } }] })}</script>`;
    expect(embeddedVariants(olight)).toEqual([expect.objectContaining({ sku: "I2", price: 19.99 })]);
  });

  it("takes the confirmed variant's price and photo when JSON-LD agrees", () => {
    const j = judgePage(withData(161.89), target("Acme City Bag 15L", "B15"));
    expect(outcome(j)).toBe(161.89);
    expect(j.ok && j.record.productImages.map((i) => i.src)).toEqual(["https://cdn.shopify.com/B15.jpg"]);
  });

  it("takes the confirmed variant of the reviewed size when JSON-LD carries another size's price", () => {
    const j = judgePage(withData(199.95), target("Acme City Bag 15L", "B15"));
    expect(outcome(j)).toBe(161.89);
    expect(j.ok && j.record.offers.map((o) => [o.price, o.currency])).toEqual([[161.89, "USD"]]);
  });

  it("shows no price when JSON-LD disagrees and the review states no size: never the JSON-LD price", () => {
    const j = judgePage(withData(199.95), target("Acme City Bag", "B15"));
    expect(outcome(j)).toContain("disagrees");
    expect(j.ok && [j.record.offers, j.record.product.price]).toEqual([[], undefined]);
  });

  it("needs a stated currency", () => {
    const p = withData(161.89);
    ((p as Record<string, unknown>).embeddedVariants as Array<{ currency: string | null }>)[0].currency = null;
    expect(outcome(judgePage(p, target("Acme City Bag 15L", "B15")))).toContain("currency");
  });

  it("needs the variant confirmed, present and of the review's size", () => {
    expect(outcome(judgePage(withData(161.89), target("Acme City Bag 15L", null)))).toBe("VARIANT_AMBIGUOUS");
    expect(outcome(judgePage(withData(161.89), target("Acme City Bag 15L", "NOPE")))).toBe("VARIANT_MISSING");
    expect(outcome(judgePage(withData(179.89), target("Acme City Bag 15L", "B22")))).toBe("SIZE_CONFLICT");
  });
});

describe("photo-only mappings", () => {
  const IMG = "https://img.acme.imgix.net/BAG-A-1/0";
  const bag = (title: string, over: Record<string, unknown> = {}) => ({ m4bCommerce: 1, url: URL1, requestUrl: URL1, jsonLd: [], meta: { "og:title": title }, title, ...over });
  const only = (name: string, variant: string | null, image: string | null = IMG) => target(name, variant, { photoOnly: true, image });
  const photo = (j: ReturnType<typeof judgePage>) => (j.ok ? [j.price, j.record.productImages.map((i) => i.src)] : j.code);

  it("takes the confirmed photo from a page without product data, never a price", () => {
    expect(photo(judgePage(bag("City Bag | Acme"), only("Acme City Bag", null)))).toEqual([null, [IMG]]);
    expect(photo(judgePage(page("City Bag", 50), only("Acme City Bag", null, null)))).toEqual([null, []]);
  });

  it("on a page naming several sizes needs the variant code in the photo address", () => {
    const p = bag("City Bag 6L, 13L | Acme");
    expect(photo(judgePage(p, only("Acme City Bag 13L", "BAG-A-1")))).toEqual([null, [IMG]]);
    expect(photo(judgePage(p, only("Acme City Bag 6L", "BAG-B")))).toBe("SIZE_UNPROVEN");
    expect(photo(judgePage(p, only("Acme City Bag 13L", null)))).toBe("SIZE_UNPROVEN");
    expect(photo(judgePage(p, only("Acme City Bag 20L", "BAG-A-1")))).toBe("NO_PRODUCT");
  });

  it("refuses another model, edition or an unconfirmed page", () => {
    expect(photo(judgePage(bag("City Bag Pro | Acme"), only("Acme City Bag", null)))).toBe("NO_PRODUCT");
    expect(photo(judgePage(page("City Bag", 50, { jsonLd: [ld("City Bag Ultra", 50)] }), only("Acme City Bag", null)))).toBe("WRONG_PRODUCT");
    expect(photo(judgePage(bag("City Bag | Acme"), { ...only("Acme City Bag", null), confirmed: false }))).toBe("NO_PRODUCT");
  });

  it("finds a confirmed photo only when the page names exactly it", () => {
    const names = (html: string) => pageNamesImage(html, "https://www.acme.com/files/a.jpg?v=1", URL1);
    expect(names('<img src="//www.acme.com/files/a.jpg?v=1&amp;width=200">')).toBe(true);
    expect(names('{"src":"https:\\/\\/www.acme.com\\/files\\/a.jpg?v=1"}')).toBe(true);
    expect(names('<img src="/files/a.jpg?v=1">')).toBe(true);
    expect(names('<img src="https://www.acme.com/files/a.jpg?v=12">')).toBe(false);
    expect(looksLikeGraphic("https://www.acme.com/files/site_recommended.png")).toBe(true);
    expect(looksLikeGraphic("https://www.acme.com/files/silicone-case.png")).toBe(false);
  });
});

describe("maker image hosts", () => {
  it("allows a maker's own CDN for that maker only", () => {
    const src = "https://lh3.googleusercontent.com/abc";
    expect(officialImageUrl(src, "https://store.google.com/x", "google.com")).toBe(src);
    expect(officialImageUrl(src, URL1, "acme.com")).toBeNull();
  });
});
