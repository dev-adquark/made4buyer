import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { freshOffersForReviews } from "@/lib/public/offers";
import { facetCounts } from "@/lib/public/queries";
import { CATEGORY_BY_SLUG, PRICE_TIERS } from "@/lib/taxonomy/definitions";
import type { MatchPicks, MatchStep } from "@/lib/public/listing-routes";

/**
 * Find my match: the data side of the flow (app/match/match-view.tsx renders it).
 *
 * The questions and the options (this file) come from what the published product reviews of the
 * category really carry; the ranking of the products is lib/public/match-engine.ts.
 *
 * The options of a step are the real tag values among published reviews that fit the earlier
 * answers. A step with no options (no data for that category) is skipped: links into it carry
 * "any" so nobody has to click "skip" on a question that cannot narrow anything.
 */

export type TagStep = Exclude<MatchStep, "category">;
export const TAG_STEPS: readonly TagStep[] = ["intent", "platform", "tier"];
export const MATCH_TAG: Record<TagStep, "INTENT" | "PLATFORM" | "PRICE_TIER"> = { intent: "INTENT", platform: "PLATFORM", tier: "PRICE_TIER" };

/** The "what matters most" answers that describe how someone will use the product. The other intent tags (buy now, comparison, setup) describe the article, not the buyer, so they are never offered as an answer. */
export const USAGE_INTENTS: ReadonlySet<string> = new Set(["productivity", "developer", "gaming", "creator", "business"]);

export const TIER_ORDER = ["budget", "mid-range", "premium"] as const;
/** budget / mid-range / premium from a checked USD price and the category's price bands; null when it cannot be told. */
export function priceTier(categorySlug: string, price: number | null | undefined, currency: string | null | undefined): (typeof TIER_ORDER)[number] | null {
  const bands = CATEGORY_BY_SLUG.get(categorySlug)?.priceBands;
  if (!bands || !price || price <= 0 || currency !== "USD") return null;
  return price <= bands[0] ? "budget" : price <= bands[1] ? "mid-range" : "premium";
}

/** Published product reviews per category (guides and comparisons are not products, so they do not count here). */
export async function productReviewCounts(): Promise<Map<string, number>> {
  const rows = await db.normalizedReview.groupBy({ by: ["categorySlug"], where: { status: "PUBLISHED", kind: "REVIEW", categorySlug: { not: null } }, _count: { _all: true } });
  return new Map(rows.map((r) => [r.categorySlug!, r._count._all]));
}

export type MatchOption = { slug: string; name: string; count: number };
/**
 * The budget options: a product's checked price decides its tier when it has one (the category's
 * price bands); a product without a checked price counts under the price tier its review is tagged
 * with, if any. This is the same rule the ranking uses, so an option's count is what the ranking finds.
 */
async function tierOptions(category: string, picks: MatchPicks): Promise<MatchOption[]> {
  const reviews = await db.normalizedReview.findMany({
    where: { status: "PUBLISHED", ...matchWhere(category, { ...picks, tier: undefined }) },
    select: { id: true, assignments: { where: { active: true, tagType: "PRICE_TIER" }, select: { categoryTag: { select: { slug: true } } } } },
  });
  if (!reviews.length) return [];
  const offers = await freshOffersForReviews(reviews.map((r) => r.id));
  const counts = new Map<string, number>();
  reviews.forEach((r, i) => {
    const o = offers[i]?.find((x) => x.price !== null);
    const derived = priceTier(category, o?.price, o?.currency);
    for (const slug of derived ? [derived] : [...new Set(r.assignments.map((a) => a.categoryTag.slug))]) counts.set(slug, (counts.get(slug) ?? 0) + 1);
  });
  return PRICE_TIERS.filter((t) => counts.has(t.slug)).map((t) => ({ slug: t.slug, name: t.name, count: counts.get(t.slug)! }));
}

export type MatchFacets = Record<TagStep, MatchOption[]>;

/** Reviews in `category` that carry every chosen tag (minus the `drop`ped answers). */
export function matchWhere(category: string, picks: MatchPicks, drop: readonly TagStep[] = []): Prisma.NormalizedReviewWhereInput {
  return {
    categorySlug: category,
    // Products are product reviews; guides and comparisons are shown separately, never matched as products.
    kind: "REVIEW",
    AND: TAG_STEPS.filter((k) => picks[k] && picks[k] !== "any" && !drop.includes(k)).map((k) => ({ assignments: { some: { active: true, tagType: MATCH_TAG[k], categoryTag: { slug: picks[k]! } } } })),
  };
}

/** Facet counts per set of answers, memoized for one render (several steps share a where clause). */
export function facetLoader(category: string) {
  const memo = new Map<string, Promise<MatchFacets>>();
  return (picks: MatchPicks): Promise<MatchFacets> => {
    const chosen = TAG_STEPS.filter((k) => picks[k] && picks[k] !== "any").map((k) => `${k}=${picks[k]}`).join("&");
    let hit = memo.get(chosen);
    if (!hit) {
      hit = Promise.all([facetCounts(matchWhere(category, picks)), tierOptions(category, picks)]).then(([f, tier]) => ({ intent: f.intent.filter((o) => USAGE_INTENTS.has(o.slug)), platform: f.platform, tier }));
      memo.set(chosen, hit);
    }
    return hit;
  };
}

/** The first unanswered step, or null when every question is answered. */
export function currentStep(picks: MatchPicks): MatchStep | null {
  if (!picks.category) return "category";
  return TAG_STEPS.find((k) => !picks[k]) ?? null;
}

/**
 * Answers `picks` and then skips every following step that has no options (no data for it): those
 * become "any". "any" adds no condition, so the facets of `picks` decide every skipped step.
 */
export async function advance(picks: MatchPicks, facets: (p: MatchPicks) => Promise<MatchFacets>): Promise<MatchPicks> {
  if (!picks.category) return picks;
  const next: MatchPicks = { category: picks.category };
  for (const k of TAG_STEPS) {
    if (picks[k]) next[k] = picks[k];
    else break;
  }
  const step = currentStep(next);
  if (!step || step === "category") return next;
  const f = await facets(next);
  for (const k of TAG_STEPS.slice(TAG_STEPS.indexOf(step))) {
    if (f[k].length) break;
    next[k] = "any";
  }
  return next;
}
