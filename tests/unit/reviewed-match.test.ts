import { describe, expect, it } from "vitest";
import { decideReviewedMatch, type ReviewedCandidate } from "@/lib/commerce/match-reviewed";
import { countSummary } from "@/lib/public/counts";

const c = (over: Partial<ReviewedCandidate> = {}): ReviewedCandidate => ({ id: "a", name: "Breville Barista Express", brand: "Breville", gtin: null, mpn: null, model: "BES870XL", ...over });
const p = (over: Record<string, string | null> = {}) => ({ name: "Barista Express", brand: "Breville", gtin: null, mpn: null, model: "BES870XL", ...over });

describe("decideReviewedMatch", () => {
  it("accepts an exact GTIN, or brand and MPN / model, with one candidate", () => {
    expect(decideReviewedMatch(p(), [c()])).toMatchObject({ status: "MATCHED", entityId: "a", basis: "model" });
    expect(decideReviewedMatch(p({ model: null, mpn: "bes-870 xl" }), [c({ model: null, mpn: "BES870XL" })])).toMatchObject({ status: "MATCHED", basis: "mpn" });
    expect(decideReviewedMatch(p({ model: null, gtin: "021614062161" }), [c({ model: null, gtin: "0021614062161" })])).toMatchObject({ status: "MATCHED", basis: "gtin" });
  });

  it("never attaches on a conflicting identifier or brand", () => {
    expect(decideReviewedMatch(p({ gtin: "021614062161" }), [c({ gtin: "021614062178" })])).toMatchObject({ status: "NEEDS_REVIEW" });
    expect(decideReviewedMatch(p({ gtin: "021614062161", model: "BES878" }), [c({ gtin: "021614062161" })])).toMatchObject({ status: "NEEDS_REVIEW", reason: expect.stringMatching(/conflicts/) });
    expect(decideReviewedMatch(p({ brand: "Sage" }), [c()])).toMatchObject({ status: "NEEDS_REVIEW", reason: expect.stringMatching(/brands differ/) });
    expect(decideReviewedMatch(p({ brand: null }), [c()])).toMatchObject({ status: "NEEDS_REVIEW" });
    expect(decideReviewedMatch(p({ model: "BES878BSS" }), [c()])).toEqual({ status: "NO_MATCH" });
  });

  it("rejects another variant sharing a model number, and ambiguity", () => {
    expect(decideReviewedMatch(p({ name: "Barista Express 256 GB" }), [c({ name: "Breville Barista Express 128GB" })])).toMatchObject({ status: "NEEDS_REVIEW", reason: expect.stringMatching(/variants/) });
    expect(decideReviewedMatch(p({ name: "Barista Express Pro" }), [c()])).toMatchObject({ status: "NEEDS_REVIEW" });
    expect(decideReviewedMatch(p(), [c(), c({ id: "b" })])).toMatchObject({ status: "NEEDS_REVIEW", reason: expect.stringMatching(/ambiguous/) });
  });

  it("reports a name-only match for review, never attaches it", () => {
    expect(decideReviewedMatch(p({ model: null }), [c({ model: null })])).toMatchObject({ status: "NEEDS_REVIEW", reason: expect.stringMatching(/no shared identifier/) });
  });
});

describe("countSummary", () => {
  it("states reviews separately from other kinds", () => {
    expect(countSummary({ reviews: 7, comparisons: 0, guides: 0, total: 7 })).toBe("7 reviews");
    expect(countSummary({ reviews: 0, comparisons: 1, guides: 2, total: 3 })).toBe("0 reviews, 1 comparison, 2 articles");
  });
});
