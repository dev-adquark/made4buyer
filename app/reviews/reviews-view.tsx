import type { Metadata } from "next";
import Breadcrumbs from "@/components/breadcrumbs";
import EmptyState from "@/components/empty-state";
import { ReviewGrid } from "@/components/review-card";
import { REVIEW_TYPES as TYPES, type ReviewsState } from "@/lib/public/listing-routes";
import { breakdown, countSummary, plural, publishedCounts } from "@/lib/public/counts";
import { tagListingPage } from "@/lib/public/page-cache";
import { categoryCounts, publishedReviews } from "@/lib/public/queries";
import { themeStyle } from "@/lib/taxonomy/themes";

/*
 * Rendered by page.tsx (default view) and v/[state]/page.tsx (a type or page state, rewritten
 * there by proxy.ts); both are cached (ISR). See lib/public/listing-routes.ts.
 */

export async function reviewsMetadata(state: ReviewsState): Promise<Metadata> {
  const { total } = await publishedReviews(1);
  // Type-filtered and paged views are not separate search results.
  return { title: "All reviews", description: "Every published Made4Buyers review, comparison and article, newest first.", alternates: { canonical: "/reviews" }, robots: total === 0 || state.noindex ? { index: false, follow: true } : undefined };
}

const NOUNS = { REVIEW: "review", COMPARISON: "comparison", GUIDE: "article" } as const;
const KEYS = { REVIEW: "reviews", COMPARISON: "comparisons", GUIDE: "guides" } as const;

/** The reviews index for one type/page state (default view or a cached state). */
export async function ReviewsView({ state }: { state: ReviewsState }) {
  await tagListingPage();
  const { page, type } = state;
  const [{ rows, total, pages }, categories, { all }] = await Promise.all([publishedReviews(page, 24, type.value), categoryCounts(), publishedCounts()]);
  // Under a type filter each category counts (and links to) that type only, so it matches what the link lists.
  const chips = categories.map((c) => ({ slug: c.slug, name: c.name, n: type.value ? c[KEYS[type.value]] : c.count, label: type.value ? plural(c[KEYS[type.value]], NOUNS[type.value]) : countSummary({ ...c, total: c.count }) })).filter((c) => c.n > 0);
  const href = (p: number, t = type) => `/reviews${t.param || p > 1 ? `?${new URLSearchParams({ ...(t.param ? { type: t.param } : {}), ...(p > 1 ? { page: String(p) } : {}) })}` : ""}`;
  return (
    <main>
      <section className="page-hero">
        <div className="wrap">
          <Breadcrumbs items={[{ name: "Home", href: "/" }, { name: "Reviews", href: "/reviews" }]} />
          <h1>Reviews</h1>
          <p className="lede">{total ? `${type.value ? plural(total, NOUNS[type.value]) : breakdown(all)} published, newest first. Cards identify Made4Buyers reviews and articles.` : type.value ? `Nothing of this type has been published yet.` : "No reviews have been published yet."}</p>
          <nav aria-label="Filter by content type" style={{ marginBottom: 14 }}>
            <ul className="chips">
              {TYPES.map((t) => (
                <li key={t.label}>
                  {/* A full page load: the router would reuse its cached static /reviews for this ?type=/?page= URL (proxy.ts rewrites it to a different page). */}
                  <a className="chip" href={href(1, t)} aria-current={t === type ? "page" : undefined}>
                    {t.label}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
          <nav aria-label="Categories">
            <ul className="chips">
              {chips.map((c) => (
                <li key={c.slug} style={themeStyle(c.slug) as React.CSSProperties}>
                  {/* A full page load for the filtered category, as for the type chips above. */}
                  <a className="chip" href={`/category/${c.slug}${type.param ? `?type=${type.param}` : ""}`}>
                    {c.name} ({c.label})
                  </a>
                </li>
              ))}
            </ul>
          </nav>
        </div>
      </section>
      <section className="section">
        <div className="wrap">
          {rows.length ? <ReviewGrid reviews={rows} eagerCount={3} headingLevel={2} /> : <EmptyState title="We’re waiting for the next published review.">Reviews appear here once they pass our automatic checks.</EmptyState>}
          {pages > 1 && (
            <nav className="pagination" aria-label="Pagination">
              {page > 1 && (
                <a className="btn" href={href(page - 1)}>
                  Previous page
                </a>
              )}
              <span className="muted">
                Page {page} of {pages}
              </span>
              {page < pages && (
                <a className="btn" href={href(page + 1)}>
                  Next page
                </a>
              )}
            </nav>
          )}
        </div>
      </section>
    </main>
  );
}
