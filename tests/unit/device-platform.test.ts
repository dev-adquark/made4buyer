import { describe, expect, it } from "vitest";
import { extractEntities } from "@/lib/pipeline/entities";
import { normalizeContent } from "@/lib/pipeline/normalize";
import { validateContentItem } from "@/lib/pipeline/validate";
import { classify } from "@/lib/taxonomy/classify";
import { shownPlatformTags, shownPlatformText } from "@/lib/taxonomy/definitions";

const body = "The phone was used for three weeks. ".repeat(8);
const run = (title: string, productName: string, platform?: string) => {
  const v = validateContentItem({ id: title, title, body, productName, platform, url: "https://example.com/a" });
  if (!v.ok) throw new Error(v.issues.join());
  const entity = extractEntities(v.value, normalizeContent(v.value, { source: "t", fetchedAt: new Date() }));
  const c = classify({ title, productName, summary: "", body, sourcePlatform: platform });
  const stored = ["ios", "android"].map((slug) => ({ categoryTag: { slug } }));
  const shown = shownPlatformTags(c.category?.slug, stored, { title, productName, entities: null }).map((t) => t.categoryTag.slug);
  return { entity: entity.platform, tags: c.platforms.map((p) => p.slug).sort(), shown, category: c.category?.slug };
};

describe("a device's own name decides its system", () => {
  it.each(["Google Pixel 11", "Samsung Galaxy Z Fold 8", "Samsung Galaxy Watch 9", "Motorola Edge (2026)"])("%s is never iOS because the headline names a rival", (name) => {
    const r = run(`${name} review: better than the iPhone and iPad?`, name);
    expect(r.entity).not.toBe("iOS / iPadOS");
    expect(r.tags).not.toContain("ios");
    expect(r.shown).not.toContain("ios");
    expect(run(`${name} review`, name, "iOS").entity).toBeUndefined();
    const stored = { title: `${name} vs the iPhone`, productName: name, entities: { platform: "iOS / iPadOS", confidences: { platform: 0.95 } } };
    expect(shownPlatformText(r.category, stored)).toBeNull();
  });

  it("keeps an iPhone on iOS only", () => {
    const r = run("Apple iPhone 17 review: can Android phones keep up?", "Apple iPhone 17");
    expect(r.entity).toBe("iOS / iPadOS");
    expect(r.tags).toEqual(["ios"]);
    expect(r.shown).toEqual(["ios"]);
  });

  it("keeps both for a comparison and an editor's own tag", () => {
    expect(run("iPhone 17 vs Google Pixel 11 phone", "iPhone 17 vs Google Pixel 11").shown).toEqual(["ios", "android"]);
    const edited = [{ isOverride: true, categoryTag: { slug: "ios" } }];
    expect(shownPlatformTags("phones", edited, { productName: "Google Pixel 11" })).toHaveLength(1);
  });
});
