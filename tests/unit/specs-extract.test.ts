import { describe, expect, it } from "vitest";
import { specsFromName, specsFromPage, specsFromPairs, specsFromReview, statedSpecs } from "@/lib/products/specs";
import { shownPlatformTags, usageText } from "@/lib/taxonomy/definitions";
import { specRows } from "@/lib/taxonomy/spec-schema";

const bag = { name: "Acme City Pack 15L", brand: "Acme" };
const values = (r: ReturnType<typeof specsFromPage>) => Object.fromEntries(r.specs.map((s) => [s.field, s.value]));
const conflicts = (r: ReturnType<typeof specsFromPage>) => r.conflicts.map((c) => c.field);

describe("spec tables and labelled sections", () => {
  it("reads two-cell table rows and ignores comparison rows", () => {
    const html = `<table><tr><th>Weight</th><td>750 g</td></tr><tr><th>Material</th><td>Nylon</td></tr><tr><th>Capacity</th><td>15 L</td><td>22 L</td></tr><tr><th>Colour name</th><td>Black</td></tr></table>`;
    expect(values(specsFromPage(html, bag))).toEqual({ weight: "750 g", material: "Nylon" });
  });
  it("reads bold labels and label-then-value blocks", () => {
    const html = `<p><strong>Material</strong> Polyester twill<br>\n<strong>Capacity</strong> 15L</p><p>Dimensions</p><p>Length: 18&quot;</p><p>Height: 12&quot;</p><p>Weight</p><p>1.9 lbs</p>`;
    expect(values(specsFromPage(html, bag))).toEqual({ material: "Polyester twill", capacity: "15 L", dimensions: 'Length: 18", Height: 12"', weight: "1.9 lbs" });
  });
  it("ignores a lone label (a shop control), buttons, navigation and scripts", () => {
    const html = `<div>Storage</div><div>256GB</div><div>$999</div><nav><p><b>Weight</b> 2 kg</p><p><b>Capacity</b> 9 L</p></nav><button><b>Weight</b> 3 kg</button><script>"<b>Weight</b> 4 kg"</script>`;
    expect(specsFromPage(html, bag).specs).toEqual([]);
  });
  it("rejects shop talk and prices under a label", () => {
    const html = `<p><b>Connectivity</b> Due to demand we are delayed</p><p><b>Warranty</b> We love our bags</p><p><b>Weight</b> $40</p>`;
    expect(specsFromPage(html, bag)).toEqual({ specs: [], conflicts: [] });
  });
  it("omits and flags conflicting values", () => {
    const html = `<table><tr><td>Weight</td><td>750 g</td></tr><tr><td>Weight</td><td>890 g</td></tr><tr><td>Material</td><td>Nylon</td></tr></table>`;
    const r = specsFromPage(html, bag);
    expect(values(r)).toEqual({ material: "Nylon" });
    expect(conflicts(r)).toEqual(["weight"]);
  });
  it("treats two capacities under one label as ambiguous", () => {
    const html = `<p><b>Volume</b></p><ul><li>23.6 Liters when rolled</li><li>26.5 when fully filled</li></ul><p><b>Material</b></p><p>Nylon</p>`;
    expect(conflicts(specsFromPage(html, { name: "Acme Roll Top", brand: "Acme" }))).toEqual(["capacity"]);
  });
  it("takes only the confirmed variant's line of a per-material list", () => {
    const html = `<p><b>Weight</b></p><ul><li>Ballistic: 1180 grams</li><li>Spectron: 1027 grams</li><li>Frame Sheet: 126 grams</li></ul><p><b>Material</b></p><p>Nylon</p>`;
    const p = { name: "Acme Roll Top", brand: "Acme" };
    expect(values(specsFromPage(html, { ...p, variant: "Black Ballistic / Blue" })).weight).toBe("1180 grams");
    expect(conflicts(specsFromPage(html, p))).toContain("weight");
  });
});

describe("embedded spec data", () => {
  const rich = (cap: string, weight: string) => {
    const doc = { type: "root", children: ["Capacity", cap, "Weight", weight].map((v) => ({ type: "paragraph", children: [{ type: "text", value: v }] })) };
    return `{"title":{"value":"Specs"},"textContent":{"value":${JSON.stringify(JSON.stringify(doc))}}}`;
  };
  it("uses only the section of this product's size", () => {
    const html = `<script>window.x=[${rich("15L", "750g")},${rich("22L", "890g")}]</script>`;
    expect(values(specsFromPage(html, bag))).toEqual({ capacity: "15 L", weight: "750g" });
  });
  it("wrong product: another size only is dropped whole and flagged", () => {
    const r = specsFromPage(`<script>${rich("22L", "890g")}</script>`, bag);
    expect(r.specs).toEqual([]);
    expect(conflicts(r)).toEqual(["capacity"]);
  });
  it("reads headline/text spec lists, without footnotes", () => {
    const html = `<script>{"specs":[{"headline":"Weight","text":"160.5g l 5.66 oz"},{"headline":"Internal Storage","text":"128GB<sup>21</sup>"},{"headline":"Aspect Ratio","text":"20:9"}]}</script>`;
    expect(values(specsFromPage(html, { name: "Acme Phone", brand: "Acme" }))).toEqual({ weight: "160.5g / 5.66 oz", storage: "128GB" });
  });
});

describe("statements in text", () => {
  const found = (s: string, name = "Acme Beam 2") => statedSpecs(s, name, "Acme").map((c) => [c.field, c.value]);
  it("reads an explicit sentence naming the product", () => {
    expect(found("With dimensions of 2.17 inches in length and 0.59 inches in diameter, as well as a design weighing just 0.69oz, the Beam 2 is portable.")).toEqual([["weight", "0.69oz"], ["dimensions", "2.17 inches in length and 0.59 inches in diameter"]]);
  });
  it.each([
    "It is weighing just 0.69oz.",
    "The Beam 2 Pro is weighing just 0.69oz.",
    "The Beam 3 is weighing just 0.69oz.",
    "The Beam 2 case is weighing just 0.69oz.",
    "The Beam 2, unlike the older model weighing 80 g, is small.",
    "The Beam 2 is smaller than the one weighing 80 g.",
    "The Beam 2 is weighing very little at 20.",
  ])("rejects %s", (s) => expect(found(s)).toEqual([]));
  it("conflicting statements give no value", () => {
    const r = specsFromPage("<p>The Beam 2 weighs 20 g.</p><p>The Beam 2 weighs 30 g.</p>", { name: "Acme Beam 2", brand: "Acme" });
    expect(r.specs).toEqual([]);
    expect(conflicts(r)).toEqual(["weight"]);
  });
});

describe("stored pairs and product names", () => {
  it("maps known labels only", () => {
    expect(specsFromPairs([{ name: "Weight", value: "1 kg" }, { name: "Internal Dimensions", value: "10 x 10 cm" }, { name: "Material", value: "Steel" }]).specs.map((s) => s.field)).toEqual(["weight", "material"]);
  });
  const named = (n: string, c: string) => Object.fromEntries(specsFromName(n, c).specs.map((s) => [s.field, s.value]));
  it("reads what the name states for the category", () => {
    expect(named("City Backpack 15L", "luggage-travel")).toEqual({ capacity: "15 L" });
    expect(named("Hydro Flask 16 oz Tumbler", "kitchen-appliances")).toEqual({ capacity: "16 oz" });
    expect(named("Acme Phone 256GB", "phones")).toEqual({ storage: "256 GB" });
  });
  it("states nothing for software, several products, two sizes or weights in ounces", () => {
    expect(named("pCloud 2TB", "security-software")).toEqual({});
    expect(named("City Crescent 6L and 12L", "luggage-travel")).toEqual({});
    expect(named("City Crescent 6L 12L", "luggage-travel")).toEqual({});
    expect(named("Ultralight 16 oz Jacket", "outdoor-garden")).toEqual({});
    expect(named("Acme Phone 8GB RAM", "phones")).toEqual({});
  });
});

describe("category sheet", () => {
  const f = (value: string) => ({ value, status: "SUPPORTED" });
  it("fills bag rows, shows optional rows only when stated", () => {
    const rows = specRows({ category: "luggage-travel", subcategory: "backpacks", fields: { capacity: f("15 L"), laptopFit: f('14" pocket') } });
    expect(rows.filter((r) => r.value).map((r) => [r.label, r.value])).toEqual([["Capacity", "15 L"], ["Laptop fit", '14" pocket']]);
    expect(rows.some((r) => r.key === "closure")).toBe(false);
    expect(rows.find((r) => r.key === "weight")).toMatchObject({ value: null });
  });
  it("never shows physical rows for software", () => {
    expect(specRows({ category: "security-software", fields: { capacity: f("2 TB"), weight: f("1 kg") } }).filter((r) => r.value)).toEqual([]);
  });
  it("has no duplicate rows in any category", async () => {
    const { CATEGORIES } = await import("@/lib/taxonomy/definitions");
    for (const c of CATEGORIES) for (const s of [undefined, ...c.subcategories.map((x) => x.slug)]) {
      const keys = specRows({ category: c.slug, subcategory: s, fields: { capacity: f("1 L"), power: f("5 W") } }).map((r) => r.key);
      expect(new Set(keys).size).toBe(keys.length);
    }
  });
});

describe("review text about this product only", () => {
  const read = (text: string, name = "Acme High Coast 26", categorySlug = "luggage-travel") => Object.fromEntries(specsFromReview(text, { name, brand: "Acme", categorySlug }).specs.map((s) => [s.field, s.value]));
  it("reads statements whose subject is the product", () => {
    expect(read("Capacity is 26 liters and the pack weighs 1.54 lb (0.7 kg). It measures 18.1 x 11.8 x 7.87 in (46 x 30 x 20 cm), houses laptops up to 16 inches, and is made abroad. At 700 grams the bag is very light.")).toEqual({
      capacity: "26 L",
      weight: "1.54 lb (0.7 kg)",
      dimensions: "18.1 x 11.8 x 7.87 in (46 x 30 x 20 cm)",
      laptopFit: "up to 16 inches",
    });
    expect(read("The Acme Bank SE packs 25,000mAh, 100W charging and strong build quality, but total output falls to 20W when charging more than one device.", "Acme Bank SE", "accessories")).toEqual({ capacity: "25,000mAh", output: "100W" });
    expect(read("It weighs 215 grams, only a gram more than the other one.", "Acme Fold", "phones")).toEqual({ weight: "215 grams" });
  });
  it.each([
    "The larger model holds 18 liters.",
    "It weighs 0.2 pounds more.",
    "The bag weighs 900 g versus 700 g.",
    "The Ballistic version weighs 1180 g.",
    "The medium cube weighs 7.94 oz.",
    "The Acme High Coast 26 Pro weighs 900 g.",
    "Another maker's pack weighs 900 g.",
    "Rolled down it holds 23.6 liters.",
    "The rival is good. It weighs 900 g.",
    "Optional frame sheet: it weighs 126 g.",
  ])("ignores %s", (s) => expect(read(s)).toEqual({}));
  it("omits conflicting statements and reads nothing for software", () => {
    const r = specsFromReview("It weighs 900 g. The bag weighs 700 g.", { name: "Acme Pack", brand: "Acme", categorySlug: "luggage-travel" });
    expect(r.specs).toEqual([]);
    expect(r.conflicts.map((c) => c.field)).toEqual(["weight"]);
    expect(read("It weighs 900 g.", "Acme VPN", "security-software")).toEqual({});
  });
  it("shows stated specs of an unfiled item", () => {
    expect(specRows({ category: null, fields: { weight: { value: "19.6 g", status: "SUPPORTED" } } }).map((r) => [r.label, r.value])).toEqual([["Weight", "19.6 g"]]);
  });
});

describe("read-time rules", () => {
  it("hides article use cases and unevidenced platforms, keeps editors' choices", () => {
    const gaming = { title: "A gaming laptop review" };
    expect(usageText("Setup", null, "laptops", { title: "How to set up a laptop" })).toBeNull();
    expect(usageText("Gaming", null, "laptops", gaming)).toBe("Gaming");
    expect(usageText("Gaming", null, "mattresses", gaming)).toBeNull();
    expect(usageText("Commuting", { useCase: { value: "Commuting" } }, "luggage-travel", {})).toBe("Commuting");
    const tags = [{ categoryTag: { slug: "windows" }, source: "RULES" }];
    expect(shownPlatformTags("laptops", tags, { title: "City Crescent 12L review", productName: "City Crescent 12L" })).toEqual([]);
    expect(shownPlatformTags("laptops", tags, { title: "A Windows 11 laptop" })).toEqual(tags);
    expect(shownPlatformTags("laptops", [{ ...tags[0], isOverride: true }], {})).toHaveLength(1);
    expect(shownPlatformTags("laptops", tags, { entities: { platform: "Windows", confidences: { platform: 0.95 } } })).toEqual(tags);
  });
});
