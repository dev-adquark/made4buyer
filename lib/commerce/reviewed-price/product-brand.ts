import { REVIEWED_LINK } from "@/lib/commerce/reviewed-identity";
import { db } from "@/lib/db";
import { brandKey } from "@/lib/products/page-extract";
import { reviewedEntity, type SeedRow } from "./mapping";

/**
 * The Owner list's brand for a reviewed product that has none at all. It is stored in the product's
 * own field (ProductEntity.brand, which has no separate override): reprocessing only ever fills an
 * empty one (lib/entities/resolve.ts), so it stays until an admin changes it. Never set over an
 * existing brand or an editor's decision, and only when the review itself names that brand.
 * For an official-image row (a picture only, never a price) an empty brand decision ("not
 * applicable", or a brand cleared) does not block: the Owner list names the maker. A different brand
 * an editor entered still wins.
 */

const plain = (v: string) => v.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "").replace(/\s+/g, " ").trim();

/** Whether `text` contains `brand` as a whole word (or whole words): "Ring" is not in "Spring". */
export function namesBrand(text: string, brand: string): boolean {
  const word = plain(brand);
  if (!brandKey(brand) || !word) return false;
  return new RegExp(`(?<![\\p{L}\\p{N}])${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "u").test(plain(text));
}

export type ProductBrandFill = { product: string; brand: string; evidence: string };

/** By product id: what the list's rows may set. Database reads only. */
export async function missingProductBrands(rows: SeedRow[]): Promise<Map<string, ProductBrandFill>> {
  const out = new Map<string, ProductBrandFill>();
  for (const row of rows) {
    if (row.error || !row.brand) continue;
    const brand = row.brand.slice(0, 80);
    const entity = await reviewedEntity(row.ref);
    if (!entity || entity.brand?.trim() || out.has(entity.id)) continue;
    const reviews = await db.contentEntity.findMany({ where: { productEntityId: entity.id, ...REVIEWED_LINK }, select: { review: { select: { productName: true, canonicalTitle: true, entities: { select: { overrides: true } } } } } });
    const evidence = reviews.flatMap((r) => [r.review.productName, r.review.canonicalTitle]).find((x) => namesBrand(x, brand));
    if (!evidence) continue;
    // An editor who gave the article another brand, or said it has none, wins.
    const overruled = reviews.some((r) => {
      const o = (r.review.entities?.overrides as { brand?: { value?: unknown } } | null | undefined)?.brand;
      if (!o) return false;
      const said = brandKey(String(o.value ?? ""));
      return said ? said !== brandKey(brand) : !row.officialImage;
    });
    // So does one who changed or cleared the brand on the product itself.
    const edits = await db.auditLog.findMany({ where: { action: "product.entity.update", entityType: "product_entity", entityId: entity.id }, select: { before: true, after: true } });
    const brandOf = (v: unknown) => (v as { brand?: string | null } | null)?.brand ?? null;
    const changed = edits.filter((e) => brandOf(e.before) !== brandOf(e.after));
    const editorDecided = row.officialImage ? changed.some((e) => brandKey(brandOf(e.after)) && brandKey(brandOf(e.after)) !== brandKey(brand)) : changed.length > 0;
    if (overruled || editorDecided) continue;
    out.set(entity.id, { product: entity.name, brand, evidence });
  }
  return out;
}
