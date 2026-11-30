import { db } from "@/lib/db";
import { specsFromPairs } from "./specs";
import type { Fact } from "./types";

/**
 * Stores spec facts with how they were read (database only: the free reviewed-price check imports
 * this, so it must never import anything that can call a paid API).
 */
export async function saveSpecFacts(entityId: string, facts: Array<Fact & { method: string }>): Promise<void> {
  for (const { method, field, source, ...f } of facts) {
    const sourceKey = (f.sourceUrl ?? f.sourceName).slice(0, 500);
    const data = { value: f.value as string, unit: f.unit ?? null, sourceName: f.sourceName, sourceUrl: f.sourceUrl, observedAt: f.observedAt, matchBasis: f.matchBasis, extractionMethod: method };
    const key = { productEntityId: entityId, field, source, sourceKey };
    await db.productFact.upsert({ where: { productEntityId_field_source_sourceKey: key }, create: { ...key, ...data }, update: data });
  }
}

/** Removes specs read from this page earlier that it no longer states unambiguously. */
export async function dropSpecFacts(entityId: string, sourceUrl: string, keep: string[]): Promise<void> {
  await db.productFact.deleteMany({ where: { productEntityId: entityId, sourceKey: sourceUrl.slice(0, 500), extractionMethod: { startsWith: "spec:" }, field: { notIn: keep } } });
}

/** Name/value specs stored with this product's matched source pages (the brand's own domain counts as the maker). */
export async function storedSpecFacts(entityId: string): Promise<Array<Fact & { method: string }>> {
  const rows = await db.commerceProduct.findMany({ where: { productEntityId: entityId, identityStatus: "MATCHED" }, select: { canonicalUrl: true, data: true, observedAt: true, brand: { select: { name: true, officialDomain: true } } } });
  return rows.flatMap((r) => {
    const specs = (r.data as { specs?: Array<{ name?: unknown; value?: unknown }> } | null)?.specs;
    if (!Array.isArray(specs)) return [];
    const pairs = specs.flatMap((s) => (typeof s?.name === "string" && typeof s.value === "string" ? [{ name: s.name, value: s.value }] : []));
    const url = r.canonicalUrl.split("#")[0];
    const host = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
    const domain = (r.brand?.officialDomain ?? "").toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/^www\./, "");
    const official = Boolean(domain) && (host === domain || host.endsWith(`.${domain}`));
    return specsFromPairs(pairs).specs.map((s) => ({ field: s.field, value: s.value, unit: null, source: official ? ("MANUFACTURER" as const) : ("RETAILER" as const), sourceName: official ? r.brand!.name : host, sourceUrl: url, observedAt: r.observedAt, matchBasis: "brand+name", method: s.method }));
  });
}
