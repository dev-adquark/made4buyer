import { revalidatePath, revalidateTag } from "next/cache";
import { NAV_CATEGORIES_TAG } from "@/lib/public/nav-categories";
import { log } from "@/lib/log";

type ReviewRef = { slug: string; categorySlug?: string | null; brandSlug?: string | null };
export type RevalidationTarget = { path: string; type?: "page" };

/** Cached listing views a review can be listed on, including their per-filter state routes (lib/public/listing-routes.ts). */
const LISTING_TARGETS: RevalidationTarget[] = [
  { path: "/reviews" },
  { path: "/guides" },
  { path: "/match" },
  { path: "/compare" },
  { path: "/reviews/v/[state]", type: "page" },
  { path: "/guides/v/[state]", type: "page" },
  { path: "/match/v/[state]", type: "page" },
];

/**
 * Every cached (ISR) public page a review or one of its offers appears on: the review, the home
 * page, its category and brand hubs, the listing views and every product hub. Dynamic routes are
 * purged as a whole (`/product/[slug]`, the filter-state routes) because the affected pages are not
 * known here; they regenerate lazily on their next request.
 */
export function reviewRevalidationTargets(review: ReviewRef): RevalidationTarget[] {
  const targets: RevalidationTarget[] = [{ path: `/review/${review.slug}` }, { path: "/" }, { path: "/sitemap.xml" }, { path: "/product/[slug]", type: "page" }, ...LISTING_TARGETS];
  if (review.categorySlug) targets.push({ path: `/category/${review.categorySlug}` }, { path: "/category/[slug]/v/[state]", type: "page" });
  if (review.brandSlug) targets.push({ path: `/brand/${review.brandSlug}` });
  return targets;
}

/**
 * Invalidates cached public pages after a publish-state or deal change. Runs synchronously
 * inside the request (admin actions, cron routes) so the purge is registered before the
 * response completes. Outside a Next.js request context (CLI scripts, tests) revalidation is
 * unavailable; cached pages then refresh within their ISR window (1 hour; home and deals 30 minutes).
 */
export function revalidateReviewPaths(review: ReviewRef) {
  try {
    for (const t of reviewRevalidationTargets(review)) revalidatePath(t.path, t.type);
    // A category gains or loses its first published item: refresh the nav's non-empty set now.
    revalidateTag(NAV_CATEGORIES_TAG, { expire: 0 });
  } catch (error) {
    log.debug("path revalidation skipped (no request context)", { error: String(error) });
  }
}
