import { describe, expect, it } from "vitest";
import { tally } from "@/lib/public/counts";
import { asShown, isListicleTitle, shownKind } from "@/lib/public/content-kind";

describe("round-up classification", () => {
  it.each([
    "9 Best Carry-On Luggage of 2026, Tested and Reviewed",
    "6 Best Panasonic Electric Shavers Review",
    "The 7 best robot vacuums",
    "Our 10 Best Air Fryers",
    "Five Best Travel Backpacks",
    "Top 10 Mechanical Keyboards",
    "Best Carry-On Luggage 2026",
    "The Best VPNs for streaming, reviewed",
  ])("%s is a guide", (title) => expect(isListicleTitle(title)).toBe(true));

  it.each([
    "Sony WH-1000XM5 review: the best headphones we have tried",
    "Is the Away Carry-On the best suitcase?",
    "Best Budget Phone: Google Pixel 9a Review",
    "The best Pixel yet",
    "Best Buy Insignia Fire TV tested",
    "Best Made Co. Hudson Bay Axe",
    "Best Choice Products Folding Wagon",
    "Bestway Steel Pro pool",
    "Top Gear luggage set review",
    "Pixel 9 review: 5 best features",
    "8BitDo Ultimate 2 review",
  ])("%s stays a review", (title) => expect(isListicleTitle(title)).toBe(false));

  it("changes only rows stored as reviews, and counts them as guides", () => {
    const title = "9 Best Carry-On Luggage";
    expect(shownKind({ kind: "COMPARISON", canonicalTitle: title })).toBe("COMPARISON");
    expect(shownKind({ kind: "AI_GUIDE", canonicalTitle: title })).toBe("AI_GUIDE");
    expect(asShown({ kind: "REVIEW", canonicalTitle: title }).kind).toBe("BUYING_GUIDE");
    expect(tally([{ kind: "REVIEW", canonicalTitle: title }, { kind: "REVIEW", canonicalTitle: "Pixel 9 review", _count: { _all: 2 } }])).toEqual({ reviews: 2, comparisons: 0, guides: 1, total: 3 });
  });
});
