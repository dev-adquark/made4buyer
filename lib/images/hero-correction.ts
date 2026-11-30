import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { log } from "@/lib/log";
import { runImageBackfill, type ImageBackfillResult } from "@/lib/jobs/image-backfill";
import { persistPageRenderModel } from "@/lib/pipeline/render-model";
import { revalidateReviewPaths } from "@/lib/pipeline/revalidate-paths";
import { stockPhotoStillRelevant } from "@/lib/pipeline/images";
import { loadSourceContent, runImageStage } from "@/lib/pipeline/stages";
import { NOT_EXACT_REASON } from "./integrity";
import { exactImagesFromProducts } from "./review-exact-image";
import { runOfficialProductUrlSearch, type OfficialUrlSearchResult } from "./official-product-urls";
import { config } from "@/lib/config";
import { commerceEngineOn } from "@/lib/commerce/admin-actions";

/**
 * Hero correction, run first by the enrich-images job. Finds pages whose primary image can be
 * better and re-runs the image stage:
 *  - any stock photo on a single-product page (a REVIEW, or content with a PRIMARY product link):
 *    replaced by a verified photo of the product, else the placeholder;
 *  - any image that is not the brand's own once an exact official / retailer photo is known;
 *  - our placeholder, on every run, and at once when a Commons photo fact for the product arrives;
 *  - an editorial page's stock photo that fails TODAY's topic rule, whenever it was chosen.
 *
 * Idempotent: corrected pages no longer match the query (or match again only after their gate).
 */
export type HeroCorrectionResult = {
  checked: number;
  commons: number;
  neutral: number;
  other: number;
  failed: number;
  items: Array<{ slug: string; from: string; to: string }>;
};

/** When the hero rules last changed: anything checked earlier is re-checked on the next run. */
export const IMAGE_RULES_CHANGED_AT = new Date(process.env.IMAGE_RULES_CHANGED_AT || "2026-10-06T09:45:00Z");

const SINGLE_PRODUCT: Prisma.NormalizedReviewWhereInput = { OR: [{ kind: "REVIEW" }, { contentEntities: { some: { role: "PRIMARY" } } }] };

const HOUR = 3_600_000;

/** Product entities with an identity-matched commerce product whose stored page photos qualify as exact (official / retailer). */
export async function entitiesWithExactImages(): Promise<string[]> {
  // Only products that are some page's PRIMARY product can change a hero.
  const primaries = [...new Set((await db.contentEntity.findMany({ where: { role: "PRIMARY" }, select: { productEntityId: true }, take: 5000 })).map((c) => c.productEntityId))];
  if (!primaries.length) return [];
  const rows = await db.commerceProduct.findMany({
    where: { identityStatus: "MATCHED", productEntityId: { in: primaries } },
    select: { productEntityId: true, canonicalUrl: true, data: true, name: true, identityStatus: true, brand: { select: { officialDomain: true, name: true } } },
    take: 5000,
  });
  return [...new Set(rows.filter((r) => exactImagesFromProducts([r]).length > 0).map((r) => r.productEntityId!))];
}

export async function runHeroCorrection(trigger: string, opts: { limit?: number; now?: number } = {}): Promise<HeroCorrectionResult> {
  const out: HeroCorrectionResult = { checked: 0, commons: 0, neutral: 0, other: 0, failed: 0, items: [] };
  const now = opts.now ?? Date.now();
  const exactEntities = await entitiesWithExactImages().catch(() => [] as string[]);
  const targets = await db.imageAsset.findMany({
    where: {
      isPrimary: true,
      OR: [
        // A stock photo on a single-product page: never shown there.
        { sourceType: "ENRICHMENT_SERVICE", review: SINGLE_PRODUCT },
        // Any image that is not the brand's own photo, once the commerce engine has the exact product's official / retailer photo.
        ...(exactEntities.length
          ? [{ OR: [{ imageType: null }, { imageType: { notIn: ["official-product", "retailer-product"] } }], review: { contentEntities: { some: { role: "PRIMARY" as const, productEntityId: { in: exactEntities } } } }, AND: [{ OR: [{ verifiedAt: null }, { verifiedAt: { lte: new Date(now - 6 * HOUR) } }] }] }]
          : []),
        // Any stock photo chosen before the current rules (all content kinds) is re-checked once.
        { sourceType: "ENRICHMENT_SERVICE", OR: [{ verifiedAt: null }, { verifiedAt: { lte: IMAGE_RULES_CHANGED_AT } }] },
        // A Commons "product" photo the image-integrity job found is not the exact product (a group shot): replaced once a day.
        { sourceType: "WIKIMEDIA_COMMONS", enrichmentStatus: "FAILED", failureReason: { startsWith: NOT_EXACT_REASON }, updatedAt: { lte: new Date(now - 20 * HOUR) } },
        // A placeholder, once a licensed photo of the exact product is known.
        { sourceType: "PLACEHOLDER", review: { ...SINGLE_PRODUCT, contentEntities: { some: { role: "PRIMARY", entity: { facts: { some: { field: "image", source: "WIKIDATA" } } } } } } },
        // A placeholder (any content): retried on every run.
        { sourceType: "PLACEHOLDER", OR: [{ verifiedAt: null }, { verifiedAt: { lte: new Date(now - 0.5 * HOUR) } }, { verifiedAt: { lte: IMAGE_RULES_CHANGED_AT } }] },
      ],
    },
    // Placeholders first (they are the visible gaps), then the oldest.
    orderBy: [{ isFallback: "desc" }, { createdAt: "asc" }],
    take: opts.limit ?? 200,
    select: { id: true, sourceType: true, providerPhotoId: true, enrichmentStatus: true, review: true },
  });
  // Stored stock photos the pages hide (same relevance rule as the render model), not already targeted.
  const targeted = new Set(targets.map((t) => t.id));
  const stock = await db.imageAsset.findMany({
    where: { isPrimary: true, sourceType: "ENRICHMENT_SERVICE", id: { notIn: [...targeted] } },
    select: { id: true, sourceType: true, providerPhotoId: true, enrichmentStatus: true, altText: true, review: true },
    take: 2000,
  });
  const singles = new Set((await db.contentEntity.findMany({ where: { role: "PRIMARY", normalizedReviewId: { in: stock.map((a) => a.review.id) } }, select: { normalizedReviewId: true } })).map((c) => c.normalizedReviewId));
  const hidden = stock.filter((a) => {
    const r = a.review;
    const singleProduct = (r.kind ?? "REVIEW") === "REVIEW" || singles.has(r.id);
    return !stockPhotoStillRelevant(a.altText, { productName: r.productName, title: r.canonicalTitle, categorySlug: r.categorySlug, subcategorySlug: r.subcategorySlug, singleProduct });
  });
  targets.push(...hidden.slice(0, Math.max(0, (opts.limit ?? 200) - targets.length)));
  for (const t of targets) {
    out.checked++;
    const review = t.review;
    try {
      // A FAILED row is never "kept" over its replacement.
      const asset = await runImageStage(review, await loadSourceContent(review), { replaceExisting: t.enrichmentStatus === "FAILED" });
      if (!asset) {
        out.failed++;
        continue;
      }
      if (asset.sourceType === "WIKIMEDIA_COMMONS") out.commons++;
      else if (asset.isFallback) out.neutral++;
      else out.other++;
      if (asset.id !== t.id) {
        out.items.push({ slug: review.slug, from: t.providerPhotoId ?? t.sourceType, to: asset.imageType ?? asset.sourceType });
        // Live pages show the corrected image straight away.
        if (review.status === "PUBLISHED") {
          await persistPageRenderModel(review.id);
          revalidateReviewPaths(review);
        }
      }
    } catch (error) {
      out.failed++;
      log.error("hero correction failed", { stage: "IMAGE_ENRICHMENT", reviewId: review.id, trigger, error: String(error) });
    }
  }
  if (out.items.length) log.info("hero images corrected", { stage: "IMAGE_ENRICHMENT", trigger, corrected: out.items.length, commons: out.commons, neutral: out.neutral });
  return out;
}

/**
 * The enrich-images job: queue official product pages for reviewed products (bounded sitemap search,
 * only when the commerce engine can crawl them), hero correction, then the regular image backfill.
 */
export async function runImageBackfillWithCorrection(trigger: string, opts: { limit?: number; pauseMs?: number } = {}): Promise<ImageBackfillResult & { heroCorrection: HeroCorrectionResult; officialPages: OfficialUrlSearchResult | null }> {
  const officialPages =
    config.apify.token() && (await commerceEngineOn().catch(() => false))
      ? await runOfficialProductUrlSearch(trigger).catch((error: unknown) => {
          log.error("official product page search failed", { stage: "IMAGE_ENRICHMENT", trigger, error: String(error) });
          return null;
        })
      : null;
  const heroCorrection = await runHeroCorrection(trigger);
  const backfill = await runImageBackfill(trigger, opts);
  // Without Pexels the backfill has nothing to do, but corrections still count as work done.
  if (backfill.status === "NOT_CONFIGURED" && heroCorrection.checked > 0) {
    return { ...backfill, status: "OK", reason: `${backfill.reason ?? "stock photos not configured"}; corrected ${heroCorrection.checked} single-product hero image(s)`, heroCorrection, officialPages };
  }
  return { ...backfill, heroCorrection, officialPages };
}
