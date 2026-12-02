import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { parseSeedList } from "@/lib/commerce/reviewed-price/mapping";
import { GONE_CODES, isGoneRecord } from "@/lib/commerce/reviewed-price/page-gone";
import { parseComparisonImages } from "@/lib/images/comparison-images";
import { csvCandidates, isSoftwareCategory, makerLabel, makerLinkFor, storedCandidates, toolLinksFor, type MakerCandidate } from "@/lib/public/maker-link";
import { PlainLinks, ToolLinks } from "@/components/where-to-buy";

const SITE = "https://made4buyers.com";
const c = (url: string, source: MakerCandidate["source"] = "csv", officialImage = false): MakerCandidate => ({ url, source, officialImage });
const link = (candidates: MakerCandidate[], over: Partial<Parameters<typeof makerLinkFor>[0]> = {}) => makerLinkFor({ software: false, candidates, siteUrl: SITE, ...over });

describe("makerLinkFor", () => {
  it("builds a plain maker link, strips tracking and keeps the parameters a row needs", () => {
    expect(link([c("https://aersf.com/products/sports-duffel?country=US&utm_source=x&ref=y#top")])).toMatchObject({ url: "https://aersf.com/products/sports-duffel?country=US", merchant: "aersf.com", label: "Buy at the maker (aersf.com)", kind: "official" });
    expect(link([c("https://www.peakdesign.com/global/products/city-crescent?Color=Black&Size=6L&gclid=1")])?.url).toBe("https://www.peakdesign.com/global/products/city-crescent?Color=Black&Size=6L");
  });

  it("uses mapping before the automatic row before the CSV row", () => {
    const stored = new Map([
      ["reviewed-price-url:p1", JSON.stringify({ url: "https://maker.example/mapped" })],
      ["reviewed-price-auto:p1", JSON.stringify({ url: "https://maker.example/auto" })],
    ]);
    const cands = [...storedCandidates(stored, "p1"), c("https://maker.example/csv")];
    expect(cands.map((x) => x.source)).toEqual(["mapping", "auto", "csv"]);
    expect(link(cands)).toMatchObject({ url: "https://maker.example/mapped", source: "mapping" });
    expect(link(cands.slice(1))).toMatchObject({ url: "https://maker.example/auto", source: "auto" });
    expect(link(cands.slice(2))).toMatchObject({ source: "csv" });
    expect(storedCandidates(new Map([["reviewed-price-auto:p1", "not json"]]), "p1")).toEqual([]);
  });

  it("falls through a candidate that is not a valid public https page", () => {
    for (const bad of ["http://maker.example/p", "https://127.0.0.1/p", "https://localhost/p", "https://maker.example:3000/p", "https://www.sovrn.co/x", "https://made4buyers.com/p", "https://maker.example/a.pdf", "javascript:alert(1)", "not a url"]) {
      expect(link([c(bad)]), bad).toBeNull();
      expect(link([c(bad), c("https://maker.example/ok")])?.url, bad).toBe("https://maker.example/ok");
    }
  });

  it("hides a page recorded gone (404, 410, DNS) and moves to the next candidate; a 403 or robots block leaves no record, so the link stays", () => {
    expect(link([c("https://maker.example/p")], { goneUrls: ["https://www.maker.example/p?utm_source=x"] })).toBeNull();
    expect(link([c("https://maker.example/p", "mapping"), c("https://maker.example/q")], { goneUrls: ["https://maker.example/p"] })?.url).toBe("https://maker.example/q");
    for (const code of ["HTTP_404", "HTTP_410", "DNS_FAILURE"]) expect(GONE_CODES.test(code)).toBe(true);
    for (const code of ["HTTP_403", "ROBOTS_DISALLOWED", "HTTP_500", "TIMEOUT", "NETWORK"]) expect(GONE_CODES.test(code), code).toBe(false);
    expect(isGoneRecord({ url: "https://a.example/", code: "HTTP_404", at: "x" })).toBe(true);
    expect(isGoneRecord({ url: "https://a.example/", code: "HTTP_403", at: "x" })).toBe(false);
    expect(link([c("https://maker.example/p")], { goneUrls: [] })).not.toBeNull();
  });

  it("leaves an offer or plain link that already goes to the maker's domain or page as it is", () => {
    expect(link([c("https://www.frame.work/products/laptop13")], { takenDomains: ["frame.work"] })).toBeNull();
    expect(link([c("https://frame.work/products/laptop13")], { takenUrls: ["https://www.frame.work/products/laptop13?utm_source=x"] })).toBeNull();
    expect(link([c("https://frame.work/products/laptop13")], { takenDomains: ["amazon.com"] })).not.toBeNull();
  });

  it("words the label by kind and sends a software image-only row's press/support page to the maker's site", () => {
    expect(makerLabel("a.com", false)).toBe("Buy at the maker (a.com)");
    expect(makerLabel("a.com", true)).toBe("Official site (a.com)");
    expect(link([c("https://clickup.com/")], { software: true })?.label).toBe("Official site (clickup.com)");
    expect(link([c("https://nordvpn.com/press-area/", "csv", true)], { software: true })?.url).toBe("https://nordvpn.com/");
    expect(link([c("https://support.monday.com/hc/en-us/articles/115005317249-The-basics-of-a-board", "csv", true)], { software: true })?.url).toBe("https://monday.com/");
    expect(link([c("https://www.zoho.com/projects/", "csv", true)], { software: true })?.url).toBe("https://www.zoho.com/projects/");
    // Hardware keeps its page whatever the mode.
    expect(link([c("https://eu.ugreen.com/products/75666", "csv", true)])?.url).toBe("https://eu.ugreen.com/products/75666");
    expect(isSoftwareCategory("security-software")).toBe(true);
    expect(isSoftwareCategory("accessories")).toBe(false);
    expect(isSoftwareCategory(null)).toBe(false);
  });
});

describe("the owner list and comparison files", () => {
  const slugs = [...new Set(parseSeedList(readFileSync("data/commerce/reviewed-product-urls.csv", "utf8")).map((r) => r.ref))];

  it("every one of the 34 reviewed products has a CSV row that yields a link, in every mode", () => {
    expect(slugs).toHaveLength(34);
    for (const s of slugs) expect(makerLinkFor({ software: false, candidates: csvCandidates(s), siteUrl: SITE }), s).not.toBeNull();
    expect(csvCandidates("no-such-review")).toEqual([]);
  });

  it("a comparison gets one plain link per tool with a verified official page, none for a tool without one", () => {
    const { rows } = parseComparisonImages(readFileSync("data/commerce/comparison-images.csv", "utf8"));
    const slug = "doppler-vs-infisical-vs-1password-secrets-2026";
    expect(toolLinksFor(rows, slug, SITE).map((l) => l.tool)).toEqual(["Doppler", "Infisical", "1Password"]);
    expect(toolLinksFor(rows, "6-best-panasonic-electric-shavers-for-every-budget", SITE)).toHaveLength(1);
    // A maker's own domain that an asset-CDN rule would refuse (Cloudflare) is still its own page.
    expect(toolLinksFor(rows, "vercel-vs-cloudflare-pages-2026-speed-pricing-dx", SITE).map((l) => l.tool)).toEqual(["Vercel", "Cloudflare Pages"]);
    // A logo folder in a repository is not a place to get the tool.
    expect(toolLinksFor(rows, "tmux-vs-zellij-vs-wezterm-vs-screen-2026", SITE).map((l) => l.tool)).toEqual(["Zellij", "WezTerm", "GNU Screen"]);
    expect(toolLinksFor(rows, "not-a-comparison", SITE)).toEqual([]);
    expect(toolLinksFor([{ slug: "x", order: 1, tool: "A", domain: "a.example", sourcePage: null, image: null }], "x", SITE)).toEqual([]);
  });
});

describe("rendering", () => {
  const maker = { url: "https://aersf.com/products/sports-duffel?country=US", label: "Buy at the maker (aersf.com)", merchant: "aersf.com", kind: "official" as const };

  it("a review with no offers shows the maker link as a plain new-tab link, no price", () => {
    const html = renderToStaticMarkup(createElement(PlainLinks, { links: [maker], hasOffers: false }));
    expect(html).toContain("<h3>Where to buy</h3>");
    expect(html).toContain('href="https://aersf.com/products/sports-duffel?country=US" rel="nofollow noopener" target="_blank"');
    expect(html).toContain("Buy at the maker (aersf.com)");
    expect(html).toContain('<span class="visually-hidden"> (opens in a new tab)</span>');
    expect(html).not.toMatch(/\$|price|\/go\//i);
    expect(html).not.toContain(" · aersf.com");
  });

  it("with offers the heading is \"More places to look\"; no links renders nothing", () => {
    expect(renderToStaticMarkup(createElement(PlainLinks, { links: [maker], hasOffers: true }))).toContain("<h3>More places to look</h3>");
    expect(renderToStaticMarkup(createElement(PlainLinks, { links: [], hasOffers: false }))).toBe("");
  });

  it("plain retailer links keep the exact markup they had before, so an offer review's panel is unchanged", () => {
    const html = renderToStaticMarkup(createElement(PlainLinks, { links: [{ url: "https://shop.retailer.test/p/fw13?color=black", label: "View at retailer.test", merchant: "retailer.test", kind: "retailer" }, { url: "https://nordvpn.com/", label: "Official site", merchant: "nordvpn.com", kind: "official" }], hasOffers: true }));
    expect(html).toBe('<div class="where-to-buy"><h3>More places to look</h3><ul><li><a href="https://shop.retailer.test/p/fw13?color=black" rel="nofollow noopener" target="_blank">View at retailer.test<span class="visually-hidden"> (opens in a new tab)</span></a></li><li><a href="https://nordvpn.com/" rel="nofollow noopener" target="_blank">Official site<span class="visually-hidden"> (opens in a new tab)</span></a><span class="small muted"> · nordvpn.com</span></li></ul><p class="small muted">Links go to the retailer or the maker’s site.</p></div>');
  });

  it("a comparison lists one link per verified tool, each with its name", () => {
    const html = renderToStaticMarkup(createElement(ToolLinks, { links: [{ tool: "Clerk", url: "https://clerk.com/", merchant: "clerk.com" }, { tool: "Auth0", url: "https://auth0.com/", merchant: "auth0.com" }] }));
    expect(html).toContain("<h3>Where to get each tool</h3>");
    expect(html.match(/<a /g)).toHaveLength(2);
    expect(html.match(/rel="nofollow noopener" target="_blank"/g)).toHaveLength(2);
    expect(html.match(/\(opens in a new tab\)/g)).toHaveLength(2);
    expect(html).toContain(">Clerk<");
    expect(renderToStaticMarkup(createElement(ToolLinks, { links: [] }))).toBe("");
  });
});
