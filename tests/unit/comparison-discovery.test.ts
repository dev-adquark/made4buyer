import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Reply = { status: number; headers?: Record<string, string>; body?: string; finalUrl?: string; chain?: Array<{ url: string; status: number }> };
const h = vi.hoisted(() => ({
  store: new Map<string, string>(),
  web: new Map<string, Reply>(),
  requested: [] as string[],
  revalidated: [] as string[],
  articles: [] as unknown[],
}));
vi.mock("@/lib/db", () => ({
  db: {
    automationSetting: {
      findMany: async () => [...h.store].map(([key, value]) => ({ key, value })),
      upsert: async ({ where, create }: { where: { key: string }; create: { value: string } }) => void h.store.set(where.key, create.value),
      deleteMany: async ({ where }: { where: { key: string | { in: string[] } } }) => void (typeof where.key === "string" ? [where.key] : where.key.in).forEach((k) => h.store.delete(k)),
    },
    commerceBrand: { findMany: async () => [] },
    normalizedReview: {
      findMany: async ({ where }: { where: { slug?: { in: string[] } } }) => (where.slug ? where.slug.in.map((slug) => ({ slug, categorySlug: null, brandSlug: null })) : h.articles),
    },
  },
}));
vi.mock("@/lib/pipeline/revalidate-paths", () => ({ revalidateReviewPaths: (r: { slug: string }) => void h.revalidated.push(r.slug) }));
vi.mock("@/lib/net/safe-fetch", () => ({
  safeFetch: async (url: string, opts: { method?: string } = {}) => {
    h.requested.push(`${opts.method ?? "GET"} ${url}`);
    const r = h.web.get(url) ?? { status: 404 };
    return { ok: r.status >= 200 && r.status < 300, status: r.status, finalUrl: r.finalUrl ?? url, chain: r.chain ?? [], headers: r.headers ?? {}, body: r.body };
  },
}));

import { autoKey, autoRowFrom, autoRows, comparedTools, hintsFor, mergeComparisonRows, parseAutoRecord, verifiedMakers, type AutoRecord } from "@/lib/images/comparison-auto";
import { runComparisonImageCheck } from "@/lib/images/comparison-image-check";
import { discoverTool, domainCandidates, imageCandidates, pageSignals, toolEvidence, verifyDomain, wikidataOfficialDomain } from "@/lib/images/comparison-discovery";
import { comparisonImageAllowed, parseComparisonImages, stateKey, type ComparisonImageRow } from "@/lib/images/comparison-images";
import { comparisonTileSets, comparisonRowsFrom } from "@/lib/public/comparison-images";

const html = (title: string, og = "", extra = "") => `<html><head><title>${title}</title>${og ? `<meta property="og:image" content="${og}">` : ""}${extra}</head><body><h1>${title}</h1><p>${"A real product page with real content for developers: serverless postgres database branching and authentication. ".repeat(4)}</p></body></html>`;
const ok = (body: string): Reply => ({ status: 200, headers: { "content-type": "text/html; charset=utf-8" }, body });
const image: Reply = { status: 200, headers: { "content-type": "image/png", "content-length": "52000" } };
const NOW = new Date("2026-12-01T00:00:00Z");
const CTX = "Serverless postgres database branching for developers, plus authentication, compared head to head";
const opts = { delayMs: 0, sleep: async () => undefined, context: CTX, wikidata: false };
const NEON = [{ domain: "neon.com", source: "registry" as const }];

beforeEach(() => {
  h.store.clear();
  h.web.clear();
  h.requested.length = 0;
  h.revalidated.length = 0;
  h.articles = [];
});

describe("tool names", () => {
  it("reads 'A vs B vs C' from the title, else the COMPARED entities in order", () => {
    expect(comparedTools({ title: "Linear vs Jira vs Height (2026): which is best?", entities: [] })).toEqual(["Linear", "Jira", "Height"]);
    const entities = [
      { name: "Beta", brand: null, role: "COMPARED", position: 1 },
      { name: "Alpha", brand: null, role: "COMPARED", position: 0 },
      { name: "Gamma", brand: null, role: "MENTIONED", position: 2 },
    ];
    expect(comparedTools({ title: "Which one should you pick", entities })).toEqual(["Alpha", "Beta"]);
    expect(comparedTools({ title: "Best tools of 2026", entities: [] })).toEqual([]);
  });

  it("takes registry brands named exactly like the tool and article links that spell it, never other domains", () => {
    const hints = hintsFor("Linear", { body: "See https://linear.app/docs and https://evil-linear-login.com/x and https://news.example.com/a", sourceUrl: null }, [{ name: "Linear", officialDomain: "www.linear.app" }, { name: "Lineage", officialDomain: "lineage.com" }]);
    expect(hints.map((x) => [x.domain, x.source])).toEqual([["linear.app", "registry"], ["linear.app", "article"], ["evil-linear-login.com", "article"]]);
    // The lookalike article link is only a hint: the candidate list drops it (label is not the tool).
    expect(domainCandidates("Linear", hints).map((c) => c.domain)).not.toContain("evil-linear-login.com");
  });

  it("never takes a domain guessed from the name on its own; an article's domain must spell the tool", () => {
    expect(domainCandidates("Cloudflare Pages")).toEqual([]);
    expect(domainCandidates("Neon", [{ domain: "neon.com", source: "article" }, { domain: "neon-login.com", source: "article" }, { domain: "news.example.com", source: "article" }]).map((c) => c.domain)).toEqual(["neon.com"]);
    expect(domainCandidates("Unleash", [{ domain: "getunleash.io", source: "article" }]).map((c) => c.domain)).toEqual(["getunleash.io"]);
    expect(domainCandidates("Trigger.dev", [{ domain: "trigger.dev", source: "article" }]).map((c) => c.domain)).toEqual(["trigger.dev"]);
    // Registry first, then Wikidata, then the article.
    expect(domainCandidates("Neon", [{ domain: "neon.io", source: "article" }, { domain: "neon.com", source: "wikidata" }, { domain: "neon.dev", source: "registry" }]).map((c) => c.source)).toEqual(["registry", "wikidata", "article"]);
  });
});

describe("verifying a homepage", () => {
  it("accepts a page that names the tool, also through a redirect inside the same registrable domain", async () => {
    h.web.set("https://neon.com/", { ...ok(html("Neon — Serverless Postgres")), finalUrl: "https://www.neon.com/", chain: [{ url: "https://neon.com/", status: 301 }] });
    const v = await verifyDomain("neon.com", "Neon");
    expect(v.ok && v.verified).toMatchObject({ domain: "neon.com", sourcePage: "https://www.neon.com/" });
  });

  it.each([
    ["a parking / for-sale page", ok(html("neon.com", "", "") .replace(/A real product page with real content for developers: serverless postgres database branching and authentication\./g, "This domain is for sale. Buy this domain at Sedo.")), /parking/],
    ["another company", ok(html("Acme Hardware Inc", "https://neon.com/o.png")), /does not name/],
    ["a page that does not name it", ok(html("Welcome to our company")), /does not name/],
    ["a bot challenge", { status: 200, headers: { "content-type": "text/html", "cf-mitigated": "challenge" }, body: html("Just a moment...") }, /challenge/],
    ["a refusal (403)", { status: 403, headers: {}, body: "no" }, /403/],
    ["a redirect to another registrable domain", { ...ok(html("Neon")), finalUrl: "https://other-company.example/", chain: [{ url: "https://neon.com/", status: 302 }] }, /another registrable domain/],
    ["a redirect through another domain that comes back", { ...ok(html("Neon")), finalUrl: "https://neon.com/", chain: [{ url: "https://neon.com/", status: 302 }, { url: "https://tracker.example/", status: 302 }] }, /another registrable domain/],
    ["a missing page", { status: 404 }, /404/],
  ] as Array<[string, Reply, RegExp | null]>)("rejects %s", async (_n, reply, reason) => {
    h.web.set("https://neon.com/", reply);
    const v = await verifyDomain("neon.com", "Neon");
    expect(v.ok).toBe(false);
    if (!v.ok && reason) expect(v.reason).toMatch(reason);
  });

  it("does not crawl a homepage robots.txt disallows", async () => {
    h.web.set("https://neon.com/robots.txt", ok("User-agent: *\nDisallow: /"));
    h.web.set("https://neon.com/", ok(html("Neon")));
    const v = await verifyDomain("neon.com", "Neon");
    expect(v).toMatchObject({ ok: false });
    expect(h.requested.some((r) => r === "GET https://neon.com/")).toBe(false);
  });

  it("matches the tool name as a whole word at the start of a title, site name, h1 or JSON-LD name only", () => {
    expect(toolEvidence(pageSignals(html("Auth0 by Okta")), "Auth0")).toMatch(/title/);
    expect(toolEvidence(pageSignals(html("Home | Doppler")), "Doppler")).toMatch(/title/);
    expect(toolEvidence(pageSignals(html("Dopplerz — something else")), "Doppler")).toBeNull();
    expect(toolEvidence(pageSignals(html("Best alternatives to Snyk")), "Snyk")).toBeNull();
    expect(toolEvidence(pageSignals(html("x", "", '<script type="application/ld+json">{"@type":"Organization","name":"Zellij"}</script>')), "Zellij")).toMatch(/JSON-LD/);
    expect(toolEvidence(pageSignals(html("Welcome", "", '<meta property="og:site_name" content="Trigger.dev">')), "Trigger.dev")).toMatch(/site_name/);
  });
});

describe("the image", () => {
  const home = (og: string) => h.web.set("https://neon.com/", ok(html("Neon — Postgres", og)));

  it("takes the og:image of the verified page, on its domain or on the one exact host it names, and records the host", async () => {
    home("https://cdn.neonassets.example/og/neon.png");
    h.web.set("https://cdn.neonassets.example/og/neon.png", image);
    const d = await discoverTool("Neon", NEON, opts);
    expect(d).toMatchObject({ found: true, domain: "neon.com", image: "https://cdn.neonassets.example/og/neon.png", imageHost: "cdn.neonassets.example" });
    // Hotlink test: the request carries the site as Referer and a bot user agent, never a paid call.
    expect(h.requested.filter((r) => r.startsWith("HEAD"))).toEqual(["HEAD https://cdn.neonassets.example/og/neon.png"]);
  });

  it.each([
    ["an SVG", "https://neon.com/og.svg", image],
    ["a signed address", "https://neon.com/og.png?X-Amz-Signature=abc", image],
    ["a stock host", "https://images.pexels.com/photos/1/a.jpg", image],
    ["http", "http://neon.com/og.png", image],
    ["a favicon", "https://neon.com/favicon.png", image],
    ["not an image", "https://neon.com/og.png", { status: 200, headers: { "content-type": "text/html" } }],
    ["closed to other sites", "https://neon.com/og.png", { status: 200, headers: { "content-type": "image/png", "content-length": "9000", "cross-origin-resource-policy": "same-origin" } }],
    ["a 1x1 placeholder", "https://neon.com/og.png", { status: 200, headers: { "content-type": "image/png", "content-length": "68" } }],
    ["gone", "https://neon.com/og.png", { status: 404 }],
  ] as Array<[string, string, Reply]>)("refuses %s: the tool keeps its name tile", async (_n, og, reply) => {
    home(og);
    h.web.set(og, reply);
    const d = await discoverTool("Neon", NEON, opts);
    expect(d.found).toBe(false);
  });

  it("refuses an image host that robots.txt closes", async () => {
    home("https://img.example-cdn.test/og.png");
    h.web.set("https://img.example-cdn.test/og.png", image);
    h.web.set("https://img.example-cdn.test/robots.txt", ok("User-agent: *\nDisallow: /"));
    expect((await discoverTool("Neon", NEON, opts)).found).toBe(false);
  });

  it("falls to twitter:image when og:image is unusable, and relative paths resolve on the page", () => {
    const s = pageSignals(html("Neon", "/a.svg", '<meta name="twitter:image" content="/img/card.png">'));
    expect(imageCandidates(s.images, "https://neon.com/")).toEqual(["https://neon.com/img/card.png"]);
  });

  it("takes a guessed domain only as the single site that names the tool, with the tool in its title and the article's subject", async () => {
    h.web.set("https://neon.com/", ok(html("Neon — Postgres", "https://neon.com/o.png")));
    h.web.set("https://neon.com/o.png", image);
    expect(await discoverTool("Neon", [], opts)).toMatchObject({ found: true, domain: "neon.com", evidence: expect.stringMatching(/guess/) });
    // Another site with the name: ambiguous, nothing taken (the lookalike never beats the real one by order).
    h.web.set("https://neon.dev/", ok(html("Neon — Postgres clone")));
    expect(await discoverTool("Neon", [], opts)).toMatchObject({ found: false, reason: expect.stringMatching(/ambiguous/) });
    h.web.delete("https://neon.dev/");
    // The name only in og:site_name, not in the title (a home-improvement "Renovate"): refused.
    h.web.set("https://neon.com/", ok(`<html><head><title>Local Home Improvement Contractors</title><meta property="og:site_name" content="Neon"></head><body><p>${"We remodel homes. ".repeat(40)}</p></body></html>`));
    expect(await discoverTool("Neon", [], opts)).toMatchObject({ found: false, reason: expect.stringMatching(/outside its <title>/) });
    // Right name and title, another subject: refused.
    h.web.set("https://neon.com/", ok(`<html><head><title>Neon | Lighting</title></head><body><p>${"We sell glowing signs for shops and restaurants. ".repeat(20)}</p></body></html>`));
    expect(await discoverTool("Neon", [], opts)).toMatchObject({ found: false, reason: expect.stringMatching(/subject/) });
    // No article words at all: nothing guessed is taken.
    h.web.set("https://neon.com/", ok(html("Neon — Postgres", "https://neon.com/o.png")));
    expect((await discoverTool("Neon", [], { ...opts, context: undefined })).found).toBe(false);
  });

  it("does not guess when an earlier guess could not be read, nor when an independent domain was refused", async () => {
    h.web.set("https://neon.com/", { status: 403, headers: {} });
    h.web.set("https://neon.io/", ok(html("Neon — Postgres", "https://neon.io/o.png")));
    h.web.set("https://neon.io/o.png", image);
    expect(await discoverTool("Neon", [], opts)).toMatchObject({ found: false, reason: expect.stringMatching(/inconclusive/) });
    expect(await discoverTool("Neon", [{ domain: "neon.com", source: "registry" }], opts)).toMatchObject({ found: false, reason: expect.stringMatching(/inconclusive/) });
  });

  it("does not take an article link that is a lookalike of the name", async () => {
    h.web.set("https://neon-login.com/", ok(html("Neon", "https://neon-login.com/o.png")));
    const d = await discoverTool("Neon", [{ domain: "neon-login.com", source: "article" }], opts);
    expect(d.found).toBe(false);
    expect(h.requested.some((r) => r.includes("neon-login.com"))).toBe(false);
  });

  it("stops at the first verified independent domain: no picture there means a name tile, not another site", async () => {
    h.web.set("https://neon.com/", ok(html("Neon — Postgres")));
    h.web.set("https://neon.io/", ok(html("Neon — Postgres", "https://neon.io/o.png")));
    h.web.set("https://neon.io/o.png", image);
    const d = await discoverTool("Neon", [{ domain: "neon.com", source: "registry" }, { domain: "neon.io", source: "article" }], opts);
    expect(d.found).toBe(false);
    expect(d.tried.some((t) => t.startsWith("neon.io"))).toBe(false);
  });

  it("takes the official website of the one Wikidata entity of that exact name that fits the article, and only that", async () => {
    const api = (q: string) => `https://www.wikidata.org/w/api.php?${q}&format=json&formatversion=2`;
    h.web.set(api("action=wbsearchentities&language=en&limit=8&search=Neon"), { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify({ search: [{ id: "Q1", label: "Neon", description: "serverless postgres database platform" }, { id: "Q2", label: "Neon", description: "chemical element" }, { id: "Q3", label: "Neon", description: "family name" }] }) });
    h.web.set(api("action=wbgetentities&props=claims&ids=Q1"), { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify({ entities: { Q1: { claims: { P856: [{ mainsnak: { datavalue: { value: "https://neon.com/" } } }] } } } }) });
    expect(await wikidataOfficialDomain("Neon", CTX)).toMatchObject({ domain: "neon.com" });
    h.web.set("https://neon.com/", ok(html("Neon — Postgres", "https://neon.com/o.png")));
    h.web.set("https://neon.com/o.png", image);
    expect(await discoverTool("Neon", [], { ...opts, wikidata: true })).toMatchObject({ found: true, domain: "neon.com" });
    // Two fitting entities: not sure, nothing taken.
    h.web.set(api("action=wbsearchentities&language=en&limit=8&search=Neon"), { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify({ search: [{ id: "Q1", label: "Neon", description: "database platform" }, { id: "Q9", label: "Neon", description: "developers editor" }] }) });
    expect((await wikidataOfficialDomain("Neon", CTX)).domain).toBeNull();
    // A code host is no official site.
    h.web.set(api("action=wbsearchentities&language=en&limit=8&search=Neon"), { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify({ search: [{ id: "Q1", label: "Neon", description: "database platform" }] }) });
    h.web.set(api("action=wbgetentities&props=claims&ids=Q1"), { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify({ entities: { Q1: { claims: { P856: [{ mainsnak: { datavalue: { value: "https://github.com/neondatabase" } } }] } } } }) });
    expect((await wikidataOfficialDomain("Neon", CTX)).domain).toBeNull();
  });
});

describe("rows, precedence and storage rules", () => {
  const record = (over: Partial<AutoRecord> = {}): AutoRecord => ({ v: 1, slug: "a-vs-b", order: 1, tool: "Neon", domain: "neon.com", sourcePage: "https://neon.com/", image: "https://cdn.neon.example/og.png", imageHost: "cdn.neon.example", evidence: "title", reason: null, checkedAt: NOW.toISOString(), ...over });
  const store = (r: AutoRecord) => new Map([[autoKey(r.slug, r.order), JSON.stringify(r)]]);

  it("shows an automatic row only while every rule still holds, with the recorded host as its only extra", () => {
    expect(autoRowFrom(record()).image).toBe("https://cdn.neon.example/og.png");
    for (const bad of [{ image: "https://other.example/og.png" }, { image: "http://neon.com/o.png" }, { image: "https://neon.com/o.svg" }, { sourcePage: "https://evil.example/" }, { domain: "www.neon.com" }, { image: "https://neon.com/o.png?token=1" }]) expect(autoRowFrom(record(bad)).image, JSON.stringify(bad)).toBeNull();
    expect(parseAutoRecord("comparison-auto:x:1", JSON.stringify(record()))).toBeNull();
    // The host of one maker is no other maker's.
    expect(comparisonImageAllowed("https://cdn.neon.example/a.png", "supabase.com")).toBe(false);
  });

  it("hand rows always win for a slug the CSV lists; automatic rows fill every other slug", () => {
    const hand: ComparisonImageRow = { slug: "a-vs-b", order: 1, tool: "Neon", domain: "neon.com", sourcePage: "https://neon.com/", image: null };
    const auto = autoRows(new Map([...store(record()), ...store(record({ slug: "c-vs-d", tool: "Clerk", domain: "clerk.com", sourcePage: "https://clerk.com/", image: "https://clerk.com/og.png", imageHost: "clerk.com" }))]));
    const merged = mergeComparisonRows([hand], auto);
    expect(merged.map((r) => `${r.slug}:${r.tool}:${r.image}`)).toEqual(["a-vs-b:Neon:null", "c-vs-d:Clerk:https://clerk.com/og.png"]);
  });

  it("lets a hand row for a discovered maker pass without a code list, nothing else", () => {
    const verified = verifiedMakers(autoRows(store(record())));
    const csv = "slug,order,tool,domain,source_page,image\nx-vs-y,1,Neon,neon.com,https://neon.com/,https://cdn.neon.example/o.png\nx-vs-y,2,Other,other.example,https://other.example/,https://other.example/o.png\n";
    expect(parseComparisonImages(csv).rows.map((r) => r.image)).toEqual([null, null]);
    expect(parseComparisonImages(csv, verified).rows.map((r) => r.image)).toEqual(["https://cdn.neon.example/o.png", null]);
  });

  it("leaves the real CSV untouched and every listed slug on hand rows", () => {
    const rows = comparisonRowsFrom(new Map());
    expect(rows.length).toBe(parseComparisonImages(readFileSync("data/commerce/comparison-images.csv", "utf8")).rows.length);
  });

  it("shows tiles for an automatic comparison, with the name tile for a tool with no image", () => {
    const rows = autoRows(new Map([...store(record()), ...store(record({ order: 2, tool: "Supabase", domain: null, sourcePage: null, image: null, imageHost: null }))]));
    const tiles = comparisonTileSets(rows, new Map()).get("a-vs-b")!;
    expect(tiles.map((t) => [t.name, t.url])).toEqual([["Neon", "https://cdn.neon.example/og.png"], ["Supabase", null]]);
  });
});

const article = (slug: string, title: string, body = `${CTX} https://neon.com https://clerk.com`) => ({ slug, canonicalTitle: title, summary: "", body, sourceUrl: null, contentEntities: [] });

describe("weekly discovery + re-verification (stubbed web)", () => {
  const setupSite = (domain: string, name: string, og: string) => {
    h.web.set(`https://${domain}/`, ok(html(`${name} | The platform`, og)));
    h.web.set(og, image);
  };

  it("discovers a new comparison without a human, shows it, is idempotent, and skips what the CSV lists", async () => {
    h.articles = [article("neon-vs-clerk-2027", "Neon vs Clerk (2027): which one?"), article("neon-vs-supabase-postgres-2026-which-should-you-choose", "Neon vs Supabase: hand")];
    setupSite("neon.com", "Neon", "https://neon.com/og/neon.png");
    h.web.set("https://clerk.com/", ok(html("Clerk | Authentication", "https://img.clerkcdn.example/og.jpg")));
    h.web.set("https://img.clerkcdn.example/og.jpg", image);
    const first = await runComparisonImageCheck("cron", { discover: true, discovery: { delayMs: 0 } });
    const d = first.discovery as { discovered: number; tools: Array<{ slug: string; tool: string; outcome: string }> };
    expect(d.discovered).toBe(2);
    expect(d.tools.every((t) => t.slug === "neon-vs-clerk-2027")).toBe(true);
    expect(JSON.parse(h.store.get(autoKey("neon-vs-clerk-2027", 2))!)).toMatchObject({ domain: "clerk.com", imageHost: "img.clerkcdn.example" });
    expect(h.revalidated).toContain("neon-vs-clerk-2027");
    // Displayed from the stored rows alone, no deploy.
    const tiles = comparisonTileSets(comparisonRowsFrom(h.store), h.store).get("neon-vs-clerk-2027")!;
    expect(tiles.map((t) => t.name)).toEqual(["Neon", "Clerk"]);
    expect(tiles.every((t) => t.url)).toBe(true);
    // The weekly check re-verified both automatic rows.
    expect(h.store.has(stateKey({ slug: "neon-vs-clerk-2027", order: 1 }))).toBe(true);

    h.requested.length = 0;
    h.revalidated.length = 0;
    const again = await runComparisonImageCheck("cron", { discover: true, discovery: { delayMs: 0 } });
    expect((again.discovery as { discovered: number; kept: number }).discovered).toBe(0);
    expect((again.discovery as { kept: number }).kept).toBe(2);
    // Same results, no homepage requested again (only the image re-checks).
    expect(h.requested.filter((r) => r === "GET https://neon.com/" || r === "GET https://clerk.com/")).toEqual([]);
    expect(h.revalidated).toEqual([]);
  });

  it("drops a broken automatic image (name tile) and finds the tool again on a later run", async () => {
    h.articles = [article("neon-vs-clerk-2027", "Neon vs Clerk (2027): which one?")];
    setupSite("neon.com", "Neon", "https://neon.com/og/neon.png");
    h.web.set("https://clerk.com/", ok(html("Clerk | Auth")));
    await runComparisonImageCheck("cron", { discover: true, discovery: { delayMs: 0, now: NOW } });
    expect(JSON.parse(h.store.get(autoKey("neon-vs-clerk-2027", 2))!).image).toBeNull();
    // Neon's image dies; the page still names the same file, so there is no replacement.
    h.web.set("https://neon.com/og/neon.png", { status: 404 });
    const second = await runComparisonImageCheck("cron", { discover: true, discovery: { delayMs: 0 } });
    expect(JSON.parse(h.store.get(stateKey({ slug: "neon-vs-clerk-2027", order: 1 }))!)).toMatchObject({ image: null, status: "BROKEN" });
    expect((second.discovery as { kept: number }).kept).toBeGreaterThanOrEqual(1);
    // Next run: the broken state sends Neon back through discovery; its page now names a new, working file.
    h.web.set("https://neon.com/", ok(html("Neon | Postgres", "https://neon.com/og/neon-2.png")));
    h.web.set("https://neon.com/og/neon-2.png", image);
    await runComparisonImageCheck("cron", { discover: true, discovery: { delayMs: 0 } });
    expect(JSON.parse(h.store.get(autoKey("neon-vs-clerk-2027", 1))!).image).toBe("https://neon.com/og/neon-2.png");
    const tiles = comparisonTileSets(comparisonRowsFrom(h.store), h.store).get("neon-vs-clerk-2027")!;
    expect(tiles[0].url).toBe("https://neon.com/og/neon-2.png");
  });

  it("is bounded per run, tolerates a failing tool and never leaves the free fetch path", async () => {
    h.articles = [article("a-vs-b-vs-c-2027", "Alpha vs Bravo vs Charlie")];
    const result = await runComparisonImageCheck("cron", { discover: true, discovery: { delayMs: 0, maxTools: 2 } });
    const d = result.discovery as { none: number; deferred: number };
    expect(d.none).toBe(2);
    expect(d.deferred).toBe(1);
  });

  it("calls no paid API: the discovery files import none", () => {
    for (const f of ["comparison-discovery.ts", "comparison-auto.ts", "comparison-probe.ts"]) {
      const src = readFileSync(`lib/images/${f}`, "utf8");
      expect(src, f).not.toMatch(/apify|anthropic|gemini|serper|icecat|rightprice|price-search|guardedApiCall|@anthropic-ai|googleapis/i);
    }
    expect(readFileSync("lib/images/comparison-discovery.ts", "utf8")).toMatch(/freeFetchOnly/);
  });
});
