import { describe, expect, it } from "vitest";
import { detectContentKind } from "@/lib/entities/resolve";
import { extractEntities } from "@/lib/pipeline/entities";
import { normalizeContent } from "@/lib/pipeline/normalize";
import { validateContentItem } from "@/lib/pipeline/validate";
import { specsFromReview } from "@/lib/products/specs";
import { isListicleTitle } from "@/lib/public/content-kind";
import { classify } from "@/lib/taxonomy/classify";
import { USAGE_INTENTS, misfiled, shownIntentTags, usageText } from "@/lib/taxonomy/definitions";
import live from "../support/live-items.json";

/** Defects an independent audit reproduced. */

const run = (productName: string, extra: Partial<Parameters<typeof classify>[0]> = {}) => classify({ title: `${productName} review`, productName, summary: "", body: "", ...extra });
const usage = (c: ReturnType<typeof classify>) => c.intents.map((i) => i.slug).filter((s) => USAGE_INTENTS.has(s));

describe("reclassification never loses a live item's category", () => {
  it.each(live.filter((r) => r.category))("$slug", (r) => {
    const c = classify({ title: r.title!, productName: r.productName, brand: r.brand, summary: r.summary!, body: "", currentCategory: r.category });
    expect(c.category?.slug ?? c.kept).toBe(r.category);
  });

  it.each([
    ["Laptops", "laptops"],
    ["Pillows", "mattresses"],
    ["Tablets", "tablets"],
    ["Memory foam mattresses", "mattresses"],
    ["Treadmills & walking pads", "fitness-equipment"],
    ["Toasters, kettles & microwaves", "kitchen-appliances"],
  ])("the plural headline %s is evidence", (name, category) => expect(classify({ title: `How to Choose ${name}`, productName: name, summary: "", body: "" }).category?.slug).toBe(category));

  it("does not read a plural into an unrelated word", () => {
    for (const title of ["What Actually Matters", "Waxed canvas", "50 million pixels"]) expect(run(title).category).toBeUndefined();
  });

  it("keeps a category without evidence, but not against contrary evidence", () => {
    expect(run("imini 2", { currentCategory: "luggage-travel" }).kept).toBe("luggage-travel");
    expect(run("Authority Laptop Deluxe", { summary: "A commuter backpack with a laptop compartment.", currentCategory: "laptops" }).kept).toBeUndefined();
    expect(run("Aer City Pack", { brand: "Aer", currentCategory: "laptops" }).kept).toBeUndefined();
  });
});

describe("carried goods are not computers", () => {
  it.each([
    ["Timbuk2", "Authority Laptop Deluxe", "A commuter backpack with room for a laptop.", ""],
    ["Timbuk2", "Authority Laptop Deluxe", "A commuter pack with a padded laptop compartment and room for a 17-inch machine.", ""],
    ["Osprey", "Daylite Plus", "A light daypack that carries a laptop.", "laptops"],
    ["Osprey", "Farpoint 40", "A travel pack with a laptop sleeve for one-bag travel.", "laptops"],
    ["Mous", "Extreme Commuter", "A 25L commuter with a suspended laptop compartment.", "laptops"],
    ["Targus", 'CityGear 15.6" Laptop Topload', "A topload for 15.6 inch laptops.", "laptops"],
    ["Incase", "City Compact for MacBook Pro", "A compact carry for your MacBook.", "laptops"],
    ["Tumi", "Alpha 3 Laptop Brief", "A ballistic brief for a laptop.", "laptops"],
  ])("%s %s", (brand, productName, summary, sourceCategory) => {
    const input = { id: "x", title: `${brand} ${productName} review`, summary, body: "The laptop compartment is padded. ".repeat(6), url: "https://reviews.example.com/x", publishedAt: "2026-11-20T00:00:00Z", productName, brand, category: sourceCategory || undefined };
    expect(["laptops", "phones", "tablets", "desktops"]).not.toContain(run(productName, { title: input.title, brand, summary, body: input.body, sourceCategory }).category?.slug);
    const v = validateContentItem(input);
    if (!v.ok) throw new Error("invalid");
    expect(extractEntities(v.value, normalizeContent(v.value, { source: "x", fetchedAt: new Date() })).deviceType).not.toBe("laptop");
  });

  it.each([
    ["Acer", "Aspire 5 with Backpack Bundle", "A budget laptop sold with a backpack."],
    ["Lenovo", "IdeaPad 5 with Backpack", "A budget Windows laptop that ships with a backpack."],
    ["HP", "HP 14 Laptop, Intel N150, Carry Bag Included", "A budget laptop."],
    ["Dell", "Dell Inspiron 15 Laptop, Includes Sleeve", "A 15-inch laptop."],
    ["Samsung", "Galaxy Book5 Pro", "A thin laptop that ships with a sleeve."],
  ])("%s %s is a laptop", (brand, productName, summary) => {
    expect(misfiled("laptops", productName, brand)).toBe(false);
    expect(run(productName, { brand, summary, sourceCategory: "laptops" }).category?.slug).toBe("laptops");
  });
});

describe("specs come only from sentences about the product", () => {
  const read = (text: string) => specsFromReview(text, { name: "Bellroy Test Pack 20L", brand: "Bellroy", categorySlug: "luggage-travel" }).specs.map((s) => `${s.field}=${s.value}`);
  it.each([
    "Osprey also makes the Daylite. It weighs 1.9 kg.",
    "I carried a camera too. It weighs 900 grams.",
    "My camera is heavy. It weighs 900 grams.",
    "The laptop it carries weighs 1.5 kg.",
    "The Daylite Plus costs less. The bag measures 18 x 11 x 9 inches.",
    "My old backpack was a Daylite. It has a capacity of 40 liters.",
    "The pack weighs 1.1 kg when loaded with my gear.",
    "At 1.2 kg, the bag is lighter with nothing inside.",
  ])("ignores %s", (t) => expect(read(t)).toEqual([]));
  it("still reads the product's own", () => {
    expect(read("It weighs 450 grams empty.\nThe tripod strapped outside does not count.")).toEqual(["weight=450 grams"]);
    expect(read("The Test Pack 20L is neat. It weighs 800 g. It measures 18 x 11 x 9 inches.")).toEqual(["weight=800 g", "dimensions=18 x 11 x 9 inches"]);
  });
});

describe("use cases", () => {
  it.each([
    "A slim Android phone that struggles badly with gaming and runs hot.",
    "A great camera phone, but not for gaming.",
    "This is not a gaming phone.",
    "Gaming performance is poor.",
  ])("none from %s", (summary) => {
    expect(usage(run("Motorola Edge phone", { summary }))).toEqual([]);
    expect(usageText("Gaming", null, "phones", { summary })).toBeNull();
    expect(shownIntentTags("phones", [{ categoryTag: { slug: "gaming" } }], { summary })).toEqual([]);
  });
  it("keeps an affirmed one", () => expect(usage(run("ROG phone", { summary: "Not just for gaming: a gaming phone that does it all." }))).toEqual(["gaming"]));
  it("none for a row with no category", () => expect(usage(run("Daylite Plus", { summary: "A light daypack for students and gaming fans." }))).toEqual([]));
});

describe("round-ups are not single reviews", () => {
  it.each(["We tested 12 carry-on backpacks", "12 carry-on backpacks, tested and ranked", "Our favorite travel backpacks of 2026", "The 6 best carry-ons", "I tested the best-selling suitcases"])("%s", (t) => {
    expect(isListicleTitle(t)).toBe(true);
    expect(detectContentKind(t).kind).toBe("BUYING_GUIDE");
  });
  it.each(["Best Buy Essentials Backpack review", "The Best Backpack I've Tested: Aer City Pack review", "We tested the Aer City Pack for 12 days", "Our favorite travel backpack of 2026"])("%s is a review", (t) => {
    expect(isListicleTitle(t)).toBe(false);
    expect(detectContentKind(t).kind).toBe("REVIEW");
  });
  it("reads a shootout as a comparison", () => {
    expect(detectContentKind("iPhone 18 Pro vs the Google Pixel 11 Pro camera shootout")).toEqual({ kind: "COMPARISON", compared: ["iPhone 18 Pro", "Google Pixel 11 Pro"] });
  });
});
