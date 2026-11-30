import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { feedSearchWhere, rankFeedRows } from "@/lib/feed/search";
import { fileTitleMatches, namesAnotherModel } from "@/lib/images/commons-search";
import { isStockPhoto, isVerifiedProductImage, thumbSrc } from "@/lib/images/public-image-rule";
import { relevantImage } from "@/lib/pipeline/images";
import { rowsToShow } from "@/lib/public/compare";
import { parseCompareIds } from "@/lib/public/listing-routes";
import { inferTypes, parseQuery, rankPriceHits } from "@/lib/public/rank";

// SAMPLE data only: no network, no database.
describe("Commons: only the exact model", () => {
  const SIBLINGS: Array<[string, string, string]> = [
    ["Google Pixel 10 Pro XL", "Pixel 10", "Google"],
    ["Google Pixel 11 Pro", "Pixel 11", "Google"],
    ["Google Pixel 11 Pro Fold", "Pixel 11", "Google"],
    ["Apple iPhone 17 Pro Max", "iPhone 17", "Apple"],
    ["Apple iPhone 17 Pro Max", "iPhone 17 Pro", "Apple"],
    ["Samsung Galaxy S26 Ultra", "Galaxy S26", "Samsung"],
    ["Samsung Galaxy S26+", "Galaxy S26", "Samsung"],
    ["Samsung Galaxy Z Fold 8 Ultra", "Galaxy Z Fold 8", "Samsung"],
    ["Peak Design Sports Duffel Max", "Sports Duffel", "Peak Design"],
    ["Samsung Galaxy Watch 9 Classic", "Galaxy Watch 9", "Samsung"],
    ["Bellroy Daily Pouch Plus", "Daily Pouch", "Bellroy"],
    ["Anbernic imini 2 Pro", "imini 2", "Anbernic"],
    ["Sony WH-1000XM6 headphones box", "WH-1000XM6", "Sony"],
    ["Samsung Galaxy Watch 9 44mm", "Galaxy Watch 9", "Samsung"],
  ];
  it.each(SIBLINGS)("%s is not a photo of %s", (title, name, brand) => {
    expect(fileTitleMatches(`File:${title}.jpg`, name, brand)).toBe(false);
    expect(namesAnotherModel(`File:${title}.jpg`, `${brand} ${name}`, brand)).toBe(true);
  });

  it("keeps the exact model, with views, years and file numbers", () => {
    for (const [title, name, brand] of [["Google Pixel 10 Pro XL - back", "Pixel 10 Pro XL", "Google"], ["Samsung Galaxy S26+", "Galaxy S26+", "Samsung"], ["2025 Sony WH-1000XM6, black (IMG 1234)", "WH-1000XM6", "Sony"], ["SAMSUNG Galaxy Watch (9)", "Galaxy Watch 9", "Samsung"]])
      expect(fileTitleMatches(`File:${title}.jpg`, name, brand), title).toBe(true);
  });

  it("hides an already-stored sibling photo, also without the brand", () => {
    const stored = { sourceType: "WIKIMEDIA_COMMONS", subject: "PRODUCT", altText: null, sourceUrl: "https://upload.wikimedia.org/wikipedia/commons/a/ab/Google_Pixel_10_Pro_XL.jpg", cdnUrl: null };
    expect(relevantImage(stored, { productName: "Google Pixel 10", singleProduct: true })).toBeNull();
    expect(relevantImage(stored, { productName: "Pixel 10", singleProduct: true })).toBeNull();
    expect(relevantImage(stored, { productName: "Google Pixel 10 Pro XL", singleProduct: true })).toBe(stored);
    const thumb = { ...stored, sourceUrl: "https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Google_Pixel_10.jpg/960px-Google_Pixel_10.jpg" };
    expect(relevantImage(thumb, { productName: "Google Pixel 10", singleProduct: true })).toBe(thumb);
  });
});

const hit = (name: string, category: string | null = null) => ({ name, category, brand: null, seller: `Shop ${name}` });
const SETS: Record<string, { real: string[]; junk: string[] }> = {
  laptop: {
    real: ["Apple MacBook Air 13 M4 16GB 256GB", "Dell XPS 14 Laptop", 'Lenovo IdeaPad Slim 3 15.6" Laptop 8GB 512GB SSD', "HP Pavilion 15 Laptop with Backpack", 'Acer Aspire 5 Slim Laptop, 15.6" FHD, Webcam', "ASUS Zenbook 14 OLED", "Microsoft Surface Laptop 7", "Framework Laptop 13", "Lenovo ThinkPad X1 Carbon Gen 12", "Apple MacBook Pro 14-inch with Sleeve", "HP 14 Laptop, Intel Celeron, 4GB RAM, 64GB, Windows 11 S, Carry Bag Included", "Dell Inspiron Laptop Includes Sleeve", "Asus Laptop 15 Carry Bag Included", "MSI Katana 15 Gaming Laptop", "Lenovo Laptop Backlit Keyboard 16GB"],
    junk: ["Laptop Tray", "Laptop Tray for Bed", "Laptop Cushion", "Laptop Cooling Fan", "Laptop Privacy Filter", "Laptop Cleaning Kit", "Laptop Memory 16GB DDR5", "Laptop RAM", "Laptop SSD", "Laptop Replacement Battery", "Laptop Screen Replacement", "Laptop Stickers", "Laptop Cover", "Laptop Lamp", "Laptop Lunch Box", "Laptop Screen Extender", "Targus CitySmart Laptop Slipcase", "Laptop Notebook Journal", "Notebook Journal A5", "Rhodia Paper Notebook", "Laptop Charger 65W", "MacBook Charger", "USB-C Hub for MacBook", "Webcam for Laptop", "Laptop Lock", "Laptop Sleeve 15.6 inch", "Laptop Backpack", "Anker Laptop Power Bank 25,000mAh", "ThinkPad Dock", "Laptop Skin Decal"],
  },
  backpack: {
    real: ["Osprey Daylite Plus", "Aer Travel Pack 3", "Herschel Classic Backpack", "Samsonite Classic Business Backpack", "The North Face Borealis Backpack"],
    junk: ["Backpack Rain Cover", "Waterproof Cover for Backpack", "Backpack Hook", "Backpack Strap Pad", "Backpack Leaf Blower", "Backpack Sprayer", "Backpack Cooler", "Backpack Keychain", "Camping Stove for Backpacking"],
  },
  luggage: {
    real: ["Samsonite Freeform Carry-On Spinner", "Away The Carry-On", "Travelpro Maxlite 5 Suitcase", "Delsey Helium Aero Luggage"],
    junk: ["Luggage Scale", "Luggage Strap", "Luggage Cover", "Luggage Cart", "Luggage Rack", "Luggage Rack for Guest Room", "TSA Lock for Luggage"],
  },
  pillow: {
    real: ["Coop Home Goods Original Pillow", "Purple Harmony Pillow", "Tempur-Neck Pillow", "Casper Down Pillow"],
    junk: ["Pillow Cover", "Pillowcase Set", "Pillow Protector", "Pillow Spray", "Pillow Block Bearing", "Throw Pillow Covers 18x18"],
  },
  mattress: {
    real: ["Casper Original Mattress", "Saatva Classic Mattress", "Nectar Premier Queen Mattress", "Sealy Pillow Top Mattress", "Zinus Mattress in a Box"],
    junk: ["Mattress Protector Queen", "Mattress Cover", "Mattress Encasement", "Mattress Pad", "Mattress Frame", "Mattress Pump", "Air Mattress Pump", "Mattress Disposal Kit", "Mattress Bag for Moving"],
  },
};

describe("price search: the product itself comes before things made for it", () => {
  for (const [q, { real, junk }] of Object.entries(SETS))
    for (const category of [null, q === "laptop" ? "Laptops" : null].filter((c, i) => i === 0 || c))
      it(`${q} (source category ${category})`, () => {
        const names = rankPriceHits(q, [...junk, ...real].map((n) => hit(n, category))).map((h) => h.name);
        expect(names.slice(0, real.length).sort()).toEqual([...real].sort());
      });

  it("still finds an accessory when it is what was asked for", () => {
    for (const [q, wanted, other] of [["pillow cover", "Pillow Cover", "Purple Harmony Pillow"], ["laptop charger", "Laptop Charger 65W", "Dell XPS 14 Laptop"], ["laptop sleeve", "Bellroy Laptop Sleeve", "Dell XPS 13 Laptop"], ["mattress protector", "Mattress Protector Queen", "Casper Original Mattress"]])
      expect(rankPriceHits(q, [hit(other), hit(wanted)])[0].name, q).toBe(wanted);
  });

  it("types a bundled bag as the laptop it comes with, never a bag as a laptop", () => {
    expect(inferTypes("HP 14 Laptop 4GB RAM Carry Bag Included", null, "Laptops").map((t) => t.category)).toContain("laptops");
    expect(inferTypes("Tech Backpack with Laptop Sleeve Included", null, "Laptops").map((t) => t.category)).not.toContain("laptops");
  });
});

describe("stored feed search", () => {
  const row = (title: string, store = "Shop") => ({ title, brand: null, store, category: null, categorySlug: null });

  it("finds an uncategorised laptop by its type, without admitting accessories", () => {
    const q = parseQuery("laptop");
    const rows = [row("Apple MacBook Air 13 M4"), row("MacBook Charger"), row("MacBook Air Case"), row("ThinkPad Dock"), row("Chromebook Sleeve")];
    expect(rankFeedRows(q, rows).map((r) => r.title)).toEqual(["Apple MacBook Air 13 M4"]);
    // The database filter must offer it as a candidate.
    expect(JSON.stringify(feedSearchWhere(q))).toContain('"macbook"');
  });
});

describe("stock hosts", () => {
  it("never show as a product photo", () => {
    for (const sourceUrl of ["https://images.unsplash.com/photo-1", "https://plus.unsplash.com/x.jpg", "https://cdn.pixabay.com/photo/x.jpg", "https://media.istockphoto.com/id/1/photo/x.jpg", "https://www.shutterstock.com/image-photo/x.jpg"]) {
      const a = { sourceType: "CONTENT_API", subject: "PRODUCT", licenseState: "VERIFIED", sourceUrl };
      expect(isStockPhoto(a), sourceUrl).toBe(true);
      expect(isVerifiedProductImage(a)).toBe(false);
      for (const singleProduct of [true, false]) expect(relevantImage(a, { productName: "Maker Phone", singleProduct }), sourceUrl).toBeNull();
    }
    expect(isStockPhoto({ sourceType: "CONTENT_API", sourceUrl: "https://notunsplash.com/a.jpg" })).toBe(false);
  });

  it("suggestion and menu thumbnails replace a stock photo with the neutral placeholder", () => {
    expect(thumbSrc("https://images.pexels.com/photos/1/a.jpeg")).toBe("/placeholders/general.svg");
    expect(thumbSrc("/_next/image?url=https%3A%2F%2Fimages.unsplash.com%2Fa&w=64")).toBe("/placeholders/general.svg");
    expect(thumbSrc("https://www.maker.example/p.jpg")).toBe("https://www.maker.example/p.jpg");
    for (const f of ["search-combobox", "command-palette", "site-nav"]) expect(readFileSync(`components/${f}.tsx`, "utf8")).toContain("thumbSrc(");
    expect(readFileSync("components/deal-ledger.tsx", "utf8")).toContain("img.representative");
  });
});

describe("methodology", () => {
  it("separates our price cards from price-search listings", () => {
    const text = readFileSync("app/methodology/page.tsx", "utf8");
    expect(text).not.toContain("deal and price cards");
    expect(text).toContain("Price-search listings");
  });
});

describe("compare", () => {
  it("keeps the category's specification rows when no product has a value", () => {
    const sections = [{ title: "Overview", rows: ["Brand", "Model"] }, { title: "Specifications", rows: ["RAM", "Storage"] }, { title: "Current price", rows: ["Price"] }];
    expect(rowsToShow(sections, [{ Brand: "Acme" }]).map((s) => s.rows)).toEqual([["Brand"], ["RAM", "Storage"], ["Price"]]);
  });

  it("does not let a rejected id take one of the three places before the rule runs", () => {
    expect(parseCompareIds({ ids: "abcdefghij1,abcdefghij2,abcdefghij3,abcdefghij4" })).toHaveLength(4);
    expect(parseCompareIds({ ids: Array.from({ length: 40 }, (_, i) => `abcdefghij${i}`).join(",") }).length).toBeLessThanOrEqual(9);
  });
});
