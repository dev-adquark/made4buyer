import type { ReactElement } from "react";
import { prerender } from "react-dom/static";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { TagType } from "@prisma/client";
import { db } from "@/lib/db";
import { CATEGORY_BY_SLUG } from "@/lib/taxonomy/definitions";
import { parseMatchQuery } from "@/lib/public/listing-routes";
import { findMatches } from "@/lib/public/match-engine";
import { priceTier } from "@/lib/public/match";
import { seedTaxonomy } from "@/lib/taxonomy/persist";
import { resetDb } from "../support/db";

const { MatchView } = await import("@/app/match/match-view");

/**
 * Find my match, rendered from seeded rows: every option is a real tag value with its real count,
 * steps without data are skipped (never forced), results are ranked by the matching engine
 * (lib/public/match-engine.ts: match / not stated / differs, in bands), and unknown or empty
 * states never show products from another category.
 */

async function html(el: ReactElement | Promise<ReactElement>): Promise<string> {
  const { prelude } = await prerender(await el);
  return (await new Response(prelude).text()).replace(/<!-- -->/g, "");
}
const hrefs = (markup: string) => [...markup.matchAll(/<a[^>]*href="([^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, "&"));
const cardTitles = (markup: string) => [...markup.matchAll(/class="review-card[^"]*"[\s\S]*?<h3[^>]*>([\s\S]*?)<\/h3>/g)].map((m) => m[1].replace(/<[^>]+>/g, "").trim());

let n = 0;
async function review(category: string, title: string, tags: Array<[TagType, string]>, hoursAgo: number, status: "PUBLISHED" | "NEEDS_REVIEW" = "PUBLISHED", kind: "REVIEW" | "AI_GUIDE" = "REVIEW") {
  const id = `match-${++n}`;
  const r = await db.normalizedReview.create({
    data: { source: "match-test", sourceId: id, dedupeKey: id, slug: id, canonicalTitle: title, productName: title, summary: "s", body: "b", kind, categorySlug: category, subcategorySlug: category === "phones" ? "android-phones" : null, status, publishedAt: new Date(Date.now() - hoursAgo * 3_600_000), confidence: 1 },
  });
  // A review names its product (only those can be compared).
  const product = await db.productEntity.create({ data: { slug: id, name: title, matchKey: id } });
  await db.contentEntity.create({ data: { normalizedReviewId: r.id, productEntityId: product.id, role: "PRIMARY", confidence: 1, source: "AUTO" } });
  for (const [type, slug] of tags) {
    const tag = await db.categoryTag.findUniqueOrThrow({ where: { type_slug: { type, slug } } });
    await db.reviewCategoryAssignment.create({ data: { normalizedReviewId: r.id, categoryTagId: tag.id, tagType: type, confidence: 1, reason: "test", source: "ADMIN" } });
  }
  return r;
}

beforeAll(() => seedTaxonomy());
beforeEach(async () => {
  await resetDb();
  // Phones: intent + platform + tier data. Luggage: reviews but no tags at all. Security: intent only.
  await review("phones", "Phone Alpha", [["INTENT", "gaming"], ["PLATFORM", "android"], ["PRICE_TIER", "premium"]], 1);
  await review("phones", "Phone Bravo", [["INTENT", "gaming"], ["PLATFORM", "ios"]], 2);
  await review("phones", "Phone Charlie", [["INTENT", "creator"], ["PLATFORM", "ios"], ["PRICE_TIER", "budget"]], 3);
  await review("phones", "Phone Draft", [["INTENT", "gaming"], ["PLATFORM", "android"]], 0, "NEEDS_REVIEW");
  await review("luggage-travel", "Suitcase One", [], 4);
  await review("luggage-travel", "Suitcase Two", [], 5);
  await review("security-software", "Vault App", [["INTENT", "business"]], 6);
});

describe("find my match: steps", () => {
  it("step 1 lists every category; only categories with published reviews are links, and links skip questions without data", async () => {
    const page = await html(MatchView({ picks: {} }));
    expect(page).toContain("What are you buying?");
    const links = hrefs(page).filter((h) => h.startsWith("/match?"));
    expect(links).toContain("/match?category=phones");
    expect(links).toContain("/match?category=luggage-travel&intent=any&platform=any&tier=any");
    expect(links).toContain("/match?category=security-software");
    // No reviews and no stored products: the tile opens the category page (every option works; no API call).
    expect(hrefs(page)).toContain("/category/tablets");
    expect(hrefs(page)).toContain("/category/ai-tools");
    expect(page).toContain("No reviews yet");
    expect(page).not.toContain("We don’t cover that category");
  });

  it("groups the categories by department and says what each tag means", async () => {
    const page = await html(MatchView({ picks: {} }));
    expect(page).toContain("Phones, Tablets &amp; Wearables");
    expect(page).toContain("Luggage"); // inside the Baby, Pets & Travel department
    expect(page).toMatch(/Phones<\/strong><span>3 reviewed products<\/span><em class="opt-tag reviewed">Reviewed/);
    expect(page).toMatch(/Tablets<\/strong><span>No reviews yet · open the category<\/span><em class="opt-tag none">Browse/);
    expect(page).toMatch(/AI Tools<\/strong><span>No reviews yet · open the category<\/span><em class="opt-tag none">Browse/);
    expect(page).not.toContain("Step 1 of 4"); // no back bar on the first question
  });

  it("each later step shows where you are, a way back, and how many reviewed products still fit", async () => {
    const page = await html(MatchView({ picks: { category: "phones", intent: "gaming" } }));
    expect(page).toContain("Step 3 of 4");
    expect(page).toContain("2 reviewed products fit so far");
    expect(hrefs(page)).toContain("/match?category=phones"); // Back re-asks the previous question
    expect(hrefs(page)).toContain("/match"); // Start over
  });

  it("matters most: real intents with real counts (published only), plus no preference", async () => {
    const page = await html(MatchView({ picks: { category: "phones" } }));
    expect(page).toContain("What matters most?");
    expect(page).toMatch(/Gaming<\/strong><span>2 matching products/);
    expect(page).toMatch(/Creator<\/strong><span>1 matching product</);
    expect(page).not.toContain("Business</strong>");
    expect(hrefs(page)).toEqual(expect.arrayContaining(["/match?category=phones&intent=gaming", "/match?category=phones&intent=creator", "/match?category=phones&intent=any"]));
  });

  it("platform: only platforms that fit the earlier answers; a step without data is skipped by the link into it", async () => {
    const page = await html(MatchView({ picks: { category: "phones", intent: "creator" } }));
    expect(page).toContain("Which platform?");
    expect(page).toMatch(/iOS \/ iPadOS<\/strong><span>1 matching product/);
    expect(page).not.toContain("Android</strong>");
    // Security software has intents but no platform or budget data: choosing an intent goes straight to the results.
    const sec = await html(MatchView({ picks: { category: "security-software" } }));
    expect(hrefs(sec)).toContain("/match?category=security-software&intent=business&platform=any&tier=any");
  });

  it("budget: honest when there is no price data, and the results say so", async () => {
    // Reached directly (an old link): the question explains there is nothing to choose and continues.
    const step = await html(MatchView({ picks: { category: "luggage-travel", intent: "any", platform: "any" } }));
    expect(step).toContain("What’s your budget?");
    expect(step).toContain("We don’t hold verified price ranges for the luggage &amp; travel we’ve reviewed so far");
    expect(hrefs(step)).toContain("/match?category=luggage-travel&intent=any&platform=any&tier=any");
    const done = await html(MatchView({ picks: { category: "luggage-travel", intent: "any", platform: "any", tier: "any" } }));
    expect(done).toContain("Your match.");
    expect(done).toContain("Budget: not available");
    expect(done).toContain("Not available");
    expect(cardTitles(done).sort()).toEqual(["Suitcase One", "Suitcase Two"]);
  });
});

describe("find my match: every link and button leads somewhere that works", () => {
  it("follows every /match link from the first screen to every result; each state renders and every other link is a real path", async () => {
    const isCategory = (s: string) => CATEGORY_BY_SLUG.has(s);
    const seen = new Set<string>();
    const queue = ["/match"];
    const others = new Set<string>();
    while (queue.length && seen.size < 400) {
      const href = queue.shift()!;
      if (seen.has(href)) continue;
      seen.add(href);
      const u = new URL(href, "http://x");
      const picks = parseMatchQuery(u.searchParams, isCategory);
      const page = await html(MatchView({ picks }));
      expect(page, href).toContain("<main");
      expect(page, href).not.toMatch(/undefined|\[object Object\]|NaN/);
      for (const h of hrefs(page)) {
        if (h.startsWith("/match")) queue.push(h);
        else if (h.startsWith("/") && !h.startsWith("//")) others.add(h.split(/[?#]/)[0]);
        else expect(h, `${href} has a link that is not a site path`).toMatch(/^(#|https?:\/\/)/);
      }
    }
    expect(queue.filter((h) => !seen.has(h))).toEqual([]); // every state was reached
    expect(seen.size).toBeGreaterThan(30);
    for (const o of others) expect(o, "a link to a page that does not exist").toMatch(/^\/(category|review|reviews|guides|match|search|compare|deals|products|$)/);
  });
});

describe("find my match: clicking an option never calls an outside API", () => {
  it("renders every step and a category without reviews from the database only", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("no outside call allowed"));
    try {
      for (const picks of [{}, { category: "tablets" }, { category: "phones" }, { category: "phones", intent: "any" }, { category: "ai-tools" }]) {
        const page = await html(MatchView({ picks }));
        expect(page.length).toBeGreaterThan(500);
      }
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

describe("find my match: a category without reviews", () => {
  it("shows the products synced from the price API for it, labelled as not reviews, with photo, price and category", async () => {
    await db.feedProduct.create({ data: { externalKey: "best buy:US:T1", store: "Best Buy", market: "US", title: "Galaxy Tab Test", category: "Tablets", categorySlug: "tablets", image: "https://m.media-amazon.com/images/I/t1.jpg", url: "https://www.bestbuy.com/site/t1", price: 249.99, currency: "USD", rating: 4.5, reviews: 90, lastSeenAt: new Date() } });
    const page = await html(MatchView({ picks: { category: "tablets" } }));
    expect(page).toContain("Galaxy Tab Test");
    expect(page).toContain("$249.99");
    expect(page).toContain("Tablets");
    expect(page).toContain("They are not reviews");
    expect(page).toContain("m.media-amazon.com/images/I/t1.jpg");
    // A category with no retail product to look up still says there is nothing.
    expect(await html(MatchView({ picks: { category: "ai-tools" } }))).toContain("No ai tools reviews yet.");
  });
});

describe("find my match: a category with only guides", () => {
  it("is not a reviewed product category: it opens the price products and lists the guide as related reading", async () => {
    await review("mattresses", "Mattress Buying Guide", [], 1, "PUBLISHED", "AI_GUIDE");
    await db.feedProduct.create({ data: { externalKey: "target:US:MT1", store: "Target", market: "US", title: "Foam Mattress Queen", category: "Mattresses & Sleep", categorySlug: "mattresses", image: "https://m.media-amazon.com/images/I/mt1.jpg", url: "https://www.target.com/p/mt1", price: 399, currency: "USD", lastSeenAt: new Date() } });
    const tiles = await html(MatchView({ picks: {} }));
    expect(tiles).toMatch(/Mattresses &amp; Sleep<\/strong><span>No reviews yet · see prices<\/span>/);
    const page = await html(MatchView({ picks: { category: "mattresses" } }));
    expect(page).toContain("Foam Mattress Queen");
    expect(page).toContain("Related reading");
    expect(page).toContain("Mattress Buying Guide");
  });
});

describe("find my match: ranking", () => {
  const titles = (o: Awaited<ReturnType<typeof findMatches>>, band?: string) => o.products.filter((p) => !band || p.band === band).map((p) => p.review.canonicalTitle);

  it("with no answers, lists every product review of the category and never another category", async () => {
    const o = await findMatches("phones", { category: "phones" });
    expect(titles(o).sort()).toEqual(["Phone Alpha", "Phone Bravo", "Phone Charlie"]);
    expect(o.answered).toEqual([]);
    expect(titles(await findMatches("phones", { category: "phones" })).join()).not.toContain("Suitcase");
  });

  it("an answer that matches is 'best'; one that differs is only 'worth a look', and says what differs", async () => {
    const o = await findMatches("phones", { category: "phones", intent: "gaming" });
    expect(titles(o, "best")).toEqual(["Phone Alpha", "Phone Bravo"]); // newest first at equal fit
    expect(o.fitting).toBe(2);
    const charlie = o.products.find((p) => p.review.canonicalTitle === "Phone Charlie")!;
    expect(charlie.band).toBe("stretch"); // fewer than three fit, so one differing answer may fill the list
    expect(charlie.reasons).toEqual([expect.objectContaining({ step: "intent", fit: "conflict", detail: expect.stringContaining("Creator") })]);
  });

  it("two differing answers never list a product; one differing answer with others matching is 'worth a look'", async () => {
    const o = await findMatches("phones", { category: "phones", intent: "gaming", platform: "android", tier: "premium" });
    expect(titles(o, "best")).toEqual(["Phone Alpha"]);
    // Bravo: use matches, platform differs (iOS), budget not stated → one conflict. Charlie: use and platform differ → left out.
    expect(titles(o, "stretch")).toEqual(["Phone Bravo"]);
    expect(titles(o)).not.toContain("Phone Charlie");
    expect(o.products.find((p) => p.review.canonicalTitle === "Phone Bravo")!.reasons.map((r) => r.fit)).toEqual(["match", "conflict", "unknown"]);
  });

  it("a review that says nothing on a question is 'close', not a mismatch", async () => {
    const o = await findMatches("luggage-travel", { category: "luggage-travel", intent: "business", platform: "any", tier: "premium" });
    expect(titles(o, "close").sort()).toEqual(["Suitcase One", "Suitcase Two"]);
    expect(o.products.every((p) => p.reasons.every((r) => r.fit === "unknown"))).toBe(true);
  });

  it("guides and comparisons are never ranked as products; they are listed as related reading", async () => {
    await review("phones", "Phone Buying Guide", [["INTENT", "gaming"]], 1, "PUBLISHED", "AI_GUIDE");
    const o = await findMatches("phones", { category: "phones", intent: "gaming" });
    expect(titles(o)).not.toContain("Phone Buying Guide");
    expect(o.related.map((r) => r.canonicalTitle)).toEqual(["Phone Buying Guide"]);
  });

  it("only usage intents are offered as 'what matters most' (never buy now, comparison or setup)", async () => {
    await review("phones", "Phone Setup Post", [["INTENT", "setup"], ["INTENT", "buy-now"]], 1);
    const page = await html(MatchView({ picks: { category: "phones" } }));
    expect(page).not.toContain("Setup</strong>");
    expect(page).not.toContain("Buy now</strong>");
    expect(page).toMatch(/Gaming<\/strong>/);
  });

  it("budget is read from a checked price when there is one", () => {
    expect(priceTier("phones", 300, "USD")).toBe("budget");
    expect(priceTier("phones", 700, "USD")).toBe("mid-range");
    expect(priceTier("phones", 1200, "USD")).toBe("premium");
    expect(priceTier("phones", 300, "EUR")).toBeNull(); // only USD prices are placed in the USD bands
    expect(priceTier("ai-tools", 300, "USD")).toBeNull(); // software has no bands
  });
});

describe("find my match: results page", () => {
  it("groups by fit, says why each product is listed, and offers a comparison of the best", async () => {
    const page = await html(MatchView({ picks: { category: "phones", intent: "gaming", platform: "any", tier: "any" } }));
    expect(page).toContain("Best matches");
    expect(page).toContain("Worth a look");
    expect(cardTitles(page)).toEqual(["Phone Alpha", "Phone Bravo", "Phone Charlie"]);
    expect(page).toContain("Use: Gaming");
    expect(page).toContain("tagged in our review");
    expect(page).toMatch(/our review tags it Creator/);
    expect(page).toMatch(/href="\/compare\?ids=[^"]+"/);
    expect(hrefs(page)).toEqual(expect.arrayContaining(["/match?category=phones", "/category/phones", "/match"]));
    expect(page).not.toContain("Suitcase");
  });

  it("says plainly when a question could not narrow anything", async () => {
    const page = await html(MatchView({ picks: { category: "luggage-travel", intent: "any", platform: "any", tier: "any" } }));
    expect(page).toContain("Budget: not available");
  });
});

describe("find my match: invalid and empty states", () => {
  it("an unknown category asks again with a notice", async () => {
    const page = await html(MatchView({ picks: { unknown: true } }));
    expect(page).toContain("What are you buying?");
    expect(page).toContain("We don’t cover that category");
  });

  it("an answer that is not a real tag is asked again; later answers are dropped", async () => {
    const page = await html(MatchView({ picks: { category: "phones", intent: "made-up", platform: "ios" } }));
    expect(page).toContain("What matters most?");
    expect(page).toContain("That answer isn’t available any more");
    expect(cardTitles(page)).toEqual([]);
  });

  it("a category with no published reviews shows a useful empty state and no products from elsewhere", async () => {
    for (const picks of [{ category: "tablets" }, { category: "tablets", intent: "any", platform: "any", tier: "any" }]) {
      const page = await html(MatchView({ picks }));
      expect(page).toContain("No tablets reviews yet.");
      expect(hrefs(page)).toEqual(expect.arrayContaining(["/match", "/reviews"]));
      expect(cardTitles(page)).toEqual([]);
      expect(page).not.toMatch(/Phone|Suitcase|Vault/);
    }
  });
});
