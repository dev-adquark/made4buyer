import { filed } from "@/lib/taxonomy/definitions";
import { cache } from "react";
import { db } from "@/lib/db";
import { shownKind } from "./content-kind";

/**
 * The one count of published content by (category, kind). Every public surface
 * reads it, so a number is the same everywhere and "reviews" always means kind REVIEW only
 * (guides = BUYING_GUIDE + AI_GUIDE + round-ups stored as reviews, lib/public/content-kind.ts;
 * total = every published item of any kind).
 */

export type KindCounts = { reviews: number; comparisons: number; guides: number; total: number };

const empty = (): KindCounts => ({ reviews: 0, comparisons: 0, guides: 0, total: 0 });

const keyOf = (kind: string) => (kind === "REVIEW" ? "reviews" : kind === "COMPARISON" ? "comparisons" : "guides");

/** The public kinds of any listed set of stored rows (each row counting once, or `_count._all` times). */
export function tally(rows: ReadonlyArray<{ kind: string; canonicalTitle: string; _count?: { _all: number } }>): KindCounts {
  const c = empty();
  for (const row of rows) {
    const n = row._count?._all ?? 1;
    c[keyOf(shownKind(row))] += n;
    c.total += n;
  }
  return c;
}

/**
 * How a mixed total is written, so it can never be read as a review count:
 * "36 reviews + 10 comparisons + 9 articles = 55 items" (a single kind: "7 reviews"; nothing: "0 items").
 */
export function breakdown(c: KindCounts): string {
  const parts = ([[c.reviews, "review"], [c.comparisons, "comparison"], [c.guides, "article"]] as const).filter(([n]) => n).map(([n, one]) => plural(n, one));
  return parts.length > 1 ? `${parts.join(" + ")} = ${plural(c.total, "item")}` : (parts[0] ?? "0 items");
}

/** Counts per category slug, plus `all` (which also includes content without a category). Cached per request. */
export const publishedCounts = cache(async () => {
  const rows = await db.normalizedReview.groupBy({ by: ["categorySlug", "kind", "canonicalTitle", "productName", "brand"], where: { status: "PUBLISHED" }, _count: { _all: true } });
  const byCategory = new Map<string, KindCounts>();
  const all = empty();
  for (const row of rows) {
    // A misfiled row still counts overall, never under the category its name rules out.
    const r = filed(row);
    const key = keyOf(shownKind(r));
    const targets = [all];
    if (r.categorySlug) {
      if (!byCategory.has(r.categorySlug)) byCategory.set(r.categorySlug, empty());
      targets.push(byCategory.get(r.categorySlug)!);
    }
    for (const t of targets) {
      t[key] += r._count._all;
      t.total += r._count._all;
    }
  }
  return { all, of: (slug: string): KindCounts => ({ ...(byCategory.get(slug) ?? empty()) }) };
});

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The comparisons and guides beside the reviews, e.g. ", 1 comparison, 2 articles" (guides are publicly named articles) ("" when there are none). */
export function otherKinds(c: KindCounts): string {
  return `${c.comparisons ? `, ${plural(c.comparisons, "comparison")}` : ""}${c.guides ? `, ${plural(c.guides, "article")}` : ""}`;
}

/** "7 reviews", "0 reviews, 2 articles": reviews are always stated and never include other kinds. */
export function countSummary(c: KindCounts): string {
  return `${plural(c.reviews, "review")}${otherKinds(c)}`;
}
