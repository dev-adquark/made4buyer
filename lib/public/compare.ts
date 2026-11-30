/**
 * What may be compared (pure; no I/O): published product reviews that name a product, one per
 * product, all of the same comparison group (lib/taxonomy/spec-schema.ts). Guides, articles and
 * comparisons are never compared, nor are products whose type cannot be told.
 */
import { detectContentKind } from "@/lib/entities/resolve";
import { headlineSubcategory } from "@/lib/taxonomy/classify";
import { filed } from "@/lib/taxonomy/definitions";
import type { Prisma } from "@prisma/client";
import { comparisonGroup } from "@/lib/taxonomy/spec-schema";

/** The columns the rule needs. */
export const compareSelect = {
  id: true,
  kind: true,
  categorySlug: true,
  subcategorySlug: true,
  productName: true,
  canonicalTitle: true,
  brand: true,
  contentEntities: { where: { role: "PRIMARY" }, orderBy: { position: "asc" }, take: 1, select: { productEntityId: true } },
} satisfies Prisma.NormalizedReviewSelect;

export type CompareCandidate = { id: string; kind: string; categorySlug: string | null; subcategorySlug: string | null; productId: string | null; title?: string };

type TypedRow = { categorySlug: string | null; subcategorySlug: string | null; productName: string; canonicalTitle: string; brand?: string | null };

/**
 * A stored row as the comparison reads it: publicly filed, and, when it has no subcategory, the one
 * its own name states (never for phones, where a brand word also names accessories, nor a
 * "pillow top", which is a mattress).
 */
export function typed<T extends TypedRow>(row: T): T {
  const r = filed(row);
  if (!r.categorySlug || r.subcategorySlug || r.categorySlug === "phones" || /pillow[ -]?top/i.test(r.productName)) return r;
  return { ...r, subcategorySlug: headlineSubcategory(r.categorySlug, r.productName, r.canonicalTitle) };
}

export function toCompareCandidate(row: TypedRow & { id: string; kind: string; contentEntities: Array<{ productEntityId: string }> }): CompareCandidate {
  const r = typed(row);
  return { id: r.id, kind: r.kind, categorySlug: r.categorySlug, subcategorySlug: r.subcategorySlug, productId: r.contentEntities[0]?.productEntityId ?? null, title: r.canonicalTitle };
}

/** A single product's review: a stored review whose headline is a round-up or a comparison is not one. */
const isReview = (c: CompareCandidate) => c.kind === "REVIEW" && (!c.title || detectContentKind(c.title).kind === "REVIEW");

/** The comparison group of a candidate that may be compared; null when it may not. */
export function compareGroupOf(c: CompareCandidate): string | null {
  return isReview(c) && c.productId ? comparisonGroup(c.categorySlug, c.subcategorySlug) : null;
}

export type RejectReason = "NOT_A_REVIEW" | "NO_PRODUCT" | "UNKNOWN_TYPE" | "OTHER_TYPE" | "SAME_PRODUCT";

/** In the given order: the first comparable candidate sets the group. */
export function selectComparable(candidates: readonly CompareCandidate[], max = 3) {
  const accepted: CompareCandidate[] = [];
  const rejected: Array<{ id: string; reason: RejectReason }> = [];
  let group: string | null = null;
  for (const c of candidates) {
    const own = compareGroupOf(c);
    const reason: RejectReason | null = !isReview(c) ? "NOT_A_REVIEW" : !c.productId ? "NO_PRODUCT" : !own ? "UNKNOWN_TYPE" : group && own !== group ? "OTHER_TYPE" : accepted.some((a) => a.productId === c.productId) ? "SAME_PRODUCT" : null;
    if (reason) rejected.push({ id: c.id, reason });
    else if (accepted.length < max) {
      group = own;
      accepted.push(c);
    }
  }
  return { accepted, rejected, group };
}

/** For a "compare these" link: the ids of the first group (in order) with at least two products; else none. */
export function comparableSet(candidates: readonly CompareCandidate[], max = 3): string[] {
  for (const [i, c] of candidates.entries()) {
    if (!compareGroupOf(c)) continue;
    const { accepted } = selectComparable(candidates.slice(i), max);
    if (accepted.length >= 2) return accepted.map((a) => a.id);
  }
  return [];
}

type Section = { title: string; rows: string[] };

/**
 * The rows a comparison shows. The type's specification rows and the current-price rows always
 * stand (a missing value reads "Unavailable"); other rows no product has a value for are left out.
 */
export function rowsToShow<T extends Section>(sections: readonly T[], facts: ReadonlyArray<Record<string, unknown>>): T[] {
  return sections.map((s) => (s.title === "Specifications" || s.title === "Current price" ? s : { ...s, rows: s.rows.filter((label) => facts.some((f) => f[label])) }));
}
