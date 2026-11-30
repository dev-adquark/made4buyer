import type { Metadata } from "next";
import Link from "next/link";
import Breadcrumbs from "@/components/breadcrumbs";
import CategoryIcon from "@/components/category-icon";
import EmptyState from "@/components/empty-state";
import PriceSearchResults from "@/components/price-search-results";
import { db } from "@/lib/db";
import { feedCategoryCounts, feedProductsForCategory } from "@/lib/feed/products";
import { comparableSet } from "@/lib/public/compare";
import { compareCandidates } from "@/lib/public/compare-data";
import { findMatches } from "@/lib/public/match-engine";
import { categoryCounts } from "@/lib/public/queries";
import { CATEGORY_BY_SLUG, DEPARTMENTS } from "@/lib/taxonomy/definitions";
import { themeStyle } from "@/lib/taxonomy/themes";
import { matchHref, type MatchPicks, type MatchStep as Step } from "@/lib/public/listing-routes";
import { advance, currentStep, facetLoader, MATCH_TAG, productReviewCounts, TAG_STEPS, type MatchOption, type TagStep } from "@/lib/public/match";
import { tagListingPage } from "@/lib/public/page-cache";
import MatchResults, { RelatedReading } from "./match-results";
import MatchStep from "./match-step";

/*
 * Rendered by page.tsx (the first question) and v/[state]/page.tsx (later steps and results; the
 * answers in the query string are rewritten there by proxy.ts). Both are cached (ISR).
 *
 * Answer links are plain <a> elements (full loads of cached HTML), not next/link: the answers live
 * in the query string and proxy.ts picks the route from it, which the client router cannot see. A
 * client-side navigation from /match to /match?category=… reused the cached /match page (the first
 * question) under the new URL, so choosing an answer appeared to do nothing.
 */

const STEPS: Array<{ key: Step; label: string; question: string }> = [
  { key: "category", label: "Buying", question: "What are you buying?" },
  { key: "intent", label: "Matters most", question: "What matters most?" },
  { key: "platform", label: "Platform", question: "Which platform?" },
  { key: "tier", label: "Budget", question: "What’s your budget?" },
];
const NO_DATA: Record<TagStep, string> = {
  intent: "We don’t have buying-priority details",
  platform: "We don’t have platform details",
  tier: "We don’t hold verified price ranges",
};

export const matchMetadata: Metadata = { title: "Find my match", description: "Answer a few questions and see the reviewed products that fit what you need.", robots: { index: false, follow: true }, alternates: { canonical: "/match" } };

/** Per-step title, so each step (a page load) is announced by what it asks. */
export function matchMetadataFor(picks: MatchPicks): Metadata {
  const step = currentStep(picks);
  const at = STEPS.findIndex((s) => s.key === step);
  return { ...matchMetadata, title: step ? `${STEPS[at].question} (step ${at + 1} of 4) · Find my match` : "Your match · Find my match" };
}

/** One step of the match flow for the answers so far (`picks`, already validated by the route codec). */
export async function MatchView({ picks: requested }: { picks: MatchPicks }) {
  await tagListingPage();
  // "Reviewed products" are product reviews: a category with only guides or comparisons has none to match.
  const [allCounts, productCounts] = await Promise.all([categoryCounts(), productReviewCounts()]);
  const counts = allCounts.map((c) => ({ ...c, count: productCounts.get(c.slug) ?? 0 }));
  const category = requested.category ? (CATEGORY_BY_SLUG.get(requested.category) ?? null) : null;
  const categoryCount = category ? (counts.find((c) => c.slug === category.slug)?.count ?? 0) : 0;

  // Answers must be real tags: an answer we do not know (an old or edited link) is asked again.
  const chosen = TAG_STEPS.filter((k) => requested[k] && requested[k] !== "any");
  const tagNames = chosen.length ? await db.categoryTag.findMany({ where: { OR: chosen.map((k) => ({ type: MATCH_TAG[k], slug: requested[k]! })) }, select: { type: true, slug: true, name: true } }) : [];
  const nameOf = (k: TagStep) => tagNames.find((t) => t.type === MATCH_TAG[k] && t.slug === requested[k])?.name;
  const picks: MatchPicks = category ? { category: category.slug } : {};
  let invalidAnswer = false;
  if (category) {
    for (const k of TAG_STEPS) {
      const v = requested[k];
      if (!v) break;
      if (v !== "any" && !nameOf(k)) {
        invalidAnswer = true;
        break;
      }
      picks[k] = v;
    }
  }
  const current = currentStep(picks);
  const facets = category ? facetLoader(category.slug) : null;
  const upTo = (step: Step): MatchPicks => Object.fromEntries(STEPS.slice(0, STEPS.findIndex((s) => s.key === step)).map((s) => [s.key, picks[s.key]]));

  // Steps answered "any" because there was nothing to choose: shown as "Not available", never as a choice.
  const unavailable = new Set<TagStep>();
  if (facets) {
    for (const k of TAG_STEPS) {
      if (picks[k] === "any" && !(await facets(upTo(k)))[k].length) unavailable.add(k);
    }
  }
  const labelFor = (step: Step) => {
    const v = picks[step];
    if (!v) return null;
    if (step === "category") return category?.name ?? v;
    if (v === "any") return unavailable.has(step) ? "Not available" : "Any";
    return nameOf(step) ?? v;
  };

  // The current question's options, each linking to the next question that can narrow anything.
  const empty = Boolean(category && !categoryCount);
  let options: Array<MatchOption & { href: string }> = [];
  let skipHref = "/match";
  if (current && current !== "category" && facets && !empty) {
    const f = await facets(picks);
    options = await Promise.all(f[current].map(async (o) => ({ ...o, href: matchHref(await advance({ ...picks, [current]: o.slug }, facets)) })));
    skipHref = matchHref(await advance({ ...picks, [current]: "any" }, facets));
  }
  // A category with reviews goes on to the questions; every other one opens the products the site has stored for it (or its page).
  // Clicking never calls the price API: everything here is read from the site's own database.
  const stored = current === "category" ? await feedCategoryCounts() : new Map<string, number>();
  const categoryOptions =
    current === "category"
      ? await Promise.all(counts.map(async (c) => ({ ...c, href: c.count ? matchHref(await advance({ category: c.slug }, facetLoader(c.slug))) : stored.get(c.slug) ? matchHref({ category: c.slug }) : `/category/${c.slug}` })))
      : [];
  // Nothing reviewed in the chosen category: the products already stored for it (no API call).
  let apiProducts: Awaited<ReturnType<typeof feedProductsForCategory>> = [];
  let guides: Awaited<ReturnType<typeof findMatches>>["related"] = [];
  if (empty && category) {
    const [synced, rel] = await Promise.all([feedProductsForCategory(category.slug), findMatches(category.slug, { category: category.slug }, { take: 1 })]);
    guides = rel.related;
    apiProducts = synced.slice(0, 80);
  }

  // How many reviewed products still fit the answers so far (shown while answering).
  const fitSoFar = category && !empty && current && current !== "category" ? (await findMatches(category.slug, picks, { take: 1 })).fitting : null;
  const stepIndex = current ? STEPS.findIndex((s) => s.key === current) : STEPS.length;
  const backHref = stepIndex > 0 ? matchHref(upTo(STEPS[stepIndex - 1].key)) : null;

  const outcome = !current && category && !empty ? await findMatches(category.slug, picks) : null;
  // The compare link offers the best-placed matches of one product type (stored data only).
  const compareIds = outcome ? comparableSet(await compareCandidates(outcome.products.filter((p) => p.band !== "stretch").map((p) => p.review.id))) : [];
  const answerNames = TAG_STEPS.filter((k) => picks[k] && picks[k] !== "any").map((k) => nameOf(k)).filter((n): n is string => Boolean(n));
  const stepNumber = current ? STEPS.findIndex((s) => s.key === current) + 1 : 5;

  return (
    <main style={themeStyle(category?.slug) as React.CSSProperties}>
      <section className="section tight match-section">
        <div className="wrap match-stage">
          <div>
            <Breadcrumbs items={[{ name: "Home", href: "/" }, { name: "Find my match", href: "/match" }]} />
            <ol className="match-progress" aria-label="Progress">
              {STEPS.map((s, i) => {
                const done = Boolean(picks[s.key]);
                return (
                  <li key={s.key} className={done ? "done" : undefined} aria-current={current === s.key ? "step" : undefined}>
                    {done ? (
                      <a href={matchHref(upTo(s.key))}>
                        {String(i + 1).padStart(2, "0")} {s.label}
                        <span className="val">{labelFor(s.key)}</span>
                        <span className="visually-hidden"> (change)</span>
                      </a>
                    ) : (
                      <>
                        {String(i + 1).padStart(2, "0")} {s.label}
                      </>
                    )}
                  </li>
                );
              })}
              <li className={!current ? "done" : undefined} aria-current={!current ? "step" : undefined}>
                05 Your match
              </li>
            </ol>
          </div>

          {category && !empty && backHref && (
            <div className="match-bar" role="group" aria-label="Where you are">
              <a className="match-back" href={backHref}>
                <span aria-hidden="true">←</span> Back
              </a>
              <span className="match-count" role="status">
                {current ? `Step ${stepIndex + 1} of ${STEPS.length}` : "All questions answered"}
                {fitSoFar !== null && <strong>{fitSoFar === 1 ? "1 reviewed product fits so far" : `${fitSoFar} reviewed products fit so far`}</strong>}
              </span>
              <a className="match-restart" href="/match">
                Start over
              </a>
            </div>
          )}

          <MatchStep>
            {empty && category && apiProducts.length > 0 ? (
              <>
                <h1 className="match-q" tabIndex={-1}>
                  {category.name}.
                </h1>
                <p className="lede">We haven’t reviewed any {category.name.toLowerCase()} yet. These are products and prices found for it, with the seller and when each was last seen. They are not reviews.</p>
                <PriceSearchResults hits={apiProducts} />
                <RelatedReading related={guides} categoryName={category.name} />
                <div className="btnrow" style={{ marginTop: 32 }}>
                  <a className="btn" href="/match">
                    Choose another category
                  </a>
                  <Link className="btn" href="/reviews">
                    Browse all reviews
                  </Link>
                </div>
              </>
            ) : empty && category ? (
              <>
                <h1 className="match-q" tabIndex={-1}>
                  No match yet.
                </h1>
                <EmptyState
                  title={`No ${category.name.toLowerCase()} reviews yet.`}
                  label="Match"
                  action={
                    <>
                      <a className="btn primary" href="/match">
                        Choose another category
                      </a>
                      <Link className="btn" href="/reviews">
                        Browse all reviews
                      </Link>
                    </>
                  }
                >
                  We haven’t published a review in this category yet, so there is nothing to match. We never fill this list with products from other categories.
                </EmptyState>
              </>
            ) : current === "category" ? (
              <>
                <h1 className="match-q" tabIndex={-1}>
                  {STEPS[0].question}
                </h1>
                {requested.unknown && (
                  <p className="notice warn" role="status">
                    We don’t cover that category. Choose one below.
                  </p>
                )}
                <p className="match-legend">
                  <span>
                    <span className="opt-tag reviewed">Reviewed</span> <span>Our own reviews, then a few questions to narrow them.</span>
                  </span>
                  <span>
                    <span className="opt-tag prices">Prices</span> <span>No review yet: products and prices found in stores, not reviews.</span>
                  </span>
                  <span>
                    <span className="opt-tag none">Browse</span> <span>Nothing stored yet: opens the category page.</span>
                  </span>
                </p>
                {DEPARTMENTS.map((d) => {
                  const items = categoryOptions.filter((c) => CATEGORY_BY_SLUG.get(c.slug)?.department === d.slug);
                  if (!items.length) return null;
                  return (
                    <section key={d.slug} className="match-dept" aria-labelledby={`dept-${d.slug}`}>
                      <h2 id={`dept-${d.slug}`} className="label muted match-dept-name">
                        {d.name}
                      </h2>
                      <ul className="option-grid">
                        {items.map((c) => (
                          <li key={c.slug} style={themeStyle(c.slug) as React.CSSProperties}>
                            {c.href ? (
                              <a href={c.href} data-cursor="Choose">
                                <CategoryIcon slug={c.slug} />
                                <strong>{c.name}</strong>
                                <span>{c.count === 0 ? (c.href.startsWith("/match") ? "No reviews yet · see prices" : "No reviews yet · open the category") : c.count === 1 ? "1 reviewed product" : `${c.count} reviewed products`}</span>
                                <em className={`opt-tag ${c.count ? "reviewed" : c.href.startsWith("/match") ? "prices" : "none"}`}>{c.count ? "Reviewed" : c.href.startsWith("/match") ? "Prices" : "Browse"}</em>
                              </a>
                            ) : (
                              <div className="off">
                                <CategoryIcon slug={c.slug} />
                                <strong>{c.name}</strong>
                                <span>No reviews yet</span>
                                <em className="opt-tag none">Soon</em>
                              </div>
                            )}
                          </li>
                        ))}
                      </ul>
                    </section>
                  );
                })}
              </>
            ) : current && category ? (
              <>
                <h1 className="match-q" tabIndex={-1}>
                  {STEPS[stepNumber - 1].question}
                </h1>
                {invalidAnswer && (
                  <p className="notice warn" role="status">
                    That answer isn’t available any more. Choose again.
                  </p>
                )}
                {options.length === 0 && (
                  <p className="lede">
                    {NO_DATA[current as TagStep]} for the {category.name.toLowerCase()} we’ve reviewed so far, so this question can’t narrow anything.
                  </p>
                )}
                <ul className="option-grid">
                  {options.map((o) => (
                    <li key={o.slug}>
                      <a href={o.href} data-cursor="Choose">
                        <strong>{o.name}</strong>
                        <span>{o.count === 1 ? "1 matching product" : `${o.count} matching products`}</span>
                      </a>
                    </li>
                  ))}
                  <li>
                    <a href={skipHref} data-cursor="Skip">
                      <strong>{options.length ? "No preference" : "Continue"}</strong>
                      <span>{options.length ? "Keep every option open" : "Skip this question"}</span>
                    </a>
                  </li>
                </ul>
              </>
            ) : category && outcome ? (
              <>
                <h1 className="match-q" tabIndex={-1}>
                  {outcome.products.length ? "Your match." : "No match yet."}
                </h1>
                <h2 className="label muted" style={{ fontFamily: "var(--f-mono)" }}>
                  {outcome.products.length ? `Your matches in ${category.name.toLowerCase()}` : `Nothing in ${category.name.toLowerCase()} yet`}
                </h2>
                {unavailable.size > 0 && (
                  <p className="muted">
                    {[...unavailable].map((k) => `${STEPS.find((s) => s.key === k)!.label}: not available`).join(" · ")}.{" "}
                    {unavailable.has("tier") ? "We don’t hold a checked price or a price tag for these products, so budget couldn’t narrow the list. A price appears on a review only while it was recently checked." : "We don’t have that detail for these products, so it couldn’t narrow the list."}
                  </p>
                )}
                {outcome.products.length ? (
                  <MatchResults outcome={outcome} categoryName={category.name} categorySlug={category.slug} answerNames={answerNames} compareIds={compareIds} />
                ) : (
                  <EmptyState title={`No ${category.name.toLowerCase()} product reviews yet.`} label="Match" action={<a className="btn" href="/match">Start again</a>}>
                    We have not published a product review in this category yet{outcome.related.length ? ", only articles or comparisons (below)" : ""}. We never fill this list with products from other categories.
                  </EmptyState>
                )}
                {!outcome.products.length && <RelatedReading related={outcome.related} categoryName={category.name} />}
              </>
            ) : null}
          </MatchStep>
        </div>
      </section>
    </main>
  );
}
