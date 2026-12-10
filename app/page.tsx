import { Fragment } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import Collage from "@/components/collage";
import EmptyState from "@/components/empty-state";
import HomeDealCard from "@/components/home-deal-card";
import HomeRail from "@/components/home-rail";
import ReviewCard, { FeatureStory, shownDate } from "@/components/review-card";
import SafeImg from "@/components/safe-img";
import SearchCombobox from "@/components/search-combobox";
import SectionHeader from "@/components/section-header";
import SponsoredSlot from "@/components/sponsored-slot";
import Ticker, { type TickerItem } from "@/components/ticker";
import TrustLabel from "@/components/trust-label";
import { db } from "@/lib/db";
import { dealImage, type DealImage } from "@/lib/images/deal-image";
import { priceWindowLabel } from "@/lib/config";
import { placeholderPath } from "@/lib/pipeline/images";
import { allCategoryPhotos } from "@/lib/public/category-images";
import { breakdown, countSummary, plural } from "@/lib/public/counts";
import { officialDeals } from "@/lib/public/deals";
import { prerenderNeedsDatabase } from "@/lib/public/isr";
import { resolveCardImage, categoryLedger, comparePair, latestByKind, trendingReviews, trustStats, freshDealRows } from "@/lib/public/queries";
import { typed } from "@/lib/public/compare";
import { CATEGORY_BY_SLUG, categoryName, shownPlatformText } from "@/lib/taxonomy/definitions";
import { productDataOf } from "@/lib/pipeline/render-model";
import { productTypeLabel, specRows } from "@/lib/taxonomy/spec-schema";
import { themeStyle } from "@/lib/taxonomy/themes";
import { dateline, money } from "@/lib/util/format";
import "./home.css";

/** Cached home page: regenerated at most every 30 minutes and purged whenever content is published or changes. */
export const revalidate = 1800;
export const metadata: Metadata = { alternates: { canonical: "/" } };

const style = (slug: string | null | undefined) => themeStyle(slug) as React.CSSProperties;
/** Spec rows a source stated; a row with nothing to say is left out rather than shown as "Not available". */
function SpecRows({ rows }: { rows: Array<[string, string | null | undefined]> }) {
  const known = rows.filter(([, v]) => v);
  return known.length ? (
    <>
      {known.map(([label, value]) => (
        <Fragment key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </Fragment>
      ))}
    </>
  ) : (
    <>
      <dt>Details</dt>
      <dd className="na">See the review</dd>
    </>
  );
}

/** How many cards each homepage rail holds (the rest are one click away on /deals). */
/** Cards per homepage rail (every item is on /deals): a lighter homepage, faster first paint. */
const RAIL_SIZE = 8;

/**
 * Each offer's product photo from the brand's own product page (lib/images/deal-image.ts decides what
 * qualifies). None: the card shows a neutral brand monogram, never another product's photo.
 */
async function dealImagesFor(offerIds: string[]): Promise<Map<string, DealImage>> {
  const out = new Map<string, DealImage>();
  if (!offerIds.length) return out;
  const rows = await db.commerceOffer.findMany({ where: { id: { in: offerIds } }, select: { id: true, product: { select: { canonicalUrl: true, data: true, brand: { select: { officialDomain: true } } } } } });
  for (const r of rows) {
    const img = dealImage(r.product);
    if (img) out.set(r.id, img);
  }
  return out;
}

/**
 * The front page shows items that have a picture: the first `take` of `items` (order kept) whose card
 * image is not our placeholder. When none has one, the newest are shown as they are, never nothing.
 */
async function withPicture<T>(items: T[], reviewOf: (item: T) => Parameters<typeof resolveCardImage>[0], take: number): Promise<T[]> {
  const shown = await Promise.all(items.map(async (item) => !(await resolveCardImage(reviewOf(item))).isFallback));
  const pictured = items.filter((_, i) => shown[i]);
  return (pictured.length ? pictured : items).slice(0, take);
}

export default async function Home() {
  await prerenderNeedsDatabase();
  // Photos depend only on the static taxonomy, so they load alongside the database queries.
  const [allReviews, allGuides, allComparisons, ledger, currentPrices, trending, pair, stats, photos, verified] = await Promise.all([
    // More candidates than are shown: the front page prefers items that have a picture.
    latestByKind("REVIEW", 60),
    latestByKind(["AI_GUIDE", "BUYING_GUIDE"], 24),
    latestByKind("COMPARISON", 24),
    categoryLedger(),
    freshDealRows(),
    trendingReviews(7, 6),
    comparePair(),
    trustStats(),
    allCategoryPhotos(),
    officialDeals().catch(() => ({ drops: [], checkedAt: null })),
  ]);
  // Deals: ACTIVE price drops from officialDeals(), the same list /deals shows; nothing when none.
  const pictured = verified.drops.filter((d) => d.image && d.image.kind !== "category");
  const railDrops = (pictured.length ? pictured : verified.drops).slice(0, RAIL_SIZE);
  const dealImages = await dealImagesFor(railDrops.map((d) => d.id)).catch(() => new Map<string, DealImage>());
  const [reviews, guides, comparisons, popular, priced] = await Promise.all([
    withPicture(allReviews, (r) => r, 6),
    withPicture(allGuides, (r) => r, 6),
    withPicture(allComparisons, (r) => r, 3),
    withPicture(trending, (t) => t.review, 6),
    // Only a review's own page shows a price, so only reviews' prices are teased here.
    withPicture(currentPrices.filter((d) => d.review.kind === "REVIEW"), (d) => d.review, 6),
  ]);
  // "Latest": the newest published items among reviews AND articles, by publication date, so a newer article is never hidden behind an older review.
  const publishedMs = (r: { publishedAt?: Date | string | null }) => (r.publishedAt ? new Date(r.publishedAt).getTime() : 0);
  const latest = [...reviews, ...guides].sort((a, b) => publishedMs(b) - publishedMs(a)).slice(0, 5);
  const lead = latest[0];
  const leadWord = lead?.kind === "REVIEW" ? "review" : "article";
  const leadImage = lead ? await resolveCardImage(lead) : null;
  const deals = priced;
  const heroDeal = deals[0];
  const specSource = pair?.[0] && typed(pair[0]);
  // The category's own stated specs of that product (a few: the sheet is a teaser).
  const specProduct = specSource ? await db.contentEntity.findFirst({ where: { normalizedReviewId: specSource.id, role: "PRIMARY" }, orderBy: { position: "asc" }, select: { entity: { select: { factSummary: true } } } }) : null;
  const knownSpecs = specSource ? specRows({ category: specSource.categorySlug, subcategory: specSource.subcategorySlug, fields: productDataOf(specProduct?.entity.factSummary)?.fields }).filter((r) => r.value).slice(0, 4) : [];
  const activeCats = ledger.filter((c) => c.reviews + c.comparisons + c.guides > 0);
  const totals = { reviews: stats.published, comparisons: stats.comparisons, guides: stats.guides, total: stats.published + stats.comparisons + stats.guides };
  // Editorial lists; a review already shown under "Latest reviews" is not repeated under "Most read".
  const shownIds = new Set(latest.map((r) => r.id));
  const mostRead = popular.map((t) => t.review).filter((r) => !shownIds.has(r.id)).slice(0, 3);
  const readCols = [
    { key: "read", title: "Most read this week", items: mostRead, href: null, more: "" },
    { key: "guides", title: "Articles", items: guides.filter((g) => !shownIds.has(g.id)).slice(0, 3), href: "/guides", more: "All articles" },
    { key: "cmp", title: "Comparisons", items: comparisons, href: "/reviews?type=comparison", more: "All comparisons" },
  ].filter((c) => c.items.length > 0);
  const tickerItems: TickerItem[] = [
    // At most 16 items (6 reviews, 4 prices, 2 guides, 4 categories): the ticker is a teaser, not an index.
    ...reviews.slice(0, 6).map((r) => ({ key: `r-${r.id}`, href: `/review/${r.slug}`, label: "Latest review", text: r.productName, slug: r.categorySlug })),
    ...deals.slice(0, 4).map((d) => ({ key: `d-${d.offerId}`, href: `/review/${d.review.slug}#deal`, label: "Current price", text: `${d.review.productName}${money(d.price, d.currency) ? ` ${money(d.price, d.currency)}, checked ${dateline(d.observedAt)}` : ""}`, slug: d.review.categorySlug })),
    ...guides.slice(0, 2).map((g) => ({ key: `g-${g.id}`, href: `/review/${g.slug}`, label: "Article", text: g.productName, slug: g.categorySlug })),
    ...activeCats.slice(0, 4).map((c) => ({ key: `c-${c.slug}`, href: `/category/${c.slug}`, label: "Category", text: `${c.name}: ${countSummary({ ...c, total: c.reviews + c.comparisons + c.guides })}`, slug: c.slug })),
  ];

  return (
    <main className="home">

      {/* ── The statement ── */}
      <section className="tear-hero" aria-labelledby="hero-title">
        <div className="wrap">
          <div className="hero-dateline">
            <span className="label">Edition of {dateline(new Date())}</span>
            <span className="label muted">
              {breakdown(totals)} published, {plural(stats.pricedProducts, "reviewed product")} with a current exact price
            </span>
          </div>
          <h1 id="hero-title" className="statement">
            <span className="line">Buy less.</span>{" "}
            <span className="line indent">Buy right.</span>
          </h1>
          <div className="hero-body">
            <div className="hero-copy">
              <p className="lede">A buying guide for everything you buy: reviews filed by what you need, comparisons built only from facts we hold, and prices shown only while recently checked.</p>
              <SearchCombobox variant="hero" label="Search products, brands and articles" />
              <div className="btnrow">
                <Link className="btn primary large" href="/match" data-cursor="Start">
                  Find my match
                </Link>
                <Link className="btn large" href="/compare" data-cursor="Compare">
                  Compare products
                </Link>
              </div>
              <ul className="hero-annotations" aria-label="Counted from our database">
                <li>
                  <span className="n">{stats.published}</span>
                  <span className="label muted">Reviews published</span>
                </li>
                <li>
                  <span className="n">{stats.pricedProducts}</span>
                  <span className="label muted">Reviewed products with a current exact price</span>
                </li>
                <li>
                  <span className="n">{stats.pricesChecked}</span>
                  <span className="label muted">Reviewed-product exact prices checked in the last {priceWindowLabel(stats.priceWindowHours)}</span>
                </li>
              </ul>
              <SponsoredSlot position="HOME_HERO" />
            </div>

            <Collage label="On the cutting table">
              {lead ? (
                <Link className="clip photo crop" href={`/review/${lead.slug}`} data-depth="1.2" data-cursor="Read" style={style(lead.categorySlug)}>
                  <span className="tape" aria-hidden="true" />
                  <SafeImg src={leadImage!.url} alternates={leadImage!.alternates} fallback={placeholderPath(lead.categorySlug)} alt={leadImage!.isFallback ? leadImage!.alt : ""} width={380} height={285} />
                  <span className="clip-body">
                    {categoryName(lead.categorySlug) && <span className="cat-tag">{categoryName(lead.categorySlug)}</span>}
                    <span className="clip-title">{lead.productName}</span>
                    <span className="label muted">{dateline(shownDate(lead)) ? `Latest ${leadWord}, ${dateline(shownDate(lead))}` : `Latest ${leadWord}`}</span>
                    {leadImage!.representative && <span className="rep-note" data-representative="">Representative photo</span>}
                  </span>
                </Link>
              ) : (
                <div className="clip note" data-depth="1">
                  <span className="label muted">Status</span>
                  The first reviews are on their way. They appear here once they pass our editorial checks.
                </div>
              )}
              {heroDeal ? (
                <Link className="clip deal" href={`/review/${heroDeal.review.slug}#deal`} data-depth="0.7" data-cursor="Prices" style={style(heroDeal.review.categorySlug)}>
                  <span className="clip-body">
                    <TrustLabel kind="checked">Price checked</TrustLabel>
                    <span className="price">{money(heroDeal.price, heroDeal.currency)}</span>
                    <span className="clip-title" style={{ fontSize: 15 }}>
                      {heroDeal.review.productName}
                    </span>
                    <span className="label muted">
                      {heroDeal.seller}, checked {dateline(heroDeal.observedAt)}
                    </span>
                  </span>
                </Link>
              ) : (
                <div className="clip deal" data-depth="0.7" style={{ borderTopColor: "var(--rule-strong)" }}>
                  <span className="clip-body">
                    <TrustLabel kind="none">No current exact prices yet</TrustLabel>
                    <span className="clip-title" style={{ fontSize: 15 }}>
                      We show a price only while we have checked it recently.
                    </span>
                  </span>
                </div>
              )}
              {specSource ? (
                <Link className="clip spec" href={`/review/${specSource.slug}`} data-depth="1.6" data-cursor="Read" style={style(specSource.categorySlug)}>
                  <span className="clip-body">
                    <span className="label">Spec sheet: {specSource.productName}</span>
                    <dl>
                      <SpecRows rows={[["Brand", specSource.brand], ["Type", productTypeLabel(specSource.categorySlug, specSource.subcategorySlug)], ...(knownSpecs.length ? knownSpecs.map((r): [string, string | null] => [r.label, r.value]) : CATEGORY_BY_SLUG.get(specSource.categorySlug ?? "")?.software ? [["Platform", shownPlatformText(specSource.categorySlug, { title: specSource.canonicalTitle, productName: specSource.productName, entities: specSource.entities })] as [string, string | null]] : [])]} />
                    </dl>
                  </span>
                </Link>
              ) : (
                <div className="clip spec" data-depth="1.6">
                  <span className="clip-body">
                    <span className="label">What we check</span>
                    <dl>
                      <dt>Content</dt>
                      <dd>Written in our own words</dd>
                      <dt>Product</dt>
                      <dd>Brand, model, type</dd>
                      <dt>Offer</dt>
                      <dd>Link reaches retailer</dd>
                      <dt>Missing</dt>
                      <dd>Shown as missing</dd>
                    </dl>
                  </span>
                </div>
              )}
              {(activeCats.length ? activeCats : ledger).slice(0, 3).map((c, i) => (
                <Link key={c.slug} className="clip label" href={`/category/${c.slug}`} data-depth={String(0.5 + i * 0.4)} style={{ ...style(c.slug), top: `${[46, 4, 72][i]}%`, left: `${[46, 60, 28][i]}%`, ["--rot" as string]: `${[-4, 2, 5][i]}deg` }}>
                  {c.name}
                </Link>
              ))}
            </Collage>
          </div>
        </div>
      </section>

      <Ticker items={tickerItems} label="Running now" />

      {/* ── Latest reviews and articles: the newest of both by publication date (comparisons are listed further down) ── */}
      <section className="section" aria-labelledby="now-title">
        <div className="wrap">
          <SectionHeader id="now-title" label={`${plural(totals.reviews, "review")} of ${plural(totals.total, "item")} published`} title="Latest reviews and articles" action={latest.length ? <span style={{ display: "inline-flex", gap: 20 }}><a className="arrow-link" href="/reviews?type=review">All reviews</a><a className="arrow-link" href="/guides">All articles</a></span> : undefined}>
            The newest reviews and articles with a photo, newest first by publication date.
          </SectionHeader>
          {lead ? (
            <div className="lead-grid">
              <FeatureStory review={lead} image={leadImage ?? undefined} />
              <ul className="story-list" aria-label="More reviews and articles">
                {latest.slice(1, 5).map((r) => (
                  <li key={r.id}>
                    <ReviewCard review={r} variant="row" />
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <EmptyState title="The first reviews are on their way." label="Reviews" compact action={<Link className="btn" href="/about">How reviews get here</Link>}>
              Every review passes our checks before it’s published. Nothing here is a placeholder.
            </EmptyState>
          )}
        </div>
      </section>

      {/* ── Verified deals: the same data and rules as /deals; absent without any ── */}
      {railDrops.length > 0 && (
        <section className="section home-deals" aria-labelledby="verified-deals-title">
          <div className="wrap">
            <SectionHeader id="verified-deals-title" label={plural(verified.drops.length, "price drop")} title="Deals" action={<Link className="arrow-link" href="/deals">All deals</Link>}>
              Price drops checked on the brand’s official site within the last {priceWindowLabel()}: in stock, unexpired, with the saving worked out from the page’s own prices.
            </SectionHeader>
            {railDrops.length > 0 && (
              <HomeRail id="home-price-drops" label="Price drops" title={`Price drops (${verified.drops.length})`}>
                {railDrops.map((d) => (
                  <li key={d.id}>
                    <HomeDealCard d={d} image={dealImages.get(d.id)} />
                  </li>
                ))}
              </HomeRail>
            )}
          </div>
        </section>
      )}

      {/* ── Category issues ── */}
      <section className="section tight home-issues" aria-labelledby="cats-title">
        <div className="wrap">
          <SectionHeader id="cats-title" label={`${ledger.filter((c) => c.reviews + c.comparisons + c.guides > 0).length} categories`} title="Browse by category">
            Swipe or scroll sideways. Each category is an issue with its own colour.
          </SectionHeader>
        </div>
        <ul className="issue-rail" aria-label="Categories">
          {/* Only categories with published content (same rule as the global nav); issue numbers run in order. */}
          {ledger
            .filter((c) => c.reviews + c.comparisons + c.guides > 0)
            .map((c, i) => ({ ...c, issue: i + 1 }))
            .map((c) => {
            const photo = (photos as Record<string, { url: string; alt: string; photographer: string } | null>)[c.slug];
            return (
              <li key={c.slug} style={style(c.slug)}>
                <Link className="issue-panel" href={`/category/${c.slug}`} data-cursor="Open">
                  <span className="ip-num">
                    <span aria-hidden="true">{String(c.issue).padStart(2, "0")}</span>
                    <span className="cat-tag">Issue</span>
                  </span>
                  <h3>{c.name}</h3>
                  <span className="ip-media">
                    {photo ? (
                      <>
                        <SafeImg src={photo.url} fallback={placeholderPath(c.slug)} alt="" width={400} height={500} loading="lazy" decoding="async" />
                        <span className="credit">Photo: {photo.photographer} / Pexels</span>
                      </>
                    ) : (
                      <span className="fallback" aria-hidden="true">
                        {c.name.slice(0, 1)}
                      </span>
                    )}
                  </span>
                  <span>
                    <p>{c.description}</p>
                    <dl>
                      <div>
                        <dt>Reviews</dt>
                        <dd>{c.reviews}</dd>
                      </div>
                      <div>
                        <dt>Comparisons</dt>
                        <dd>{c.comparisons}</dd>
                      </div>
                      <div>
                        <dt>Articles</dt>
                        <dd>{c.guides}</dd>
                      </div>
                      <div>
                        <dt>With an exact price</dt>
                        <dd>{c.deals}</dd>
                      </div>
                    </dl>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      </section>

      {/* ── Editorial: most read, articles and comparisons as compact lists ── */}
      {readCols.length > 0 && (
        <section className="section" aria-labelledby="read-title">
          <div className="wrap">
            <SectionHeader id="read-title" label="Articles and comparisons" title="Before you buy" />
            <div className="home-cols">
              {readCols.map((col) => (
                <div key={col.key} className="home-col">
                  <div className="home-col-head">
                    <h3>{col.title}</h3>
                    {col.href && (
                      // A full page load: the router would reuse a cached static page for a ?type= URL.
                      <a className="arrow-link" href={col.href}>
                        {col.more}
                      </a>
                    )}
                  </div>
                  <ul className="story-list" aria-label={col.title}>
                    {col.items.map((r) => (
                      <li key={r.id}>
                        <ReviewCard review={r} variant="row" />
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </div>
        </section>
      )}

      {/* ── How we work: the three rules, in one band (the full method is on /about) ── */}
      <section className="section home-rules" aria-labelledby="trust-title">
        <div className="wrap">
          <div className="home-rules-head">
            <h2 id="trust-title">What you can rely on</h2>
            <div className="btnrow">
              <Link className="btn small" href="/about">
                Read our method
              </Link>
              <Link className="btn small primary" href="/match" data-cursor="Start">
                Find my match
              </Link>
            </div>
          </div>
          <ul className="principles">
            <li>
              <h3>Nothing invented</h3>
              <p>Prices, sellers and availability are what the seller’s own page stated when we checked. Missing information is shown as missing.</p>
            </li>
            <li>
              <h3>No made-up scores</h3>
              <p>We never invent a rating or a score, and our articles are never rated.</p>
            </li>
            <li>
              <h3>Commission never picks the seller</h3>
              <p>
                Sellers are listed only for the exact product, ordered by price, never by payout. <Link href="/disclosure">How we make money</Link>
              </p>
            </li>
          </ul>
        </div>
      </section>
    </main>
  );
}
