import { describe, expect, it } from "vitest";
import { inferTypes, parseQuery, rankPriceHits } from "@/lib/public/rank";

const hit = (name: string, category: string | null = "Laptops", brand: string | null = null) => ({ name, category, brand, seller: "Shop" });

describe("a laptop search", () => {
  it("lists laptops before bags and accessories", () => {
    const names = rankPriceHits("laptop", [
      hit("Tech Pack with Laptop Sleeve"),
      hit("Bellroy Laptop Caddy"),
      hit("Laptop Stand"),
      hit("Laptop Cooler"),
      hit("Everyday Tote, fits 16in laptop"),
      hit("Apple MacBook Air M4", null),
      hit("Dell XPS 14", null),
      hit("Lenovo 15.6 Laptop"),
    ]).map((h) => h.name);
    expect(names).toHaveLength(8);
    expect(names.slice(0, 3).sort()).toEqual(["Apple MacBook Air M4", "Dell XPS 14", "Lenovo 15.6 Laptop"]);
  });

  it("does not type other products by a bare word, or a laptop by its features", () => {
    for (const q of ["table saw", "air cooler", "cup holder", "skin care"]) expect(parseQuery(q).type?.targets.some((t) => t.category === "accessories" && !t.subs)).not.toBe(true);
    expect(inferTypes("ASUS Vivobook 15 Laptop 16GB Backlit Keyboard", null, "Laptops").map((t) => t.category)).toContain("laptops");
  });
});
