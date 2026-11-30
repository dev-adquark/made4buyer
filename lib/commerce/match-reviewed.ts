import { db } from "@/lib/db";
import { log } from "@/lib/log";
import { brandKey, sameProduct } from "@/lib/products/page-extract";
import { freshOfferWhere } from "@/lib/public/offers";
import { commerceAudit } from "./audit";
import { revalidateCommerce } from "./revalidate";
import { onDomain } from "./urls";
import { recordIdentityDecision } from "./verification-events";
import { codeKey, gtinKey, reviewedProducts, variantTokens, type Identity, type ReviewedCandidate } from "./reviewed-identity";

export type { ReviewedCandidate };

/**
 * Attaches stored, still unlinked CommerceProducts to the product of a published review that was
 * created after the page was crawled (matching otherwise runs only while a crawl is processed).
 * Database only: no page is fetched and no API is called. Accepted only on an exact identifier
 * (GTIN, or brand + MPN / model number) with exactly one candidate and nothing contradicting it;
 * a name match alone is reported as "needs review" and never attached.
 */

export type ReviewedDecision =
  | { status: "MATCHED"; entityId: string; basis: "gtin" | "mpn" | "model"; reason: string }
  | { status: "NEEDS_REVIEW"; entityIds: string[]; reason: string }
  | { status: "NO_MATCH" };

/** Pure decision for one commerce product against the reviewed products. */
export function decideReviewedMatch(product: Identity, candidates: ReviewedCandidate[]): ReviewedDecision {
  const accepted: Array<{ c: ReviewedCandidate; basis: "gtin" | "mpn" | "model" }> = [];
  const doubts: Array<{ id: string; reason: string }> = [];
  const brand = brandKey(product.brand);
  for (const c of candidates) {
    const fields = (["gtin", "mpn", "model"] as const).map((field) => {
      const key = field === "gtin" ? gtinKey : codeKey;
      const a = key(c[field]);
      const b = key(product[field]);
      return { field, both: Boolean(a && b), equal: Boolean(a) && a === b };
    });
    const hit = fields.find((f) => f.equal)?.field;
    const sameBrand = Boolean(brand) && brand === brandKey(c.brand);
    const brandConflict = Boolean(brand) && Boolean(brandKey(c.brand)) && !sameBrand;
    if (!hit) {
      // Name only (identifiers left out on purpose): worth a person's look, never attached.
      if (!fields.some((f) => f.both) && sameBrand && sameProduct({ name: c.name, brand: c.brand }, { url: "", name: product.name, brand: product.brand ?? undefined, extractedFrom: [] }).match) {
        doubts.push({ id: c.id, reason: `only the brand and name match "${c.name}"; no shared identifier` });
      }
      continue;
    }
    const conflicts = fields.filter((f) => f.both && !f.equal).map((f) => f.field);
    if (brandConflict) doubts.push({ id: c.id, reason: `${hit.toUpperCase()} matches "${c.name}" but the brands differ ("${c.brand}" vs "${product.brand}")` });
    else if (conflicts.length) doubts.push({ id: c.id, reason: `${hit.toUpperCase()} matches "${c.name}" but ${conflicts.join(" and ").toUpperCase()} conflicts` });
    else if (hit !== "gtin" && !sameBrand) doubts.push({ id: c.id, reason: `${hit.toUpperCase()} matches "${c.name}" but the brand is not confirmed on both sides` });
    else {
      const codes = [codeKey(product.mpn), codeKey(product.model)].filter(Boolean);
      // A GTIN names one variant; an MPN or model number can be shared by several.
      if (hit !== "gtin" && variantTokens(c.name, codes) !== variantTokens(product.name, codes)) doubts.push({ id: c.id, reason: `${hit.toUpperCase()} matches "${c.name}" but the names state different variants ("${product.name}")` });
      else accepted.push({ c, basis: hit });
    }
  }
  if (accepted.length === 1 && !doubts.some((d) => !d.reason.startsWith("only the brand"))) {
    const { c, basis } = accepted[0];
    return { status: "MATCHED", entityId: c.id, basis, reason: `${basis === "gtin" ? "GTIN" : `brand and ${basis.toUpperCase()}`} "${product[basis]}" matches exactly one reviewed product ("${c.name}")` };
  }
  if (accepted.length) {
    const ids = [...accepted.map((a) => a.c.id), ...doubts.map((d) => d.id)];
    return { status: "NEEDS_REVIEW", entityIds: ids, reason: `ambiguous: ${ids.length} reviewed products share an identifier` };
  }
  return doubts.length ? { status: "NEEDS_REVIEW", entityIds: doubts.map((d) => d.id), reason: doubts.map((d) => d.reason).join("; ").slice(0, 1000) } : { status: "NO_MATCH" };
}

/** Reviewed products by what their stored offers allow today: a current price, only older ones, or none. */
async function offerCoverage(ids: string[], now: number) {
  const where = { product: { productEntityId: { in: ids } } };
  const select = { product: { select: { productEntityId: true } } };
  const [any, current] = await Promise.all([db.commerceOffer.findMany({ where, select }), db.commerceOffer.findMany({ where: { ...where, ...freshOfferWhere(now), price: { gt: 0 } }, select })]);
  const fresh = new Set(current.map((o) => o.product.productEntityId));
  const withOffer = new Set(any.map((o) => o.product.productEntityId));
  return { reviewed: ids.length, fresh: fresh.size, stale: withOffer.size - fresh.size, none: ids.length - withOffer.size };
}

const REPORT_LIMIT = 50;

/** `apply: false` (the default job) only reports; `apply: true` writes the exact matches. Idempotent. */
export async function runMatchReviewedProducts(trigger: string, opts: { apply?: boolean; now?: Date } = {}) {
  const now = opts.now ?? new Date();
  const candidates = await reviewedProducts();
  const products = await db.commerceProduct.findMany({
    where: { productEntityId: null },
    select: { id: true, name: true, gtin: true, mpn: true, model: true, canonicalUrl: true, data: true, identityStatus: true, brand: { select: { name: true, officialDomain: true } } },
    orderBy: { id: "asc" },
  });
  const matches: Array<{ commerceProductId: string; name: string; url: string; productEntityId: string; basis: string; reason: string }> = [];
  const needsReview: Array<{ commerceProductId: string; name: string; url: string; candidates: string[]; reason: string }> = [];
  let attached = 0;
  for (const p of products) {
    const stated = (p.data as { product?: { brand?: unknown } } | null)?.product?.brand;
    // The page's stated brand; a page on the brand's own official domain is that brand's product.
    const brand = typeof stated === "string" && stated.trim() ? stated : p.brand && onDomain(p.canonicalUrl, p.brand.officialDomain) ? p.brand.name : null;
    const d = decideReviewedMatch({ name: p.name, brand, gtin: p.gtin, mpn: p.mpn, model: p.model }, candidates);
    if (d.status === "NEEDS_REVIEW") needsReview.push({ commerceProductId: p.id, name: p.name, url: p.canonicalUrl, candidates: d.entityIds, reason: d.reason });
    if (d.status !== "MATCHED") continue;
    matches.push({ commerceProductId: p.id, name: p.name, url: p.canonicalUrl, productEntityId: d.entityId, basis: d.basis, reason: d.reason });
    if (!opts.apply) continue;
    const reason = `${d.reason}; stored-product match (${trigger})`.slice(0, 2000);
    const written = await db.$transaction(async (tx) => {
      // Only while still unlinked, so a repeated or concurrent run writes nothing twice.
      const r = await tx.commerceProduct.updateMany({ where: { id: p.id, productEntityId: null }, data: { productEntityId: d.entityId, identityStatus: "MATCHED", identityReason: reason } });
      if (r.count) await tx.commerceMatchLog.create({ data: { commerceProductId: p.id, productEntityId: d.entityId, result: "MATCHED", basis: d.basis, reason } });
      return r.count > 0;
    });
    if (!written) continue;
    attached++;
    await recordIdentityDecision({ commerceProductId: p.id, result: "MATCHED", basis: d.basis, reason, productEntityId: d.entityId, nearEntityId: null, sourceUrl: p.canonicalUrl, at: now });
    await commerceAudit("PRODUCT_UPDATED", "commerce_product", p.id, { before: { identityStatus: p.identityStatus, productEntityId: null }, after: { identityStatus: "MATCHED", productEntityId: d.entityId }, metadata: { url: p.canonicalUrl, reason } });
  }
  if (attached) await revalidateCommerce(matches.map((m) => m.productEntityId));
  const coverage = await offerCoverage(candidates.map((c) => c.id), now.getTime());
  const diagnostic = `${opts.apply ? `Applied: ${attached} attached` : `Dry run, nothing written: ${matches.length} would attach`}; ${needsReview.length} need review; ${products.length} unlinked checked. Reviewed products: ${coverage.reviewed} — ${coverage.fresh} with a current offer, ${coverage.stale} with only stale offers, ${coverage.none} with no offer.`;
  log.info("stored product match", { stage: "COMMERCE", trigger, diagnostic });
  // `reason` is what Admin → Jobs shows beside the last run.
  return { status: "OK", reason: diagnostic, mode: opts.apply ? "APPLY" : "DRY_RUN", checked: products.length, matched: matches.length, attached, needsReviewCount: needsReview.length, coverage, matches: matches.slice(0, REPORT_LIMIT), needsReview: needsReview.slice(0, REPORT_LIMIT) };
}
