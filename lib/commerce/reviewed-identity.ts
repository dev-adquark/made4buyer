import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { isVariantToken } from "@/lib/products/facts";
import { normalizeGtin } from "@/lib/products/page-extract";

/** The stored identity of reviewed products (database only), shared by match-reviewed and reviewed-price. */

export type Identity = { name: string; brand: string | null; gtin: string | null; mpn: string | null; model: string | null };
export type ReviewedCandidate = Identity & { id: string };
export const codeKey = (v: string | null) => (v ?? "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]/g, "");
export const gtinKey = (v: string | null) => normalizeGtin(v) ?? "";

/** Variant words and numbers of a name (capacity, size, generation, "Pro" …), without the identifier codes themselves. */
export function variantTokens(name: string, codes: string[]): string {
  const tokens = name.toLowerCase().replace(/(\d)\s+(gb|tb|mm|cm|inch|in|oz|ml|l)\b/g, "$1$2").split(/[^a-z0-9+]+/).filter(Boolean);
  return [...new Set(tokens.filter((t) => isVariantToken(t) && !(/[a-z]/.test(t) && t.length >= 4 && codes.some((c) => c.includes(codeKey(t))))))].sort().join(" ");
}

const AUTHORITY: Record<string, number> = { MANUFACTURER: 0, STRUCTURED_FEED: 1, RETAILER: 2, WIKIDATA: 3, REVIEW_SOURCE: 4, SOVRN: 5, SECONDARY: 6 };
export const REVIEWED_LINK = { role: "PRIMARY", review: { status: "PUBLISHED", kind: "REVIEW" } } satisfies Prisma.ContentEntityWhereInput;

/**
 * Products of published reviews with their stored identifiers (strongest source first). An
 * identifier learned from a name-only match is ignored, as is one the strongest sources disagree on.
 */
export async function reviewedProducts(): Promise<ReviewedCandidate[]> {
  const rows = await db.productEntity.findMany({
    where: { content: { some: REVIEWED_LINK } },
    select: { id: true, name: true, brand: true, facts: { where: { field: { in: ["gtin", "mpn", "model"] } }, select: { field: true, value: true, source: true, matchBasis: true } } },
    orderBy: { id: "asc" },
  });
  return rows.map((r) => {
    const identifier = (field: "gtin" | "mpn" | "model") => {
      const facts = r.facts.filter((f) => f.field === field && typeof f.value === "string" && !f.matchBasis.toLowerCase().includes("name"));
      const best = Math.min(...facts.map((f) => AUTHORITY[f.source] ?? 9));
      const values = facts.filter((f) => (AUTHORITY[f.source] ?? 9) === best).map((f) => f.value as string);
      return new Set(values.map(field === "gtin" ? gtinKey : codeKey)).size === 1 ? values[0] : null;
    };
    return { id: r.id, name: r.name, brand: r.brand, gtin: identifier("gtin"), mpn: identifier("mpn"), model: identifier("model") };
  });
}
