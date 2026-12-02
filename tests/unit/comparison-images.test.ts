import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  store: new Map<string, string>(),
  web: new Map<string, { status: number; headers?: Record<string, string>; body?: string }>(),
  requested: [] as string[],
  revalidated: [] as string[],
}));
vi.mock("@/lib/db", () => ({
  db: {
    automationSetting: {
      findMany: async () => [...h.store].map(([key, value]) => ({ key, value })),
      upsert: async ({ where, create }: { where: { key: string }; create: { value: string } }) => void h.store.set(where.key, create.value),
    },
    normalizedReview: { findMany: async ({ where }: { where: { slug: { in: string[] } } }) => where.slug.in.map((slug) => ({ slug, categorySlug: null, brandSlug: null })) },
  },
}));
vi.mock("@/lib/pipeline/revalidate-paths", () => ({ revalidateReviewPaths: (r: { slug: string }) => void h.revalidated.push(r.slug) }));
vi.mock("@/lib/net/safe-fetch", () => ({
  safeFetch: async (url: string) => {
    h.requested.push(url);
    const r = h.web.get(url) ?? { status: 404 };
    return { ok: r.status >= 200 && r.status < 300, status: r.status, finalUrl: url, chain: [], headers: r.headers ?? {}, body: r.body };
  },
}));

import ComparisonGrid from "@/components/comparison-grid";
import { comparisonImageAllowed, showsComparisonImages, makerPageAllowed, parseComparisonImages, stateKey, type ComparisonImageRow } from "@/lib/images/comparison-images";
import { runComparisonImageCheck } from "@/lib/images/comparison-image-check";
import { comparisonCredit, comparisonImageRows, comparisonTileSets, creditBrand } from "@/lib/public/comparison-images";
import { CRON_GROUPS } from "@/lib/jobs/cron-groups";

const FILE = `slug,order,tool,domain,source_page,image
a-vs-b,2,Neon,neon.com,https://neon.com/,
a-vs-b,1,Supabase,supabase.com,https://www.supabase.com/features,https://www.supabase.com/og/share.png?v=2
none-vs-none,1,GNU Screen,gnu.org,https://www.gnu.org/software/screen/,
bad,1,Clerk,clerk.com,https://clerk.com/,https://images.pexels.com/photos/1/a.jpg
bad,2,Neon,neon.com,https://blog.example.com/neon,https://neon.com/a.png
bad,3,Snyk,snyk.io,https://snyk.io/,https://snyk.io/a.png?token=abc
`;

const IMAGE = "https://www.supabase.com/og/share.png?v=2";
const PAGE = "https://www.supabase.com/features";
const NEW = "https://www.supabase.com/og/new.png";
const row: ComparisonImageRow = { slug: "a-vs-b", order: 1, tool: "Supabase", domain: "supabase.com", sourcePage: PAGE, image: IMAGE };
const okImage = { status: 200, headers: { "content-type": "image/png" } };
const page = (og: string) => ({ status: 200, headers: { "content-type": "text/html" }, body: `<html><head><meta property="og:image" content="${og}"></head></html>` });
const check = () => runComparisonImageCheck("cron", { rows: [row] });
const shown = () => comparisonTileSets([row, { ...row, order: 2, tool: "Neon", domain: "neon.com", sourcePage: null, image: null }], h.store).get("a-vs-b");

beforeEach(() => {
  h.store.clear();
  h.web.clear();
  h.requested.length = 0;
  h.revalidated.length = 0;
});

describe("comparison image file", () => {
  it("orders tools, keeps an empty image as a plain tile and refuses rows that break the rules", () => {
    const { rows, problems } = parseComparisonImages(FILE);
    expect(rows.filter((r) => r.slug === "a-vs-b").map((r) => [r.tool, r.image])).toEqual([["Supabase", IMAGE], ["Neon", null]]);
    expect(rows.filter((r) => r.slug === "bad").every((r) => r.image === null)).toBe(true);
    expect(problems).toHaveLength(3);
    const sets = comparisonTileSets(rows, new Map());
    // No verified image at all: the comparison keeps its stored image.
    expect([...sets.keys()]).toEqual(["a-vs-b"]);
  });

  it("accepts only a maker's own and exactly listed hosts, never a token, SVG or stock address", () => {
    expect(comparisonImageAllowed("https://cdn.sanity.io/images/a.png?w=1600&auto=format", "doppler.com")).toBe(true);
    // A host listed for one maker counts for no other.
    expect(comparisonImageAllowed("https://cdn.sanity.io/images/a.png", "supabase.com")).toBe(false);
    for (const bad of ["http://www.supabase.com/a.png", "https://www.supabase.com/a.svg", "https://www.supabase.com/a.png?X-Amz-Signature=1", "https://www.supabase.com/a.png?sig=1", "https://evil.example/a.png", "https://supabase.com.evil.example/a.png", "https://127.0.0.1/a.png"]) expect(comparisonImageAllowed(bad, "supabase.com"), bad).toBe(false);
    expect(comparisonImageAllowed("https://unlisted.example/a.png", "unlisted.example")).toBe(false);
  });

  it("allows Socket's GitHub organisation page and no other page off a maker's domain", () => {
    expect(makerPageAllowed("https://github.com/SocketDev", "socket.dev")).toBe(true);
    for (const [url, domain] of [["https://github.com/SocketDev/other", "socket.dev"], ["https://github.com/someone", "socket.dev"], ["https://github.com/SocketDev", "supabase.com"]]) expect(makerPageAllowed(url, domain), url).toBe(false);
  });

  it("credits a repository file to its project and keeps the tool's own name", () => {
    expect(creditBrand({ tool: "tmux", domain: "github.com", image: "https://raw.githubusercontent.com/tmux/tmux/master/logo/tmux-logo-large.png" })).toBe("tmux");
    expect(creditBrand({ tool: "Windsurf", domain: "devin.ai", image: "https://devin.ai/a.png" })).toBe("Windsurf");
  });

  it("shows Panasonic's official image for the shaver roundup only, credited to Panasonic", () => {
    const slug = "6-best-panasonic-electric-shavers-for-every-budget";
    const rows = parseComparisonImages(readFileSync("data/commerce/comparison-images.csv", "utf8")).rows;
    const mine = rows.filter((r) => r.slug === slug);
    expect(mine).toHaveLength(1);
    expect(mine[0].image).toBe("https://shop.panasonic.com/cdn/shop/products/23-0091_MC_shopPana_maincarousel_2048x2048_ES-LV67-K.jpg");
    const sets = comparisonTileSets(rows, new Map());
    const tiles = sets.get(slug)!;
    expect(tiles).toHaveLength(1);
    expect(comparisonCredit(tiles)).toBe("Image: Panasonic");
    const html = renderToStaticMarkup(createElement(ComparisonGrid, { variant: "hero", tiles }));
    expect(html).toContain("Image: Panasonic");
    expect(html).not.toMatch(/pexels|Representative photo/i);
    // Another roundup is not in the file: it keeps its stored (stock) image.
    expect(sets.has("5-best-electric-shavers")).toBe(false);
    expect(rows.filter((r) => r.slug !== slug).every((r) => !r.image || !r.image.includes("panasonic"))).toBe(true);
    // Roundups and guides may use the file; reviews may not.
    expect([showsComparisonImages("BUYING_GUIDE"), showsComparisonImages("COMPARISON"), showsComparisonImages("REVIEW")]).toEqual([true, true, false]);
  });

  it("allows Panasonic's store host for Panasonic alone, and no other Panasonic host", () => {
    expect(comparisonImageAllowed("https://shop.panasonic.com/cdn/shop/products/a.jpg", "panasonic.com")).toBe(true);
    expect(comparisonImageAllowed("https://shop.panasonic.com/cdn/shop/products/a.jpg", "supabase.com")).toBe(false);
    expect(comparisonImageAllowed("https://panasonic.com.evil.example/a.jpg", "panasonic.com")).toBe(false);
    expect(makerPageAllowed("https://shop.panasonic.com/products/arc5-advanced-5-blade-mens-electric-shaver", "panasonic.com")).toBe(true);
  });

  it("the repository's file passes every rule", () => {
    const text = readFileSync("data/commerce/comparison-images.csv", "utf8");
    const parsed = parseComparisonImages(text);
    expect(parsed.problems).toEqual([]);
    expect(comparisonImageRows()).toEqual(parsed.rows);
    // Every address the file gives is shown (nothing silently dropped).
    const given = text.trim().split("\n").slice(1).filter((l) => !l.trim().endsWith(",")).length;
    expect(parsed.rows.filter((r) => r.image && r.sourcePage).length).toBe(given);
  });
});

describe("weekly comparison image check", () => {
  it("is part of the weekly free cron group", () => {
    expect(CRON_GROUPS["weekly-content"]).toContain("comparison-image-check");
  });

  /** A first run while the image works, in which the source page names it. */
  const learn = async () => {
    h.web.set(IMAGE, okImage);
    h.web.set(PAGE, page(IMAGE));
    await check();
    h.web.delete(IMAGE);
    h.requested.length = 0;
    h.revalidated.length = 0;
  };

  it("keeps a loading image, and reads its page only until it has named it", async () => {
    h.web.set(IMAGE, okImage);
    h.web.set(PAGE, page(IMAGE));
    expect(await check()).toMatchObject({ checked: 1, ok: 1 });
    expect(JSON.parse(h.store.get(stateKey(row))!).named).toBe(true);
    h.requested.length = 0;
    await check();
    expect(h.requested).not.toContain(PAGE);
    expect(h.revalidated).toEqual([]);
    expect(shown()![0].url).toBe(IMAGE);
  });

  it("only verifies an image its source page's og:image never named", async () => {
    h.web.set(IMAGE, okImage);
    h.web.set(PAGE, page(NEW));
    h.web.set(NEW, okImage);
    await check();
    h.web.delete(IMAGE);
    expect(await check()).toMatchObject({ broken: 1, replaced: 0 });
    expect(JSON.parse(h.store.get(stateKey(row))!).image).toBeNull();
  });

  it("replaces a broken image with the source page's og:image, and returns to the file's image once it loads", async () => {
    await learn();
    h.web.set(PAGE, page(NEW));
    h.web.set(NEW, okImage);
    expect(await check()).toMatchObject({ replaced: 1 });
    expect(shown()![0].url).toBe(NEW);
    expect(h.revalidated).toEqual(["a-vs-b"]);
    h.web.set(IMAGE, okImage);
    expect(await check()).toMatchObject({ ok: 1 });
    expect(shown()![0].url).toBe(IMAGE);
  });

  it("shows no image when the replacement is off the maker's hosts", async () => {
    await learn();
    h.web.set(PAGE, page("https://images.pexels.com/photos/1/a.jpg"));
    expect(await check()).toMatchObject({ broken: 1 });
    expect(JSON.parse(h.store.get(stateKey(row))!).image).toBeNull();
    // Its only verified image gone: the comparison falls back to its stored image.
    expect(shown()).toBeUndefined();
    expect(h.requested.some((u) => u.includes("pexels"))).toBe(false);
  });

  it.each([
    ["a refusal", { status: 403 }],
    ["rate limiting", { status: 429 }],
    ["a bot challenge", { status: 503, headers: { "cf-mitigated": "challenge" } }],
    ["a server error", { status: 500 }],
  ])("changes nothing on %s", async (_, response) => {
    h.web.set(IMAGE, response);
    expect(await check()).toMatchObject({ unchanged: 1 });
    expect(h.requested).not.toContain(PAGE);
    expect(shown()![0].url).toBe(IMAGE);
  });

  it("respects robots.txt", async () => {
    h.web.set("https://www.supabase.com/robots.txt", { status: 200, body: "User-agent: *\nDisallow: /" });
    expect(await check()).toMatchObject({ unchanged: 1 });
    expect(h.requested).toEqual(["https://www.supabase.com/robots.txt"]);
  });

  it("treats an image closed to other sites as broken", async () => {
    h.web.set(IMAGE, { status: 200, headers: { "content-type": "image/png", "cross-origin-resource-policy": "same-site" } });
    expect(await check()).toMatchObject({ broken: 1 });
  });

  it("drops a stored decision once the file row changes", async () => {
    await learn();
    h.web.set(PAGE, page(NEW));
    h.web.set(NEW, okImage);
    await check();
    const edited = { ...row, image: "https://www.supabase.com/og/edited.png" };
    expect(comparisonTileSets([edited], h.store).get("a-vs-b")![0].url).toBe(edited.image);
  });
});

describe("comparison grid", () => {
  it("shows each official image with its credit, a name tile otherwise, and no link", () => {
    const html = renderToStaticMarkup(createElement(ComparisonGrid, { variant: "hero", tiles: shown()! }));
    expect(html).toContain(`src="${IMAGE.replace("&", "&amp;")}"`);
    expect(html).toContain("Image: Supabase");
    expect(html).toMatch(/class="cmp-plain">Neon</);
    expect(html).not.toContain("Image: Neon");
    expect(html).not.toContain("<a ");
  });
});
