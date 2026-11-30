import { asShown, kindsWhere } from "./content-kind";
import { categoryIs } from "./filed";
import { db } from "@/lib/db";
import { shownIntentTags, shownPlatformTags } from "@/lib/taxonomy/definitions";
import { freshOffersForReviews, type PublicOffer } from "@/lib/public/offers";
import { cardSelect, LATEST_FIRST, type ReviewCard } from "@/lib/public/queries";
import type { MatchPicks } from "@/lib/public/listing-routes";
import { MATCH_TAG, priceTier, TAG_STEPS, TIER_ORDER, type TagStep } from "./match";

/**
 * Find my match: the matching engine. It ranks the published product reviews of the chosen
 * category by how well they fit the answers, using only what the site actually holds for each
 * product: the tags its review carries (use, platform, price tier), its checked price (when a fresh
 * offer exists), its rating (only where the site may show one), how recent the review is.
 *
 * For every answered question a product is, honestly:
 *   - a MATCH:    its review is tagged with the answer (budget: its checked price falls in that tier);
 *   - UNKNOWN:    the review says nothing on that question (not a mismatch, shown as "not stated");
 *   - a CONFLICT: the review is tagged with something else on that question (budget: priced in another tier).
 *
 * Bands: "best" = every answer matches; "close" = nothing conflicts, some answers are not stated;
 * "stretch" = exactly one answer conflicts (listed only to fill up to a few results, and says which).
 * Two or more conflicts are never listed. Within a band: higher score first, then newest review.
 * No answer is ever invented, and a product never appears from another category.
 */

export type Fit = "match" | "unknown" | "conflict";
export type MatchReason = { step: TagStep; answer: string; fit: Fit; detail: string };
export type MatchBand = "best" | "close" | "stretch";
export type MatchedProduct = {
  review: ReviewCard;
  band: MatchBand;
  score: number;
  reasons: MatchReason[];
  offer: PublicOffer | null;
  rating: { value: number; scale: number } | null;
};
export type MatchOutcome = {
  products: MatchedProduct[];
  /** Guides and comparisons in the category (never ranked as products). */
  related: ReviewCard[];
  /** Products with no conflicting answer (best + close), before the display limit. */
  fitting: number;
  answered: TagStep[];
};

const MIN_CONFIDENCE = 0.4;
const WEIGHT: Record<TagStep, number> = { intent: 30, platform: 25, tier: 25 };
const UNKNOWN_VALUE = 0.45;
const FIT_POINTS = 70;
const MIN_LISTED = 3;
const MAX_LISTED = 6;

type TagRow = { slug: string; name: string; confidence: number };

const money = (n: number, c: string) => {
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency: c }).format(n);
  } catch {
    return `${n} ${c}`;
  }
};

function assess(step: TagStep, pick: { slug: string; name: string }, tags: TagRow[], ctx: { categorySlug: string; offer: PublicOffer | null }): { fit: Fit; value: number; detail: string } {
  if (step === "tier" && TIER_ORDER.includes(pick.slug as (typeof TIER_ORDER)[number])) {
    const tier = priceTier(ctx.categorySlug, ctx.offer?.price, ctx.offer?.currency);
    if (tier && ctx.offer?.price && ctx.offer.currency) {
      const label = `${money(ctx.offer.price, ctx.offer.currency)} at ${ctx.offer.seller}`;
      return tier === pick.slug ? { fit: "match", value: 1, detail: `checked price ${label} is ${pick.name.toLowerCase()} for this category` } : { fit: "conflict", value: 0, detail: `checked price ${label} is ${tier.replace("-", " ")}, not ${pick.name.toLowerCase()}` };
    }
  }
  const mine = tags.filter((t) => t.confidence >= MIN_CONFIDENCE);
  const hit = mine.find((t) => t.slug === pick.slug);
  if (hit) return { fit: "match", value: Math.min(1, 0.7 + hit.confidence * 0.3), detail: "tagged in our review" };
  if (!mine.length) return { fit: "unknown", value: UNKNOWN_VALUE, detail: step === "tier" ? "no checked price to place it" : "our review doesn’t say" };
  return { fit: "conflict", value: 0, detail: `our review tags it ${mine.map((t) => t.name).slice(0, 2).join(" / ")}` };
}

/** The ranked matches for a category and the answers so far. */
export async function findMatches(categorySlug: string, picks: MatchPicks, opts: { take?: number; now?: number } = {}): Promise<MatchOutcome> {
  const take = Math.min(opts.take ?? MAX_LISTED * 2, 24);
  const now = opts.now ?? Date.now();
  const answered = TAG_STEPS.filter((k) => picks[k] && picks[k] !== "any");
  const pickRows = answered.length ? await db.categoryTag.findMany({ where: { OR: answered.map((k) => ({ type: MATCH_TAG[k], slug: picks[k]! })) }, select: { type: true, slug: true, name: true } }) : [];
  const pickOf = (k: TagStep) => pickRows.find((t) => t.type === MATCH_TAG[k] && t.slug === picks[k]);
  const validAnswered = answered.filter((k) => pickOf(k));

  const [reviews, related] = await Promise.all([
    db.normalizedReview.findMany({
      where: { status: "PUBLISHED", ...categoryIs(categorySlug), AND: [await kindsWhere(["REVIEW"])] },
      orderBy: LATEST_FIRST,
      take: 300,
      select: {
        ...cardSelect,
        contentRewritten: true,
        entities: { select: { source: true, rating: true, ratingScale: true, platform: true, confidences: true, overrides: true } },
        assignments: { where: { active: true, tagType: { in: ["INTENT", "PLATFORM", "PRICE_TIER"] } }, select: { tagType: true, confidence: true, isOverride: true, source: true, reviewState: true, categoryTag: { select: { slug: true, name: true } } } },
      },
    }),
    kindsWhere(["COMPARISON", "BUYING_GUIDE", "AI_GUIDE"]).then(async (other) => (await db.normalizedReview.findMany({ where: { status: "PUBLISHED", ...categoryIs(categorySlug), AND: [other] }, orderBy: LATEST_FIRST, take: 3, select: cardSelect })).map(asShown)),
  ]);
  const offers = await freshOffersForReviews(reviews.map((r) => r.id), now);

  const scored: MatchedProduct[] = reviews.map((r, i) => {
    const offer = offers[i]?.find((o) => o.price !== null) ?? null;
    const reasons: MatchReason[] = [];
    let fitSum = 0;
    let weightSum = 0;
    for (const k of validAnswered) {
      const pick = pickOf(k)!;
      const own = r.assignments.filter((a) => a.tagType === MATCH_TAG[k]);
      const shown = k === "platform" ? shownPlatformTags(categorySlug, own, { title: r.canonicalTitle, productName: r.productName, entities: r.entities }) : k === "intent" ? shownIntentTags(categorySlug, own, { title: r.canonicalTitle, productName: r.productName, summary: r.summary }) : own;
      const tags = shown.map((a) => ({ slug: a.categoryTag.slug, name: a.categoryTag.name, confidence: a.confidence }));
      const a = assess(k, pick, tags, { categorySlug, offer });
      reasons.push({ step: k, answer: pick.name, fit: a.fit, detail: a.detail });
      fitSum += WEIGHT[k] * a.value;
      weightSum += WEIGHT[k];
    }
    const fitPoints = weightSum ? (FIT_POINTS * fitSum) / weightSum : 0;
    const e = r.entities;
    const rating = !r.contentRewritten && e?.rating != null && e.ratingScale ? { value: e.rating, scale: e.ratingScale } : null;
    const ageMonths = (now - (r.sourcePublishedAt ?? r.publishedAt ?? new Date(0)).getTime()) / (30 * 86_400_000);
    const quality = 4 + (rating ? Math.min(1, rating.value / rating.scale) * 12 : 6) + (ageMonths <= 6 ? 8 : ageMonths <= 18 ? 5 : 2) + (offer ? 6 : 0);
    const conflicts = reasons.filter((x) => x.fit === "conflict").length;
    const unknowns = reasons.filter((x) => x.fit === "unknown").length;
    const band: MatchBand = conflicts ? "stretch" : unknowns ? "close" : "best";
    return { review: r, band, score: Math.round((fitPoints + quality) * 10) / 10, reasons, offer, rating };
  });

  const order = (a: MatchedProduct, b: MatchedProduct) => b.score - a.score || (b.review.publishedAt?.getTime() ?? 0) - (a.review.publishedAt?.getTime() ?? 0);
  const rank = { best: 0, close: 1, stretch: 2 } as const;
  const fittingList = scored.filter((p) => p.band !== "stretch").sort((a, b) => rank[a.band] - rank[b.band] || order(a, b));
  // A single conflicting answer may fill the list up to a few results; two or more never do.
  const stretch = scored.filter((p) => p.band === "stretch" && p.reasons.filter((x) => x.fit === "conflict").length === 1).sort(order);
  const listed = [...fittingList, ...(fittingList.length < MIN_LISTED ? stretch.slice(0, MAX_LISTED - fittingList.length) : [])].slice(0, take);
  return { products: listed, related, fitting: fittingList.length, answered: validAnswered };
}
