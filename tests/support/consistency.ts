import type { ReactElement } from "react";
import { prerender } from "react-dom/static";
import { expect } from "vitest";
import { priceWindowLabel } from "@/lib/config";
import { db } from "@/lib/db";
import { breakdown, countSummary, plural, tally } from "@/lib/public/counts";
import { parseCategoryQuery, parseReviewsQuery, REVIEW_TYPES } from "@/lib/public/listing-routes";
import { reviewedPriceStats } from "@/lib/public/offers";
import { BRAND_PAGE_MIN_REVIEWS, navFeed } from "@/lib/public/queries";
import { CATEGORIES, filed } from "@/lib/taxonomy/definitions";

/**
 * Renders every public surface that prints a count and checks it against one independent count of the
 * stored published rows (and against the cards the surface lists). The test file that calls this must
 * mock next/cache and next/navigation first (see tests/integration/count-consistency.test.ts).
 */

async function html(el: unknown): Promise<string> {
  const { prelude } = await prerender((await el) as ReactElement);
  return (await new Response(prelude).text()).replace(/<!-- -->/g, "");
}
const text = (markup: string) =>
  markup.replace(/<(script|style|svg)\b[\s\S]*?<\/\1>/g, " ").replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, " ");
const cards = (markup: string) => markup.match(/<article class="review-card/g)?.length ?? 0;
/** The markup from the element carrying `id` up to the next <section>. */
const region = (markup: string, id: string) => {
  const at = markup.indexOf(`id="${id}"`);
  if (at < 0) return "";
  const end = markup.indexOf("<section", at);
  return markup.slice(at, end < 0 ? undefined : end);
};
const attr = (s: string) => s.replace(/&amp;/g, "&");

export async function assertCountsConsistent(): Promise<{ surfaces: number; all: ReturnType<typeof tally>; options: number; chips: number }> {
  const [{ default: Home }, { ReviewsView }, { GuidesView }, { CategoryView }, { MatchView }, { default: BrandPage }, { default: ProductPage }, { SearchView }, { default: sitemap }] = await Promise.all([
    import("@/app/page"),
    import("@/app/reviews/reviews-view"),
    import("@/app/guides/guides-view"),
    import("@/app/category/[slug]/category-view"),
    import("@/app/match/match-view"),
    import("@/app/brand/[slug]/page"),
    import("@/app/product/[slug]/page"),
    import("@/app/search/search-view"),
    import("@/app/sitemap"),
  ]);
  let surfaces = 0;
  const page = async (el: unknown) => (surfaces++, html(el));
  // The independent source of truth.
  const rows = (await db.normalizedReview.findMany({ where: { status: "PUBLISHED" }, select: { kind: true, canonicalTitle: true, categorySlug: true, productName: true, brand: true, brandSlug: true } })).map((r) => filed(r));
  const all = tally(rows);
  const of = (slug: string) => tally(rows.filter((r) => r.categorySlug === slug));
  const filledCategories = CATEGORIES.filter((c) => of(c.slug).total > 0);
  const chip = (c: { name: string; slug: string }) => `${c.name} (${countSummary(of(c.slug))})`;

  // Home: hero, section head, category panels, ticker.
  const home = await page(Home());
  const homeText = text(home);
  expect(homeText).toContain(`${breakdown(all)} published,`);
  expect(homeText).toContain(`${all.reviews} Reviews published`);
  // Only exact prices are counted ("From" and subscription prices are shown on pages but not here), and every wording says so.
  const priced = await reviewedPriceStats();
  expect(homeText).toContain(`${plural(priced.products, "reviewed product")} with a current exact price`);
  expect(homeText).toContain(`${priced.products} Reviewed products with a current exact price`);
  expect(homeText).toContain(`${priced.observations} Reviewed-product exact prices checked in the last ${priceWindowLabel(priced.windowHours)}`);
  expect(homeText).not.toMatch(/with a current price|Reviewed-product prices|With a price|No current prices yet/i);
  // "Latest reviews and articles" holds the newest reviews and articles (never comparisons), and states them as a part of the hero's total.
  expect(homeText).toContain(`${plural(all.reviews, "review")} of ${plural(all.reviews + all.comparisons + all.guides, "item")} published Latest reviews and articles`);
  if (all.reviews) expect(home).toMatch(/href="\/reviews\?type=review"[^>]*>All reviews</);
  if (all.guides) expect(home).toMatch(/href="\/guides"[^>]*>All articles</);
  const latest = region(home, "now-title");
  expect(cards(latest)).toBeLessThanOrEqual(Math.min(5, all.reviews + all.guides));
  expect(latest).not.toMatch(/>Comparison</);
  const panels = home.split('class="issue-panel"').slice(1);
  expect(panels).toHaveLength(filledCategories.length);
  filledCategories.forEach((c, i) => {
    const k = of(c.slug);
    expect(text(panels[i].slice(0, panels[i].indexOf("</dl>"))), c.slug).toContain(`Reviews ${k.reviews} Comparisons ${k.comparisons} Articles ${k.guides} With an exact price`);
  });
  // Each ticker item is one link: its kind, name and count cannot be read as a neighbour's.
  const ticker = [...home.matchAll(/href="\/category\/([a-z-]+)"[^>]*><span class="label">Category<\/span><span class="visually-hidden">: <\/span><span>([^<]*)<\/span><\/a>/g)];
  expect(ticker.length).toBeGreaterThan(0);
  for (const [, slug, label] of ticker) expect(text(label)).toBe(`${CATEGORIES.find((c) => c.slug === slug)!.name}: ${countSummary(of(slug))}`);

  // The mixed list and its type filters: headline, chips, cards across every page.
  for (const t of REVIEW_TYPES) {
    const key = t.value ? ({ REVIEW: "reviews", COMPARISON: "comparisons", GUIDE: "guides" } as const)[t.value] : "total";
    const want = all[key];
    const pages = Math.max(1, Math.ceil(want / 24));
    let listed = 0;
    for (let p = 1; p <= pages; p++) {
      const m = await page(ReviewsView({ state: parseReviewsQuery({ ...(t.param ? { type: t.param } : {}), page: String(p) }) }));
      listed += cards(m);
      const body = text(m);
      if (pages > 1) expect(body).toContain(`Page ${p} of ${pages}`);
      if (!t.value) {
        expect(body).toContain(`${breakdown(all)} published, newest first.`);
        expect(m).toMatch(/<h1[^>]*>Reviews</);
        for (const c of filledCategories) expect(body).toContain(chip(c));
      } else if (want) {
        const noun = key === "guides" ? "article" : key.replace(/s$/, "");
        expect(body).toContain(`${plural(want, noun)} published, newest first.`);
        for (const c of CATEGORIES) {
          const n = of(c.slug)[key];
          if (n) expect(m).toContain(`href="/category/${c.slug}?type=${t.param}"`);
          if (n) expect(body).toContain(`${c.name} (${plural(n, noun)})`);
          else expect(body).not.toContain(`${c.name} (`);
        }
      }
    }
    expect(listed, `/reviews ${t.label}`).toBe(want);
  }

  // Articles.
  let articles = 0;
  for (let p = 1; p <= Math.max(1, Math.ceil(all.guides / 24)); p++) {
    const m = await page(GuidesView({ state: { page: p, noindex: false } }));
    articles += cards(m);
    if (all.guides) expect(text(m)).toContain(`${plural(all.guides, "article")} published.`);
  }
  expect(articles).toBe(all.guides);

  let options = 0;
  // Categories: header, result count, every filter option's number against what choosing it lists.
  const categoryMarkup = async (slug: string, query: Record<string, string>) => page(CategoryView({ slug, state: parseCategoryQuery(query) }));
  const resultTotal = (m: string) => Number(/<h2 id="results-title"[^>]*>(\d+) /.exec(m)![1]);
  for (const c of filledCategories) {
    const k = of(c.slug);
    const base = await categoryMarkup(c.slug, {});
    const body = text(base);
    const header = `${plural(k.reviews, "published review")}${k.comparisons ? `, ${plural(k.comparisons, "comparison")}` : ""}${k.guides ? `, ${plural(k.guides, "article")}` : ""}`;
    expect(body, c.slug).toContain(header);
    expect(resultTotal(base), c.slug).toBe(k.total);
    expect(cards(region(base, "results")), c.slug).toBe(Math.min(24, k.total));
    if ([k.reviews, k.comparisons, k.guides].filter(Boolean).length > 1) expect(text(region(base, "results"))).toContain(breakdown(k));
    else expect(text(region(base, "results"))).toContain(plural(k.total, k.reviews ? "review" : k.comparisons ? "comparison" : "article"));
    for (const other of filledCategories) if (other.slug !== c.slug) expect(body).toContain(chip(other));
    for (const [, slug, n] of base.matchAll(/href="\/product\/([a-z0-9-]+)">[^<]*<\/a>\s*<span class="small">\((\d+)\)/g)) {
      expect(Number(n), slug).toBe(await db.contentEntity.count({ where: { entity: { slug }, review: { status: "PUBLISHED" } } }));
    }

    // The default view, and the view under each content type: every option count equals its listing.
    for (const view of [{}, ...(["review", "comparison", "guide"] as const).filter((t) => k[t === "guide" ? "guides" : t === "review" ? "reviews" : "comparisons"]).map((type) => ({ type }))] as Array<Record<string, string>>) {
      const m = await categoryMarkup(c.slug, view);
      const links = [...m.matchAll(/<a[^>]*href="\/category\/[a-z-]+\?([^"]+)"[^>]*>(?:(?!<\/a>)[\s\S])*?<\/a>/g)];
      for (const [link, query] of links) {
        const n = /<span class="c">(\d+)/.exec(link)?.[1] ?? />(?:Reviews|Comparisons|Articles) \((\d+)\)</.exec(link)?.[1];
        if (!n) continue;
        options++;
        const chosen = await categoryMarkup(c.slug, Object.fromEntries(new URLSearchParams(attr(query))));
        expect(resultTotal(chosen), `${c.slug}?${attr(query)}`).toBe(Number(n));
        expect(cards(region(chosen, "results")), `${c.slug}?${attr(query)}`).toBe(Math.min(24, Number(n)));
      }
    }
  }

  // Find my match and the mega menu.
  const match = text(await page(MatchView({ picks: {} })));
  for (const c of CATEGORIES) {
    const k = of(c.slug);
    expect(match).toContain(k.reviews ? `${c.name} ${k.reviews === 1 ? "1 reviewed product" : `${k.reviews} reviewed products`}` : `${c.name} No reviews yet`);
  }
  for (const c of filledCategories) {
    expect(await navFeed(c.slug)).toMatchObject({ total: of(c.slug).total, summary: countSummary(of(c.slug)) });
  }
  // Brand pages (and the search brand chip, which links to them).
  const brandSlugs = [...new Set(rows.flatMap((r) => r.brandSlug ?? []))];
  let chips = 0;
  for (const slug of brandSlugs) {
    const mine = rows.filter((r) => r.brandSlug === slug);
    if (mine.length < BRAND_PAGE_MIN_REVIEWS) continue;
    const m = await page(BrandPage({ params: Promise.resolve({ slug }) }));
    expect(text(m), slug).toContain(`${breakdown(tally(mine))} published about`);
    expect(cards(m), slug).toBe(mine.length);
    const name = mine.find((r) => r.brand)?.brand;
    if (!name) continue;
    const found = text(await page(SearchView({ q: name, type: null })));
    expect(found, name).toContain(`${name} (${plural(mine.length, "item")})`);
    chips++;
  }

  // Product pages.
  const products = await db.productEntity.findMany({ where: { content: { some: { review: { status: "PUBLISHED" } } } }, select: { slug: true, content: { where: { review: { status: "PUBLISHED" } }, select: { review: { select: { kind: true, canonicalTitle: true } } } } } });
  for (const p of products) {
    const k = tally(p.content.map((x) => x.review));
    const m = await page(ProductPage({ params: Promise.resolve({ slug: p.slug }) }));
    expect(text(m), p.slug).toContain(`${breakdown(k)} published about it.`);
    expect(cards(m), p.slug).toBe(k.total);
  }

  // Search group counts equal the cards under each group; the browse chips match the categories.
  const empty = await page(SearchView({ q: "", type: null }));
  for (const c of filledCategories) expect(text(empty)).toContain(chip(c));
  for (const q of ["review", ...filledCategories.map((c) => c.name)]) {
    const m = await page(SearchView({ q, type: null }));
    let results = 0;
    for (const [id, label] of [["r-title", "Reviews"], ["c-title", "Comparisons"], ["g-title", "Articles"]]) {
      const n = Number(new RegExp(`${label} \\((\\d+)\\)`).exec(text(m))?.[1] ?? 0);
      expect(cards(region(m, id)), `${q}: ${label}`).toBe(n);
      results += n;
    }
    if (results) expect(text(m)).toMatch(new RegExp(results === 30 ? "(First 30|30) results" : `\\b${results === 1 ? "1 result" : `${results} results`} for`));
  }

  // Sitemap: one URL per published item, and a hub for each filled category.
  const urls = (await sitemap()).map((e) => new URL(e.url).pathname);
  expect(urls.filter((u) => u.startsWith("/review/"))).toHaveLength(all.total);
  expect(urls.filter((u) => u.startsWith("/category/")).sort()).toEqual(filledCategories.map((c) => `/category/${c.slug}`).sort());

  return { surfaces, all, options, chips };
}
