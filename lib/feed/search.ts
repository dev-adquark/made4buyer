/** Matching and ranking of stored feed rows. No outside calls: the data API uses it too. */
import type { Prisma } from "@prisma/client";
import { dedupeBy, inferTypes, nameSellerKey, rankItems, termVariants, typeNames, type ParsedQuery } from "@/lib/public/rank";

export const textOf = (value: string) => ({ contains: value, mode: "insensitive" as const });

/**
 * Which stored rows can match a query: each term in the title or brand, or, for the words naming a
 * product type, in the category or as another name of that type in the title ("MacBook" for
 * "laptop"). Ranking then keeps only rows that are that type.
 */
export function feedSearchWhere(q: ParsedQuery): Prisma.FeedProductWhereInput[] {
  const { type } = q;
  return q.terms.map((t) => ({
    OR: [
      ...termVariants(t).flatMap((v) => [{ title: textOf(v) }, { brand: textOf(v) }, ...(type?.terms.includes(t) ? [{ category: textOf(v) }, { categorySlug: { in: type.targets.map((x) => x.category) } }] : [])]),
      ...(type?.terms.includes(t) ? typeNames(type).filter((n) => n !== t).map((n) => ({ title: textOf(n) })) : []),
    ],
  }));
}

type RankableFeedRow = { title: string; brand: string | null; store: string; category: string | null; categorySlug: string | null };

/** Stored feed rows that match every term, ranked (lib/public/rank.ts), one per product and seller. */
export function rankFeedRows<T extends RankableFeedRow>(q: ParsedQuery, rows: readonly T[]): T[] {
  const ranked = rankItems(q, rows, (r) => ({ name: r.title, brand: r.brand, types: inferTypes(r.title, r.categorySlug, r.category, r.brand) })).main;
  return dedupeBy(ranked, (r) => nameSellerKey(r.title, r.store));
}

/** How many candidate rows are ranked for one query. */
export const FEED_CANDIDATES = 1000;
