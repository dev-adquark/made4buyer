import { describe, expect, it } from "vitest";
import { judgePage, type JudgeTarget } from "@/lib/commerce/reviewed-price/judge";
import { parseSeedList } from "@/lib/commerce/reviewed-price/mapping";
import { namesBrand } from "@/lib/commerce/reviewed-price/product-brand";

/** The owner-confirmed page name, and the whole-word brand rule of the Owner list. Pure. */

const URL1 = "https://www.acme.com/products/cubes";
const page = (name: string, over: Record<string, unknown> = {}) => ({ m4bCommerce: 1, url: URL1, requestUrl: URL1, meta: {}, h1: name, jsonLd: [{ "@type": "Product", name, brand: { "@type": "Brand", name: "Acme" }, offers: { "@type": "Offer", price: "139.00", priceCurrency: "USD" }, ...over }] });
const target = (over: Partial<JudgeTarget> = {}): JudgeTarget => ({ identity: { id: "p", name: "Packing Cubes", brand: "Acme", gtin: null, mpn: null, model: null }, url: URL1, variant: null, confirmed: true, pageName: "Pack & Hang Cubes Kit", brand: { name: "Acme", officialDomain: "acme.com", currency: "USD", market: "US" }, ...over });
const outcome = (j: ReturnType<typeof judgePage>) => (j.ok ? (j.price?.price ?? "NO_PRICE") : j.code);

describe("owner-confirmed page name", () => {
  it("accepts exactly that name with the brand", () => {
    expect(outcome(judgePage(page("Pack & Hang Cubes Kit"), target()))).toBe(139);
    expect(outcome(judgePage(page("pack &  hang cubes kit"), target()))).toBe(139);
  });

  it("rejects any other name, including the review's own and near ones", () => {
    for (const name of ["Packing Cubes", "Pack & Hang Cubes Kit Pro", "Pack Hang Cubes Kit", "Acme Pack & Hang Cubes Kit"]) expect(outcome(judgePage(page(name), target()))).toBe("WRONG_PRODUCT");
  });

  it("needs the page's brand, a confirmed URL, and keeps the other checks", () => {
    expect(outcome(judgePage(page("Pack & Hang Cubes Kit", { brand: undefined }), target()))).toBe("WRONG_BRAND");
    expect(outcome(judgePage(page("Pack & Hang Cubes Kit", { brand: { name: "Other" } }), target()))).toBe("WRONG_BRAND");
    expect(outcome(judgePage(page("Pack & Hang Cubes Kit"), target({ confirmed: false })))).toBe("NOT_CONFIRMED");
    expect(outcome(judgePage(page("Pack & Hang Cubes Kit"), target({ pageName: null })))).toBe("WRONG_PRODUCT");
    expect(outcome(judgePage(page("Pack & Hang Cubes Kit", { offers: { "@type": "Offer", price: "139.00", priceCurrency: "EUR" } }), target()))).toBe("NO_PRICE");
  });

  it("is read from the mode column only, as written", () => {
    const [named, empty, plain] = parseSeedList([`a,${URL1},,Acme,acme.com,page-name=Pack & Hang Cubes Kit,https://www.acme.com/a.jpg?x=1,2`, `b,${URL1},,Acme,acme.com,page-name=`, `c,${URL1},,Acme,acme.com`].join("\n"));
    expect(named).toMatchObject({ pageName: "Pack & Hang Cubes Kit", photoOnly: false, image: "https://www.acme.com/a.jpg?x=1,2" });
    expect(named.error).toBeUndefined();
    expect(empty.error).toMatch(/unknown mode/);
    expect(plain.pageName).toBeNull();
  });
});

describe("a brand named as a whole word", () => {
  it.each([
    ["Samsung Galaxy Z Fold 8", "Samsung", true],
    ["monday.com review 2026: pros, cons", "monday.com", true],
    ["I tried Google's Pixel 11", "Google", true],
    ["The Hydro  Flask tumbler", "Hydro Flask", true],
    ["Fjällräven Foldsack", "Fjallraven", true],
    ["Galaxy Z Fold 8", "Samsung", false],
    ["Monday morning review", "monday.com", false],
    ["A Spring clean", "Ring", false],
    ["pCloudy review", "pCloud", false],
    ["Anything", "", false],
  ])("%s / %s", (text, brand, expected) => expect(namesBrand(text, brand)).toBe(expected));
});
