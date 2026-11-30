import { describe, expect, it } from "vitest";
import { selectComparable } from "@/lib/public/compare";
import { rankItems, type RankItem } from "@/lib/public/rank";

const item = (name: string, category: string, sub: string | null = null, more: Partial<RankItem> = {}): RankItem => ({ name, types: [{ category, sub }], ...more });
const CATALOGUE: RankItem[] = [
  item("Cordo Messenger", "luggage-travel", "messenger-sling", { description: "A bag with a padded laptop sleeve." }),
  item("Dune Pack 25", "luggage-travel", "backpacks", { description: "A commuter pack that holds a laptop." }),
  item("Ridge Laptop Sleeve 14", "luggage-travel", "pouches"),
  item("Mesa Tumbler", "luggage-travel", null, { description: "Fits a luggage side pocket." }),
  item("Ivory Carry-On", "luggage-travel", "suitcases"),
  item("Fjord Mattress Topper", "mattresses", "toppers"),
  item("Galway Hybrid", "mattresses", "hybrid-mattresses"),
  item("Ember Cloud Pillow", "mattresses", "pillows", { description: "Pairs with any mattress." }),
  item("Acme Swift 14", "laptops", null, { brand: "Acme", model: "SW14-71" }),
];
const find = (q: string) => rankItems(q, CATALOGUE, (i) => i);
const names = (q: string) => find(q).main.map((i) => i.name);

describe("category-aware search", () => {
  it("returns the asked type, never an item that only mentions it", () => {
    expect(names("laptop")).toEqual(["Acme Swift 14", "Ridge Laptop Sleeve 14"]);
    expect(names("backpack")).toEqual(["Dune Pack 25"]);
    expect(names("pillow")).toEqual(["Ember Cloud Pillow"]);
    expect(names("mattress")).toEqual(["Galway Hybrid", "Fjord Mattress Topper"]);
    expect(names("laptop sleeve")).toEqual(["Ridge Laptop Sleeve 14"]);
  });

  it("luggage means suitcases and travel bags, not every travel item", () => {
    // A suitcase first; the tumbler (no subcategory: type unknown) only mentions luggage, so it is last.
    expect(names("luggage")).toEqual(["Ivory Carry-On", "Mesa Tumbler"]);
  });

  it("an exact model number comes first", () => {
    expect(names("SW14-71")).toEqual(["Acme Swift 14"]);
  });

  it("a typed query ranks its category above brand and name words of an unknown type", () => {
    const items = [item("Acme Laptop Thing", "", null, { brand: "Acme" }), item("Swift 14", "laptops", null, { brand: "Acme" })];
    expect(rankItems("acme laptop", items, (i) => i).main.map((i) => i.name)).toEqual(["Swift 14", "Acme Laptop Thing"]);
  });

  it("within a type, a name match precedes a description match", () => {
    const items = [item("Pack A", "luggage-travel", "backpacks", { description: "Waterproof." }), item("Waterproof Pack B", "luggage-travel", "backpacks")];
    expect(rankItems("waterproof backpack", items, (i) => i).main.map((i) => i.name)).toEqual(["Waterproof Pack B", "Pack A"]);
  });
});

describe("compare eligibility", () => {
  it("refuses a round-up stored as a review", () => {
    const c = (id: string, title: string) => ({ id, kind: "REVIEW", categorySlug: "luggage-travel", subcategorySlug: "suitcases", productId: id, title });
    const r = selectComparable([c("a", "9 Best Carry-On Luggage to Upgrade Your Airport Aesthetic"), c("b", "Away Carry-On Review")]);
    expect(r.accepted.map((a) => a.id)).toEqual(["b"]);
    expect(r.rejected).toEqual([{ id: "a", reason: "NOT_A_REVIEW" }]);
  });
});
