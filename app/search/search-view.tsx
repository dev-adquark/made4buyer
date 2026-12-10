import type { Metadata } from "next";
import Link from "next/link";
import Breadcrumbs from "@/components/breadcrumbs";
import CategoryIcon from "@/components/category-icon";
import EmptyState from "@/components/empty-state";
import PriceSearchResults from "@/components/price-search-results";
import { PriceDropGrid } from "@/components/official-deals";
import { ReviewGrid } from "@/components/review-card";
import SearchCombobox from "@/components/search-combobox";
import TrackOnce from "@/components/track-once";
import type { SearchKind } from "@/lib/public/queries";
import { relatedFeedProducts, searchFeedProducts } from "@/lib/feed/products";
import { searchPrices } from "@/lib/price-search/client";
import { nameSellerKey, parseQuery, rankPriceHits } from "@/lib/public/rank";
import { filed } from "@/lib/taxonomy/definitions";
import { searchCommerce, type CommerceSearch } from "@/lib/public/search";
import { themeStyle } from "@/lib/taxonomy/themes";
import { countSummary } from "@/lib/public/counts";
import { cachedCategoryCounts, cachedDidYouMean, cachedSearchGroups, cachedSearchReviews, SEARCH_LIMIT } from "./data";
import "../deals/deals.css";

/*
 * Rendered by page.tsx (no query: the search box and categories, cached) and q/page.tsx (`?q=`,
 * rewritten there by proxy.ts; per request, with its content results cached per query: ./data.ts).
 */

export const searchMetadata: Metadata = { title: "Search", description: "Search Made4Buyers reviews, articles, products, brands, verified deals.", robots: { index: false, follow: true }, alternates: { canonical: "/search" } };

export type TypeValue = SearchKind | "DEALS" | null;
const TYPES: Array<{ value: TypeValue; label: string }> = [
  { value: null, label: "Everything" },
  { value: "REVIEW", label: "Reviews" },
  { value: "COMPARISON", label: "Comparisons" },
  { value: "GUIDE", label: "Articles" },
  { value: "DEALS", label: "Deals" },
];

const NO_COMMERCE: CommerceSearch = { drops: [], dropCount: 0, brands: [] };
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * Search: real published content (reviews, comparisons, articles), the products, categories and brands
 * they cover, and the verified commerce data /deals shows (current price drops, matched by product or brand). Grouped, each group with its count; nothing is
 * listed that the database does not hold.
 */
/** The content type filter (`?type=`) as the page reads it. */
export function searchType(raw: string | undefined): TypeValue {
  return TYPES.find((t) => t.value && t.value.toLowerCase() === (raw ?? "").toLowerCase())?.value ?? null;
}

/**
 * Search results for a trimmed query (at most 100 characters; empty = the search landing view).
 * `live` = the request is a visitor's own search (app/search/q/page.tsx decides: not a crawler, prefetch or script, within the per-IP limit); only then may the paid price engine be called.
 */
export async function SearchView({ q, type, live = false }: { q: string; type: TypeValue; live?: boolean }) {
  const contentType = type === "DEALS" ? null : type;
  const commerceWanted = q.length >= 2 && (type === null || type === "DEALS");
  const [found, groups, categories, commerce, priced, feedHits] = await Promise.all([
    q && type !== "DEALS" ? cachedSearchReviews(q, contentType) : Promise.resolve({ rows: [], related: [] }),
    q.length >= 2 ? cachedSearchGroups(q) : Promise.resolve(null),
    cachedCategoryCounts(),
    commerceWanted ? searchCommerce(q).catch(() => NO_COMMERCE) : Promise.resolve(NO_COMMERCE),
    commerceWanted ? searchPrices(q, { live }) : Promise.resolve(null),
    commerceWanted ? searchFeedProducts(q) : Promise.resolve([]),
  ]);
  const results = found.rows.slice(0, SEARCH_LIMIT);
  const cut = found.rows.length > SEARCH_LIMIT;
  // The site's stored products and what the live price search found for this query, ranked together (one entry per product and seller),
  // each tagged so the page can tell visitors which is already on the site and which was just fetched live.
  const priceHits = rankPriceHits(q, [
    ...feedHits.map((h) => ({ ...h, source: "site" as const })),
    ...(priced?.hits ?? []).map((h) => ({ ...h, source: "live" as const })),
  ]).slice(0, 80);
  const liveHitCount = priceHits.filter((h) => h.source === "live").length;
  const siteHitCount = priceHits.length - liveHitCount;
  // Related items are listed only when the search has nothing else: stored products when live search is
  // off for today, and articles about other product types that only mention the query.
  const nothingElse = !results.length && !priceHits.length && !(groups?.products.length && type !== "DEALS") && !commerce.dropCount;
  const relatedHits = nothingElse && priced?.status === "LIMIT_REACHED" ? await relatedFeedProducts(q) : [];
  const relatedHitKeys = new Set(priceHits.map((h) => nameSellerKey(h.name, h.seller)));
  const relatedPrices = relatedHits.filter((h) => !relatedHitKeys.has(nameSellerKey(h.name, h.seller)));
  const relatedContent = nothingElse ? found.related : [];
  const reviews = results.filter((r) => r.kind === "REVIEW");
  const comparisons = results.filter((r) => r.kind === "COMPARISON");
  const guides = results.filter((r) => r.kind === "AI_GUIDE" || r.kind === "BUYING_GUIDE");
  const products = type === "DEALS" ? [] : (groups?.products ?? []);
  const categoryHits = type === "DEALS" ? [] : (groups?.categories ?? []);
  // Brands: review brands (brand page or a brand search) and commerce brands with verified offers (their deals), one entry per name.
  const brandHits: Array<{ key: string; name: string; href: string; detail: string }> = [];
  for (const b of type === "DEALS" ? [] : (groups?.brands ?? [])) brandHits.push({ key: `r:${b.href}`, name: b.name, href: b.href, detail: plural(b.count, "item", "items") });
  for (const b of commerce.brands) {
    if (brandHits.some((x) => x.name.toLowerCase() === b.name.toLowerCase() && x.href.startsWith("/deals"))) continue;
    const parts = [b.drops ? plural(b.drops, "price drop", "price drops") : null, b.prices ? plural(b.prices, "current price", "current prices") : null].filter(Boolean);
    brandHits.push({ key: `c:${b.slug}`, name: `${b.name} deals`, href: b.href, detail: parts.join(", ") });
  }
  const nothing = !results.length && !products.length && !commerce.dropCount && !priceHits.length && !relatedPrices.length && !relatedContent.length && !brandHits.length && !categoryHits.length;
  const suggestion = q && !results.length && !products.length && !commerce.dropCount && !priceHits.length ? await cachedDidYouMean(q) : null;
  const typeHref = (t: TypeValue) => `/search?${new URLSearchParams({ q, ...(t ? { type: t.toLowerCase() } : {}) })}`;
  const withReviews = categories.filter((c) => c.count > 0);
  // The query names a product type and no review is of it: products on sale lead, ahead of articles.
  const asked = parseQuery(q).type;
  const pricesFirst = Boolean(asked) && !reviews.some((r) => asked!.targets.some((t) => t.category === filed(r).categorySlug));
  const pricesSection = priceHits.length > 0 && (
            <section aria-labelledby="p-title" style={{ marginBottom: 36 }}>
              <h2 id="p-title">
                Prices <span className="muted">({priceHits.length})</span>
              </h2>
              <p className="small muted">
                {siteHitCount > 0 && liveHitCount > 0
                  ? `${plural(siteHitCount, "price", "prices")} already on this site, plus ${plural(liveHitCount, "price", "prices")} fetched live just now for “${q}”.`
                  : liveHitCount > 0
                    ? `${plural(liveHitCount, "price", "prices")} fetched live just now for “${q}” — not stored on this site.`
                    : `Prices for “${q}” from sellers’ pages.`}{" "}
                Confirm the final price at the seller.
              </p>
              {priced?.status === "LIMIT_REACHED" && <p className="small muted">Live price search has reached today’s limit. These are earlier searches and products already on the site, so some may be out of date. Live search is back tomorrow.</p>}
              <PriceSearchResults hits={priceHits} />
            </section>
          );
  const jump = [
    { id: "products-title", label: "Products", count: products.length },
    ...(pricesFirst ? [{ id: "p-title", label: "Prices", count: priceHits.length }] : []),
    { id: "r-title", label: "Reviews", count: reviews.length },
    { id: "c-title", label: "Comparisons", count: comparisons.length },
    { id: "g-title", label: "Articles", count: guides.length },
    ...(pricesFirst ? [] : [{ id: "p-title", label: "Prices", count: priceHits.length }]),
    { id: "d-title", label: "Deals", count: commerce.dropCount },
    { id: "related-title", label: "Related", count: relatedContent.length + relatedPrices.length },
    { id: "brands-title", label: "Brands", count: brandHits.length },
    { id: "cats-title", label: "Categories", count: categoryHits.length },
  ].filter((g) => g.count > 0);
  // The headline's count: content rows plus price-search hits, so a query that only matches prices
  // (e.g. "apple") never reads "0 results" above the Prices section that actually renders.
  const totalCount = results.length + priceHits.length;
  return (
    <main>
      <section className="page-hero">
        <div className="wrap">
          <Breadcrumbs items={[{ name: "Home", href: "/" }, { name: "Search", href: "/search" }]} />
          <h1>{q ? `Results for “${q}”` : "Search"}</h1>
          <div style={{ maxWidth: 680 }}>
            <SearchCombobox variant="wide" defaultValue={q} label="Search query" />
          </div>
          {q && (
            <>
              <TrackOnce event="search" metadata={{ q, results: results.length, total: totalCount }} />
              <p className="lede" aria-live="polite" style={{ marginTop: 14 }}>
                {cut ? `First ${SEARCH_LIMIT} results` : totalCount === 1 ? "1 result" : `${totalCount} results`} for “{q}”
              </p>
            </>
          )}
        </div>
      </section>
      <section className="section">
        <div className="wrap">
          {q && jump.length > 0 && (
            <nav aria-label="Result groups" className="search-groups" style={{ marginBottom: 24 }}>
              <ul className="chips">
                {jump.map((g) => (
                  <li key={g.id}>
                    <a className="chip" href={`#${g.id}`}>
                      {g.label} ({g.count})
                    </a>
                  </li>
                ))}
              </ul>
            </nav>
          )}
          {q && (
            <nav aria-label="Filter by content type" style={{ marginBottom: 24 }}>
              <ul className="chips">
                {TYPES.map((t) => (
                  <li key={t.label}>
                    <Link className="chip" href={typeHref(t.value)} aria-current={t.value === type ? "page" : undefined}>
                      {t.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </nav>
          )}
          {q && nothing && (
            <EmptyState
              title={suggestion ? `Did you mean “${suggestion}”?` : "Try another product, brand or category."}
              action={suggestion ? <Link className="btn primary" href={`/search?q=${encodeURIComponent(suggestion)}`}>Search for {suggestion}</Link> : <Link className="btn" href="/match">Find my match instead</Link>}
            >
              “{q}” is not on this site{type ? ` in ${TYPES.find((t) => t.value === type)?.label.toLowerCase()}` : ""} yet.
              {commerceWanted && (
                <>
                  {" "}
                  {priced?.status === "LIMIT_REACHED"
                    ? "We also checked sellers live, but today’s live-search limit is reached — try again tomorrow."
                    : priced?.status === "OK"
                      ? "We also checked sellers live just now and found no current listing for it."
                      : priced?.status === "ERROR"
                        ? "We also tried a live seller search, but it failed just now — try again shortly."
                        : "Live seller search isn’t available right now."}
                </>
              )}
            </EmptyState>
          )}
          {q && !nothing && !results.length && suggestion && (
            <p className="small muted" style={{ marginBottom: 24 }}>
              No articles match “{q}”. <Link href={`/search?q=${encodeURIComponent(suggestion)}`}>Search for {suggestion}</Link> instead?
            </p>
          )}
          {products.length > 0 && (
            <section aria-labelledby="products-title" style={{ marginBottom: 32 }}>
              <h2 id="products-title" style={{ fontSize: 20 }}>
                Products <span className="muted">({products.length})</span>
              </h2>
              <ul className="chips">
                {products.map((p) => (
                  <li key={p.href}>
                    <Link className="chip" href={p.href}>
                      {p.name} ({p.count})
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {pricesFirst && pricesSection}
          {reviews.length > 0 && (
            <section aria-labelledby="r-title" style={{ marginBottom: 36 }}>
              <h2 id="r-title">
                Reviews <span className="muted">({reviews.length})</span>
              </h2>
              <ReviewGrid reviews={reviews} eagerCount={3} />
            </section>
          )}
          {comparisons.length > 0 && (
            <section aria-labelledby="c-title" style={{ marginBottom: 36 }}>
              <h2 id="c-title">
                Comparisons <span className="muted">({comparisons.length})</span>
              </h2>
              <ReviewGrid reviews={comparisons} />
            </section>
          )}
          {guides.length > 0 && (
            <section aria-labelledby="g-title" style={{ marginBottom: 36 }}>
              <h2 id="g-title">
                Articles <span className="muted">({guides.length})</span>
              </h2>
              <ReviewGrid reviews={guides} />
            </section>
          )}
          {!pricesFirst && pricesSection}
          {(relatedContent.length > 0 || relatedPrices.length > 0) && (
            <section aria-labelledby="related-title" style={{ marginBottom: 36 }}>
              <h2 id="related-title">
                Related, not an exact match <span className="muted">({relatedContent.length + relatedPrices.length})</span>
              </h2>
              <p className="small muted">Nothing matches “{q}” directly. These are other kinds of items connected to it.</p>
              {priced?.status === "LIMIT_REACHED" && <p className="small muted">Live price search has reached today’s limit. Stored prices may be out of date. Live search is back tomorrow.</p>}
              {relatedContent.length > 0 && <ReviewGrid reviews={relatedContent} />}
              {relatedPrices.length > 0 && <PriceSearchResults hits={relatedPrices} />}
            </section>
          )}
          {commerce.dropCount > 0 && (
            <section aria-labelledby="d-title" style={{ marginBottom: 36 }}>
              <h2 id="d-title">
                Verified price drops <span className="muted">({commerce.dropCount})</span>
              </h2>
              <PriceDropGrid drops={commerce.drops} />
              {commerce.dropCount > commerce.drops.length && (
                <p className="small" style={{ marginTop: 12 }}>
                  <Link href="/deals">All verified deals</Link>
                </p>
              )}
            </section>
          )}
          {brandHits.length > 0 && (
            <section aria-labelledby="brands-title" style={{ marginBottom: 32 }}>
              <h2 id="brands-title" style={{ fontSize: 20 }}>
                Brands <span className="muted">({brandHits.length})</span>
              </h2>
              <ul className="chips">
                {brandHits.map((b) => (
                  <li key={b.key}>
                    <Link className="chip" href={b.href}>
                      {b.name} ({b.detail})
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {categoryHits.length > 0 && (
            <section aria-labelledby="cats-title" style={{ marginBottom: 32 }}>
              <h2 id="cats-title" style={{ fontSize: 20 }}>
                Categories <span className="muted">({categoryHits.length})</span>
              </h2>
              <ul className="chips">
                {categoryHits.map((c) => (
                  <li key={c.href} style={themeStyle(c.slug) as React.CSSProperties}>
                    <Link className="chip" href={c.href}>
                      <CategoryIcon slug={c.slug} size={16} />
                      {c.parent ? `${c.name} in ${c.parent}` : c.name}
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {(!q || !results.length) && withReviews.length > 0 && (
            <nav aria-labelledby="browse-cats" style={{ marginTop: 28 }}>
              <h2 id="browse-cats">Browse a category</h2>
              <ul className="chips">
                {withReviews.map((c) => (
                  <li key={c.slug} style={themeStyle(c.slug) as React.CSSProperties}>
                    <Link className="chip" href={`/category/${c.slug}`}>
                      {c.name} ({countSummary({ ...c, total: c.count })})
                    </Link>
                  </li>
                ))}
              </ul>
            </nav>
          )}
        </div>
      </section>
    </main>
  );
}
