import { describe, expect, it } from "vitest";
import { slugNamesProduct } from "@/lib/commerce/reviewed-price/auto-discovery";
import { judgePage, type JudgeTarget } from "@/lib/commerce/reviewed-price/judge";

/** Automatically found pages: the strict unconfirmed judgement only. Pure. */

const URL1 = "https://www.acme.com/products/widget-300";
const auto = (name: string, over: Partial<JudgeTarget> = {}, ids: Partial<JudgeTarget["identity"]> = {}): JudgeTarget => ({ identity: { id: "p", name, brand: "Acme", gtin: null, mpn: null, model: null, ...ids }, url: URL1, variant: null, confirmed: false, auto: true, brand: { name: "Acme", officialDomain: "www.acme.com", currency: "USD", market: "US" }, ...over });
const ld = (name: string, over: Record<string, unknown> = {}) => ({ "@context": "https://schema.org", "@type": "Product", name, brand: { name: "Acme" }, offers: { "@type": "Offer", price: 199, priceCurrency: "USD" }, ...over });
const page = (name: string, over: Record<string, unknown> = {}, node: unknown = ld(name)) => ({ m4bCommerce: 1, url: URL1, requestUrl: URL1, jsonLd: [node], meta: {}, h1: name, ...over });
const outcome = (j: ReturnType<typeof judgePage>) => (j.ok ? (j.price ? j.price.price : `NO_PRICE ${j.priceReason}`) : j.code);

describe("an automatically found page passes only the strict judgement", () => {
  it("accepts the exact brand + name, with the brand stated by the page", () => {
    expect(outcome(judgePage(page("Acme Widget 300"), auto("Acme Widget 300")))).toBe(199);
  });

  it("accepts a shared identifier (the normal unconfirmed path)", () => {
    expect(outcome(judgePage(page("Widget 300", {}, ld("Widget 300", { mpn: "W-300" })), auto("Acme Widget 300", {}, { mpn: "W300" })))).toBe(199);
  });

  it.each([
    ["a sibling model", "Acme Widget 300 Pro"],
    ["a different model", "Acme Widget 301"],
    ["an edition word", "Acme Widget 300 Max"],
    ["a bundle", "Acme Widget 300 3 Pack"],
  ])("rejects %s", (_l, name) => {
    expect(outcome(judgePage(page(name), auto("Acme Widget 300")))).toBe("WRONG_PRODUCT");
  });

  it("rejects another brand and a page that states no brand", () => {
    expect(outcome(judgePage(page("Widget 300", {}, ld("Widget 300", { brand: { name: "Other" } })), auto("Acme Widget 300")))).toBe("WRONG_BRAND");
    expect(outcome(judgePage(page("Widget 300", {}, ld("Widget 300", { brand: undefined })), auto("Acme Widget 300")))).toBe("WRONG_BRAND");
  });

  it("rejects an identifier conflict and a page off the official domain or redirected", () => {
    expect(outcome(judgePage(page("Acme Widget 300", {}, ld("Acme Widget 300", { mpn: "X-1" })), auto("Acme Widget 300", {}, { mpn: "W300" })))).toBe("IDENTIFIER_CONFLICT");
    expect(outcome(judgePage(page("Acme Widget 300", { url: "https://evil.example/products/widget-300" }), auto("Acme Widget 300")))).toBe("OFF_DOMAIN");
    expect(outcome(judgePage(page("Acme Widget 300", { url: "https://www.acme.com/products/other" }), auto("Acme Widget 300")))).toBe("REDIRECTED");
  });

  it("never applies an owner-only relaxation: a page-name, a confirmed SKU or category words add nothing", () => {
    expect(outcome(judgePage(page("Acme Widget 300 Rechargeable Flashlight"), auto("Acme Widget 300", { pageName: "Acme Widget 300 Rechargeable Flashlight" })))).toBe("WRONG_PRODUCT");
  });

  it("never takes a price from a multi-variant page without a confirmed variant", () => {
    const shop = page("Acme Widget 300", { shopifyCurrency: "USD", shopifyProduct: { title: "Acme Widget 300", options: [{ name: "Color" }], variants: [{ id: 1, sku: "A", title: "Black", price: 19900, available: true }, { id: 2, sku: "B", title: "Red", price: 19900, available: true }] } });
    expect(outcome(judgePage(shop, auto("Acme Widget 300")))).toBe("VARIANT_AMBIGUOUS");
  });

  it("rejects a size the review does not state and a size it cannot prove", () => {
    expect(outcome(judgePage(page("Acme Widget 300 20L"), auto("Acme Widget 300 15L")))).toBe("SIZE_CONFLICT");
    expect(outcome(judgePage(page("Acme Widget 300"), auto("Acme Widget 300 15L")))).toBe("SIZE_UNPROVEN");
  });

  it("is never used for an unconfirmed page without auto", () => {
    expect(outcome(judgePage(page("Acme Widget 300"), auto("Acme Widget 300", { auto: false })))).toBe("NOT_CONFIRMED");
  });
});

describe("slugNamesProduct: a URL that names exactly one product", () => {
  it.each([
    ["https://www.acme.com/products/widget-300", "Acme Widget 300", true],
    ["https://www.acme.com/products/acme-widget-300-black", "Acme Widget 300", true],
    ["https://www.acme.com/products/widget-300-pro", "Acme Widget 300", false],
    ["https://www.acme.com/products/widget-3000", "Acme Widget 300", false],
    ["https://www.acme.com/products/widget-300-case", "Acme Widget 300", false],
    ["https://www.acme.com/products/widget-300-2-pack", "Acme Widget 300", false],
    ["https://www.acme.com/products/fold8", "Acme Fold 8", true],
    ["https://www.acme.com/products/anything", "Acme 3", false],
  ])("%s for %s -> %s", (url, name, ok) => {
    expect(slugNamesProduct(url, name, "Acme")).toBe(ok);
  });
});

describe("no paid call by construction", () => {
  it("the discovery run uses only free fetches inside the host gate (static: no paid module in its import graph, see reviewed-price-guard.test.ts)", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("lib/commerce/reviewed-price/auto-discovery.ts", "utf8");
    expect(src).toMatch(/freeFetchOnly/);
    expect(src).not.toMatch(/apify|rightprice|anthropic|gemini|serper|icecat|guardedApiCall|reservePaidCall/i);
  });
});

describe("free-only brand domains never become a registry brand", () => {
  it("brand-domain.ts and auto-discovery.ts never change a product, and the store is a separate AutomationSetting key", async () => {
    const { readFileSync } = await import("node:fs");
    for (const f of ["brand-domain.ts", "auto-discovery.ts"]) {
      const src = readFileSync(`lib/commerce/reviewed-price/${f}`, "utf8");
      expect(src).not.toMatch(/productEntity\.(update|upsert)/);
    }
    expect(readFileSync("lib/commerce/reviewed-price/brand-domain.ts", "utf8")).toContain('"reviewed-price-brand:"');
  });
});
