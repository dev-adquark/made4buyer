import { db } from "@/lib/db";
import { compareGroupOf, compareSelect, selectComparable, toCompareCandidate, type CompareCandidate } from "./compare";
import { LATEST_FIRST } from "./queries";

/** The comparison facts of these published reviews, in the order the ids were given. */
export async function compareCandidates(ids: string[]): Promise<CompareCandidate[]> {
  if (!ids.length) return [];
  const rows = await db.normalizedReview.findMany({ where: { id: { in: ids }, status: "PUBLISHED" }, select: compareSelect });
  const byId = new Map(rows.map((r) => [r.id, toCompareCandidate(r)]));
  return ids.flatMap((id) => byId.get(id) ?? []);
}

/**
 * The ids a review's compare link carries: itself, then up to two other products of its type
 * (the preferred ids first, then the newest published ones). Empty when there is nothing to compare
 * it with, so no link is offered.
 */
export async function comparisonFor(reviewId: string, preferred: string[] = []): Promise<string[]> {
  const near = await compareCandidates([reviewId, ...preferred]);
  const own = near.find((c) => c.id === reviewId);
  if (!own || !compareGroupOf(own)) return [];
  let { accepted } = selectComparable([own, ...near.filter((c) => c !== own)]);
  if (accepted.length < 3) {
    const rows = await db.normalizedReview.findMany({ where: { status: "PUBLISHED", kind: "REVIEW", categorySlug: own.categorySlug }, orderBy: LATEST_FIRST, take: 240, select: compareSelect });
    accepted = selectComparable([...accepted, ...rows.map(toCompareCandidate)]).accepted;
  }
  return accepted.length >= 2 ? accepted.map((a) => a.id) : [];
}
