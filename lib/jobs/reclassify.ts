import { db } from "@/lib/db";
import { log } from "@/lib/log";
import { processReview } from "@/lib/pipeline/process";
import { persistPageRenderModel } from "@/lib/pipeline/render-model";
import { revalidateReviewPaths } from "@/lib/pipeline/revalidate-paths";
import { fillHeldSpecs } from "@/lib/products/enrich";
import { carriedFeed, carriedProduct } from "@/lib/public/filed";
import { COMPUTER_CATEGORIES } from "@/lib/taxonomy/definitions";

/**
 * reclassify-content: re-runs entity extraction, content-kind detection, product linking and
 * taxonomy for existing content after the taxonomy or entity rules change. Publish state is
 * never changed (QA only moves NEEDS_REVIEW ↔ QUEUED); live pages are rebuilt. Idempotent.
 */
export async function runReclassify(trigger: string, opts: { limit?: number } = {}) {
  const reviews = await db.normalizedReview.findMany({
    where: { status: { in: ["PUBLISHED", "QUEUED", "NEEDS_REVIEW"] } },
    orderBy: { updatedAt: "asc" },
    take: opts.limit ?? 100,
    select: { id: true, slug: true, kind: true, categorySlug: true, brandSlug: true, status: true },
  });
  const changes: Array<{ slug: string; kind: string; category: string | null; products: number }> = [];
  let failed = 0;
  for (const r of reviews) {
    try {
      await processReview(r.id, { from: "ENTITY_EXTRACTION", skipImage: true });
      // Specs the stored text states, now that the product and its category are settled.
      const primary = await db.contentEntity.findFirst({ where: { normalizedReviewId: r.id, role: "PRIMARY" }, select: { productEntityId: true } });
      if (primary && r.status === "PUBLISHED") {
        await fillHeldSpecs(primary.productEntityId);
        await persistPageRenderModel(r.id);
      }
      const after = await db.normalizedReview.findUniqueOrThrow({ where: { id: r.id }, select: { slug: true, kind: true, categorySlug: true, brandSlug: true, _count: { select: { contentEntities: true } } } });
      if (after.kind !== r.kind || after.categorySlug !== r.categorySlug) changes.push({ slug: r.slug, kind: after.kind, category: after.categorySlug, products: after._count.contentEntities });
      if (r.status === "PUBLISHED") {
        revalidateReviewPaths(after);
        // The old category page drops the item too.
        if (r.categorySlug && r.categorySlug !== after.categorySlug) revalidateReviewPaths({ slug: r.slug, categorySlug: r.categorySlug });
      }
    } catch (error) {
      failed++;
      log.error("reclassify failed", { reviewId: r.id, error: String(error) });
    }
  }
  // Stored products and feed rows the review loop never reaches (mentioned, compared, orphaned, synced).
  const computers = { categorySlug: { in: [...COMPUTER_CATEGORIES] } };
  // A filing an editor changed is theirs to keep (as in the taxonomy stage).
  const edits = await db.auditLog.findMany({ where: { action: "product.entity.update" }, select: { entityId: true, before: true, after: true } });
  const filing = (v: unknown) => `${(v as { categorySlug?: string } | null)?.categorySlug}/${(v as { subcategorySlug?: string } | null)?.subcategorySlug}`;
  const editorFiled = edits.flatMap((e) => (e.entityId && filing(e.before) !== filing(e.after) ? [e.entityId] : []));
  await db.productEntity.updateMany({ where: { ...computers, id: { notIn: editorFiled }, OR: carriedProduct() }, data: { categorySlug: null, subcategorySlug: null } });
  await db.feedProduct.updateMany({ where: { ...computers, OR: carriedFeed() }, data: { categorySlug: null } });
  return { status: "OK", trigger, checked: reviews.length, changed: changes.length, failed, changes };
}
