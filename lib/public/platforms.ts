import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { shownIntentTags, shownPlatformTags, USAGE_INTENTS } from "@/lib/taxonomy/definitions";

/** The platform tags of published reviews that may be shown (lib/taxonomy/definitions.ts platformEvidenced). */
export async function evidencedPlatforms(where: Prisma.NormalizedReviewWhereInput) {
  const rows = await db.reviewCategoryAssignment.findMany({
    where: { active: true, tagType: "PLATFORM", review: { status: "PUBLISHED", ...where } },
    select: { normalizedReviewId: true, categoryTagId: true, isOverride: true, source: true, reviewState: true, categoryTag: { select: { slug: true } }, review: { select: { categorySlug: true, canonicalTitle: true, productName: true, entities: { select: { platform: true, confidences: true, overrides: true } } } } },
  });
  return rows.filter((r) => shownPlatformTags(r.review.categorySlug, [r], { title: r.review.canonicalTitle, productName: r.review.productName, entities: r.review.entities }).length);
}

/** The usage-intent tags of published reviews that may be shown (lib/taxonomy/definitions.ts shownIntentTags). */
export async function evidencedIntents(where: Prisma.NormalizedReviewWhereInput) {
  const rows = await db.reviewCategoryAssignment.findMany({
    where: { active: true, tagType: "INTENT", review: { status: "PUBLISHED", ...where } },
    select: { normalizedReviewId: true, categoryTagId: true, isOverride: true, source: true, reviewState: true, categoryTag: { select: { slug: true } }, review: { select: { categorySlug: true, canonicalTitle: true, productName: true, summary: true } } },
  });
  return rows.filter((r) => shownIntentTags(r.review.categorySlug, [r], { title: r.review.canonicalTitle, productName: r.review.productName, summary: r.review.summary }).length);
}

/** `where`, narrowed to reviews whose chosen platform may be shown: a filter never lists a hidden tag. */
export async function withShownPlatform(where: Prisma.NormalizedReviewWhereInput, slug: string | null | undefined): Promise<Prisma.NormalizedReviewWhereInput> {
  if (!slug || slug === "any") return where;
  const ids = (await evidencedPlatforms({ assignments: { some: { active: true, tagType: "PLATFORM", categoryTag: { slug } } } })).filter((r) => r.categoryTag.slug === slug).map((r) => r.normalizedReviewId);
  return { AND: [where, { id: { in: ids } }] };
}

/** `where`, narrowed the same way for a chosen use case. */
export async function withShownIntent(where: Prisma.NormalizedReviewWhereInput, slug: string | null | undefined): Promise<Prisma.NormalizedReviewWhereInput> {
  if (!slug || !USAGE_INTENTS.has(slug)) return where;
  const ids = (await evidencedIntents({ assignments: { some: { active: true, tagType: "INTENT", categoryTag: { slug } } } })).filter((r) => r.categoryTag.slug === slug).map((r) => r.normalizedReviewId);
  return { AND: [where, { id: { in: ids } }] };
}

/** Every chosen tag filter that hides unevidenced stored tags. */
export async function withShownTags(where: Prisma.NormalizedReviewWhereInput, picks: { platform?: string | null; intent?: string | null }): Promise<Prisma.NormalizedReviewWhereInput> {
  return withShownIntent(await withShownPlatform(where, picks.platform), picks.intent);
}
