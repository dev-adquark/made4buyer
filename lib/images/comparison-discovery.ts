import { decodeEntities, jsonLdBlocks, LOGO_USER_AGENT } from "@/lib/net/page-parts";
import { freeFetchOnly } from "@/lib/net/outbound-block";
import { checkRobots } from "@/lib/net/robots";
import { safeFetch } from "@/lib/net/safe-fetch";
import { registrableDomain } from "@/lib/products/page-extract";
import { probeComparisonImage } from "./comparison-probe";

/**
 * Automatic official-image discovery for ONE compared tool: free, deterministic, verifiable. No search
 * engine, no AI, no paid API (the whole thing runs inside freeFetchOnly, which refuses every paid call).
 *
 *  1. Where the official domain comes from, in order: the brand registry (the brand named exactly like
 *     the tool), the domain the ARTICLE ITSELF links or names, and the official-website claim of the
 *     one Wikidata entity labelled exactly like the tool whose description fits the article. Only when
 *     none of those names a site, deterministic guesses (<name>.com/.io/.dev/.ai/.org/.app, hyphen or
 *     not) are tried, under STRICTER rules, because a live dry run showed lookalikes (a home-improvement
 *     "Renovate", a download-clone "iTerm2.dev") whose pages look right: a guess is taken only when it is
 *     the single domain that names the tool, none of the guesses before it went unanswered, its <title>
 *     itself begins with the tool's name, and its page shares the article's subject words.
 *  2. That domain is accepted ONLY when its homepage (robots.txt respected, HTTP 200, no hop to another
 *     registrable domain, not a parking page, no bot challenge) names exactly this tool in its <title>,
 *     og:site_name, <h1> or JSON-LD name.
 *  3. The image is that page's og:image / twitter:image: an https, token-free, non-SVG raster that loads
 *     as image/* for a visitor coming from made4buyers.com. Its host is recorded: that exact host is the
 *     only extra one the row is allowed.
 * Nothing found -> a reason, and the tool keeps its plain name tile.
 */

export type DomainHint = { domain: string; source: "registry" | "article" | "wikidata" };

export type Verified = {
  domain: string;
  /** The official page the image is published on (the homepage after redirects). */
  sourcePage: string;
  /** The text that named the tool, and where. */
  evidence: string;
};

export type Discovery =
  | { found: true; tool: string; domain: string; sourcePage: string; image: string; imageHost: string; evidence: string; tried: string[] }
  | { found: false; tool: string; reason: string; tried: string[] };

/** Words a maker's own domain may add to its name ("getunleash.io", "linearapp.com"): only for a domain the article itself links. */
const LABEL_EXTRAS = /^(get|use|try|go|the)?(hq|app|labs|dev|io|ai|cloud|hub)?$/;
const PAGE_BYTES = 4_000_000;
const PAGE_TIMEOUT_MS = 10_000;

export const norm = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "");
const words = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").split(/[^a-z0-9]+/).filter(Boolean);

/** Hosts that are never a tool's own: stock, aggregators, code hosts, social networks, shops and app stores. */
export const NEVER_OFFICIAL = new Set([
  "pexels.com", "unsplash.com", "shutterstock.com", "gettyimages.com", "istockphoto.com", "pixabay.com", "adobe.com", "wikipedia.org", "wikimedia.org", "github.com", "gitlab.com", "bitbucket.org",
  "google.com", "youtube.com", "facebook.com", "twitter.com", "x.com", "linkedin.com", "reddit.com", "medium.com", "amazon.com", "ebay.com", "g2.com", "capterra.com", "trustpilot.com", "producthunt.com",
  "npmjs.com", "pypi.org", "apple.com", "play.google.com", "sourceforge.net", "alternativeto.net", "slashdot.org", "stackshare.io",
]);

/** The domain a tool name spells out ("Trigger.dev" -> trigger.dev), else null. */
function literalDomain(name: string): string | null {
  const m = /^\s*([a-z0-9][a-z0-9-]*\.(?:[a-z]{2,10}))\s*$/i.exec(name);
  return m ? m[1].toLowerCase() : null;
}

/**
 * The independent domains to try, in order (registry, Wikidata, article), each only when it can be the
 * tool's: a registry or Wikidata domain was matched to the tool by name already; an article's domain
 * must also SPELL the tool (leading label = the name, or the name with get/use/-hq/-app around it).
 * A domain the article links that does not spell the tool (a news site, a lookalike) is dropped.
 */
export function domainCandidates(tool: string, hints: readonly DomainHint[] = []): Array<{ domain: string; source: DomainHint["source"] }> {
  const out: Array<{ domain: string; source: DomainHint["source"] }> = [];
  const key = norm(tool);
  const rank = { registry: 0, wikidata: 1, article: 2 } as const;
  for (const h of [...hints].sort((a, b) => rank[a.source] - rank[b.source])) {
    const domain = registrableDomain(h.domain.toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, ""));
    if (!domain || out.some((o) => o.domain === domain)) continue;
    const label = domain.split(".")[0].replace(/-/g, "");
    const spelled = label === key || (label.startsWith(key) && LABEL_EXTRAS.test(label.slice(key.length))) || (label.endsWith(key) && /^(get|use|try)$/.test(label.slice(0, label.length - key.length))) || literalDomain(tool) === domain;
    if (h.source !== "article" || spelled) out.push({ domain, source: h.source });
  }
  return out;
}

const META = /<meta\b[^>]*>/gi;
const attr = (tag: string, name: string) => new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(tag)?.slice(1).find((v) => v !== undefined);

/** The page's own text signals, decoded: title, site name, first h1, JSON-LD names, and every image meta in order. */
export function pageSignals(html: string): { title: string | null; siteName: string | null; h1: string | null; ldNames: string[]; images: string[]; text: string } {
  const meta: Record<string, string[]> = {};
  for (const m of html.matchAll(META)) {
    const key = (attr(m[0], "property") ?? attr(m[0], "name") ?? "").trim().toLowerCase();
    const content = attr(m[0], "content");
    if (key && content != null) (meta[key] ??= []).push(decodeEntities(content.trim()));
  }
  const strip = (s: string) => decodeEntities(s.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
  const title = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1];
  const h1 = /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(html)?.[1];
  const ldNames: string[] = [];
  const walk = (node: unknown, depth = 0) => {
    if (!node || typeof node !== "object" || depth > 4) return;
    if (Array.isArray(node)) return void node.forEach((n) => walk(n, depth + 1));
    const o = node as Record<string, unknown>;
    const type = [o["@type"]].flat().map(String).join(" ");
    if (/Organization|WebSite|SoftwareApplication|Corporation|Brand|WebApplication/i.test(type) && typeof o.name === "string") ldNames.push(o.name.trim());
    if (Array.isArray(o["@graph"])) walk(o["@graph"], depth + 1);
  };
  jsonLdBlocks(html).forEach((b) => walk(b));
  const images = ["og:image:secure_url", "og:image", "twitter:image", "twitter:image:src"].flatMap((k) => meta[k] ?? []).filter(Boolean);
  const text = [meta.description?.[0], meta["og:description"]?.[0], strip(html.replace(/<(script|style|noscript)\b[\s\S]*?<\/\1>/gi, " "))].filter(Boolean).join(" ").slice(0, 6_000);
  return { title: title ? strip(title) : null, siteName: meta["og:site_name"]?.[0] ?? meta["application-name"]?.[0] ?? null, h1: h1 ? strip(h1) : null, ldNames, images, text };
}

const PARKING = /(domain\s+(name\s+)?(is\s+)?for\s+sale|buy\s+this\s+domain|this\s+domain\s+(may\s+be|is)\s+(for\s+sale|available)|domain\s+parking|parked\s+(domain|free)|is\s+available\s+for\s+purchase|hugedomains|afternic|sedo\.com|dan\.com\/buy|make\s+an\s+offer\s+(on|for)\s+this\s+domain|related\s+searches|sponsored\s+listings)/i;
const CHALLENGE = /(just a moment|attention required|verify you are (a )?human|checking your browser|enable javascript and cookies|ddos protection by|access denied|pardon our interruption)/i;

/** Whether `text` begins with the tool's name as a whole word (or equals it): "Neon — Serverless Postgres", "Trigger.dev | ...". */
export function startsWithTool(text: string, tool: string): boolean {
  const w = words(tool);
  if (!w.length) return false;
  const phrase = w.map((x) => x.replace(/[^a-z0-9]/g, "")).join("[\\s._-]*");
  const t = text.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").trim().replace(/^(?:home|welcome to|the)\s*[:|–—-]?\s*/, "");
  return new RegExp(`^(?:${phrase})(?![a-z0-9])`, "i").test(t);
}

/** Where on a page the tool is named as itself, or null: a title/h1/site name that begins with it or has a segment that is exactly it, or a JSON-LD organisation name equal to it. */
export function toolEvidence(signals: ReturnType<typeof pageSignals>, tool: string): string | null {
  const exact = (s: string) => norm(s) === norm(tool);
  const segments = (s: string) => s.split(/\s+[|–—·•:-]\s+|\s*[|–—·•]\s*/).map((x) => x.trim()).filter(Boolean);
  if (signals.siteName && (exact(signals.siteName) || startsWithTool(signals.siteName, tool))) return `og:site_name "${signals.siteName}"`;
  const ld = signals.ldNames.find((n) => exact(n) || startsWithTool(n, tool));
  if (ld) return `JSON-LD name "${ld}"`;
  if (signals.title && (startsWithTool(signals.title, tool) || segments(signals.title).some(exact))) return `title "${signals.title.slice(0, 100)}"`;
  if (signals.h1 && (exact(signals.h1) || startsWithTool(signals.h1, tool))) return `h1 "${signals.h1.slice(0, 100)}"`;
  return null;
}

type PageRead = { ok: true; finalUrl: string; html: string } | { ok: false; reason: string; refused?: boolean };

async function readHomepage(domain: string, host: string): Promise<PageRead> {
  const url = `https://${host}/`;
  const permitted = (u: URL) => u.protocol === "https:" && registrableDomain(u.hostname) === domain;
  return freeFetchOnly(permitted, async () => {
    const robots = await checkRobots(url).catch(() => ({ allowed: false, reason: "robots.txt could not be read" }));
    if (!robots.allowed) return { ok: false, reason: `robots.txt: ${robots.reason ?? "disallows the homepage"}`, refused: true };
    const res = await safeFetch(url, { headers: { "User-Agent": LOGO_USER_AGENT(), Accept: "text/html,application/xhtml+xml" }, timeoutMs: PAGE_TIMEOUT_MS, maxRedirects: 4, standardPortsOnly: true, readBody: true, maxBytes: PAGE_BYTES });
    if (res.error) return { ok: false, reason: res.error.kind === "BLOCKED_HOST" ? "redirects to another registrable domain" : `${res.error.kind}`, refused: res.error.kind === "BLOCKED_HOST" };
    if (res.headers["cf-mitigated"]) return { ok: false, reason: "bot challenge", refused: true };
    if (res.status === 401 || res.status === 403 || res.status === 429) return { ok: false, reason: `HTTP ${res.status} (refused, not worked around)`, refused: true };
    if (res.status !== 200) return { ok: false, reason: `HTTP ${res.status}` };
    const type = (res.headers["content-type"] ?? "text/html").toLowerCase();
    if (!/html/.test(type)) return { ok: false, reason: `content-type "${type.split(";")[0]}"` };
    // Every hop stays on the candidate's registrable domain (a redirect elsewhere is another site).
    const hops = [...res.chain.map((c) => c.url), res.finalUrl];
    const away = hops.find((h) => { try { return registrableDomain(new URL(h).hostname) !== domain; } catch { return true; } });
    if (away) return { ok: false, reason: "redirects to another registrable domain", refused: true };
    if (new URL(res.finalUrl).protocol !== "https:") return { ok: false, reason: "final address is not https" };
    return { ok: true, finalUrl: res.finalUrl, html: res.body ?? "" };
  });
}

/** Whether `domain`'s homepage is verifiably this tool's own. */
export async function verifyDomain(domain: string, tool: string): Promise<{ ok: true; verified: Verified; html: string } | { ok: false; reason: string }> {
  let last = "unreachable";
  for (const host of [domain, `www.${domain}`]) {
    const read = await readHomepage(domain, host);
    if (!read.ok) {
      last = read.reason;
      if (read.refused) return { ok: false, reason: read.reason };
      continue;
    }
    const s = pageSignals(read.html);
    if (CHALLENGE.test(s.title ?? "") || CHALLENGE.test(s.text.slice(0, 400))) return { ok: false, reason: "bot challenge page" };
    if (PARKING.test(s.title ?? "") || PARKING.test(s.text) || (s.text.length < 200 && !s.images.length && !s.ldNames.length)) return { ok: false, reason: "parking or for-sale page" };
    const evidence = toolEvidence(s, tool);
    if (!evidence) return { ok: false, reason: `the homepage does not name "${tool}" (title "${(s.title ?? "").slice(0, 80)}")` };
    return { ok: true, verified: { domain, sourcePage: read.finalUrl, evidence }, html: read.html };
  }
  return { ok: false, reason: last };
}

const SECRET_PARAM = /token|secret|signature|credential|password|session|^(sig|key|api[-_]?key|auth|authorization|jwt|policy|expires|hmac)$|^x-(amz|goog)-/i;
const NOT_A_PICTURE = /favicon|sprite|placeholder|\bpixel\b|1x1|blank\.|spacer|default[-_]?avatar/i;

/** The page's og:image/twitter:image, as an https, token-free raster address on a real host, in the page's own order. */
export function imageCandidates(images: readonly string[], pageUrl: string): string[] {
  const out: string[] = [];
  for (const raw of images) {
    try {
      const u = new URL(raw, pageUrl);
      const host = u.hostname.toLowerCase();
      if (u.protocol !== "https:" || u.username || u.password || (u.port && u.port !== "443")) continue;
      if (/\.svg$/i.test(u.pathname) || NOT_A_PICTURE.test(u.pathname)) continue;
      if ([...u.searchParams.keys()].some((k) => SECRET_PARAM.test(k))) continue;
      if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(":") || !host.includes(".") || NEVER_OFFICIAL.has(registrableDomain(host))) continue;
      u.hash = "";
      if (!out.includes(u.toString())) out.push(u.toString());
    } catch {
      /* not a URL */
    }
  }
  return out;
}

export type DiscoverOptions = {
  delayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  maxCandidates?: number;
  /** Per tool: stop and report "inconclusive" after this long. */
  deadlineMs?: number;
  /** The article's own words (title, summary, body): a Wikidata entity must fit them. */
  context?: string;
  /** Ask Wikidata for the tool's official website (default yes; tests stub the network). */
  wikidata?: boolean;
};


const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const TLDS = ["com", "io", "dev", "ai", "org", "app"] as const;

/** The deterministic guesses for a name, in the order they are tried: a name that is a domain first, then name.tld and the hyphenated form. */
export function guessedDomains(tool: string): string[] {
  const out: string[] = [];
  const add = (d: string) => void (out.includes(registrableDomain(d)) || out.push(registrableDomain(d)));
  const literal = literalDomain(tool);
  if (literal) add(literal);
  const w = words(tool);
  if (!w.length || norm(tool).length < 2) return out;
  for (const tld of TLDS) {
    add(`${w.join("")}.${tld}`);
    if (w.length > 1) add(`${w.join("-")}.${tld}`);
  }
  return out;
}

const GENERIC = new Set("about their which would there other first after where these those using every better build please cookie cookies privacy terms pricing features feature product products platform solutions company customers support contact login signup policy documentation resources learn start teams tools comparison review best choose years article while should could between within without against through really simple modern today world across around getting started website more".split(" "));

/** The distinctive words (5+ letters, not generic web words, not the tool's own) of a text. */
export function subjectWords(text: string, tool: string): Set<string> {
  const skip = new Set(words(tool));
  return new Set(words(text).filter((w) => w.length >= 5 && !GENERIC.has(w) && !skip.has(w) && w !== norm(tool)));
}

/** A guessed homepage must share at least 3 distinctive words with the article: another business with the same name does not. */
export function sharesSubject(pageText: string, context: string, tool: string): boolean {
  const page = subjectWords(pageText, tool);
  return [...subjectWords(context, tool)].filter((w) => page.has(w)).length >= 3;
}

/** The title itself begins with the tool's name, or one of its segments is exactly the name ("iTerm2 – Free Terminal ...", "Home | Doppler"). */
export function titleNamesTool(title: string | null, tool: string): boolean {
  if (!title) return false;
  return startsWithTool(title, tool) || title.split(/\s+[|–—·•:-]\s+|\s*[|–—·•]\s*/).some((x) => norm(x) === norm(tool));
}

/** A clean "no": the domain does not exist, serves nothing, is parked or is another subject. Anything else (timeout, refusal, challenge, too large) leaves the question open. */
const CLEAN_NO = /DNS_FAILURE|BLOCKED_HOST|HTTP 404|HTTP 410|parking|does not name|content-type|another registrable domain|not https/;

/** Wikidata descriptions that are never a software tool or its maker. */
const NOT_A_TOOL = /family name|given name|surname|disambiguation|film|album|song|novel|television|episode|village|municipality|human settlement|species|genus|video game|band\b|footballer|politician|painter|architectural/i;

/**
 * The official website of the ONE Wikidata entity labelled exactly like the tool whose description fits
 * the article's words (free public API, robots.txt respected). Two fitting entities, or two different
 * official sites, mean "not sure": nothing is returned.
 */
export async function wikidataOfficialDomain(tool: string, context: string): Promise<{ domain: string | null; note: string }> {
  const api = "https://www.wikidata.org/w/api.php";
  const permitted = (u: URL) => u.protocol === "https:" && u.hostname === "www.wikidata.org";
  const get = async (query: string) => {
    const url = `${api}?${query}&format=json&formatversion=2`;
    const robots = await checkRobots(url).catch(() => ({ allowed: false }));
    if (!robots.allowed) return null;
    const res = await safeFetch(url, { headers: { "User-Agent": LOGO_USER_AGENT(), Accept: "application/json" }, timeoutMs: 10_000, maxRedirects: 2, standardPortsOnly: true, readBody: true, maxBytes: 600_000 });
    if (!res.ok || !res.body) return null;
    try {
      return JSON.parse(res.body) as Record<string, unknown>;
    } catch {
      return null;
    }
  };
  return freeFetchOnly(permitted, async () => {
    const found = (await get(`action=wbsearchentities&language=en&limit=8&search=${encodeURIComponent(tool)}`)) as { search?: Array<{ id: string; label?: string; description?: string }> } | null;
    if (!found?.search) return { domain: null, note: "Wikidata not readable" };
    const context4 = new Set(words(context).filter((w) => w.length >= 4));
    const fits = found.search.filter((e) => e.label && norm(e.label) === norm(tool) && e.description && !NOT_A_TOOL.test(e.description) && words(e.description).some((w) => w.length >= 4 && context4.has(w)));
    if (fits.length !== 1) return { domain: null, note: fits.length ? "several Wikidata entities fit" : "no Wikidata entity of this name fits the article" };
    const entities = (await get(`action=wbgetentities&props=claims&ids=${fits[0].id}`)) as { entities?: Record<string, { claims?: Record<string, Array<{ rank?: string; mainsnak?: { datavalue?: { value?: unknown } } }>> }> } | null;
    const sites = (entities?.entities?.[fits[0].id]?.claims?.P856 ?? []).filter((c) => c.rank !== "deprecated").map((c) => c.mainsnak?.datavalue?.value).filter((v): v is string => typeof v === "string");
    const domains = [...new Set(sites.flatMap((u) => { try { return [registrableDomain(new URL(u).hostname)]; } catch { return []; } }))].filter((d) => !NEVER_OFFICIAL.has(d));
    return domains.length === 1 ? { domain: domains[0], note: `Wikidata ${fits[0].id}` } : { domain: null, note: domains.length ? "Wikidata lists several official sites" : "Wikidata has no usable official website" };
  });
}

/** Loads the page's image for a verified domain: the first usable og:image / twitter:image that answers as an image. */
async function pickImage(tool: string, verified: Verified, html: string, tried: string[]): Promise<Discovery> {
  const images = imageCandidates(pageSignals(html).images, verified.sourcePage);
  if (!images.length) return { found: false, tool, reason: `${verified.domain} is verified but its page names no usable og:image / twitter:image`, tried };
  for (const image of images.slice(0, 3)) {
    const host = new URL(image).hostname.toLowerCase();
    // The page serves the picture from its own domain or from one exact host; that host alone becomes the row's allowance.
    const probe = await probeComparisonImage(image, verified.domain, new Map([[verified.domain, [host]]]));
    tried.push(`image ${host}: ${probe.result}${probe.reason ? ` (${probe.reason})` : ""}`);
    if (probe.result === "OK") return { found: true, tool, domain: verified.domain, sourcePage: verified.sourcePage, image, imageHost: host, evidence: verified.evidence, tried };
  }
  return { found: false, tool, reason: `${verified.domain} is verified but none of its page images loads as an image for another site`, tried };
}

/**
 * Discovers one tool's official domain and image. Never throws: a failure is a reason. The first
 * independent domain (registry, Wikidata, the article's own) whose homepage verifiably names the tool
 * is THE domain: with no loadable image the tool keeps its name tile (no hopping to another site).
 * Guessed domains are the last resort, with the stricter rules described above.
 */
export async function discoverTool(tool: string, hints: readonly DomainHint[] = [], opts: DiscoverOptions = {}): Promise<Discovery> {
  const tried: string[] = [];
  try {
    const sleep = opts.sleep ?? pause;
    const deadline = Date.now() + (opts.deadlineMs ?? 45_000);
    const all = [...hints];
    if (opts.wikidata !== false && opts.context) {
      const w = await wikidataOfficialDomain(tool, opts.context);
      tried.push(`wikidata: ${w.domain ? `${w.domain} (${w.note})` : w.note}`);
      if (w.domain) all.push({ domain: w.domain, source: "wikidata" });
    }
    const independent = domainCandidates(tool, all).filter((c) => !NEVER_OFFICIAL.has(c.domain)).slice(0, 6);
    let reason = "no domain is verifiably the tool's own";
    for (const [i, c] of independent.entries()) {
      if (i) await sleep(opts.delayMs ?? 1_000);
      const v = await verifyDomain(c.domain, tool);
      tried.push(`${c.domain} (${c.source}): ${v.ok ? "verified" : v.reason}`);
      if (!v.ok) {
        reason = `${c.domain} (${c.source}): ${v.reason}`;
        // An independent domain that could not be read may be the real one: nothing is guessed in its place.
        if (!CLEAN_NO.test(v.reason)) return { found: false, tool, reason: `inconclusive: ${reason}`, tried };
        continue;
      }
      return pickImage(tool, { ...v.verified, evidence: `${v.verified.evidence} [${c.source}]` }, v.html, tried);
    }
    // Last resort: guessed names, all of them (a second site with the name makes it ambiguous).
    const guesses = guessedDomains(tool).filter((d) => !NEVER_OFFICIAL.has(d) && !independent.some((c) => c.domain === d));
    const named: Array<{ domain: string; v: Extract<Awaited<ReturnType<typeof verifyDomain>>, { ok: true }> }> = [];
    let open: string | null = null;
    let timedOut = false;
    for (const [i, domain] of guesses.entries()) {
      if (Date.now() > deadline) {
        timedOut = true;
        if (!named.length) open = "time limit reached before every guess answered";
        break;
      }
      const v = await verifyDomain(domain, tool);
      tried.push(`${domain} (guess): ${v.ok ? "names the tool" : v.reason}`);
      if (v.ok) named.push({ domain, v });
      else if (!CLEAN_NO.test(v.reason) && !named.length) {
        // An unanswered guess ahead of the first match leaves the question open (a later one is lower priority).
        open = `${domain} could not be read (${v.reason})`;
        break;
      }
      // A name that does not exist costs the site nothing; a real answer is followed by a pause.
      if ((v.ok || !/DNS_FAILURE|BLOCKED_HOST/.test(v.reason)) && i < guesses.length - 1) await sleep(opts.delayMs ?? 1_000);
    }
    if (named.length > 1) return { found: false, tool, reason: `ambiguous: ${named.map((n) => n.domain).join(" and ")} both name "${tool}"`, tried };
    if (!named.length) return { found: false, tool, reason: open ? `inconclusive: ${open}` : reason, tried };
    if (named.length === 1) {
      const { domain, v } = named[0];
      const sig = pageSignals(v.html);
      if (timedOut) return { found: false, tool, reason: "inconclusive: time limit reached before every guess answered", tried };
      if (!titleNamesTool(sig.title, tool)) return { found: false, tool, reason: `${domain} names "${tool}" only outside its <title> (title "${(sig.title ?? "").slice(0, 80)}"): not taken without an independent source`, tried };
      if (!opts.context || !sharesSubject(`${sig.title ?? ""} ${sig.h1 ?? ""} ${sig.text}`, opts.context, tool)) return { found: false, tool, reason: `${domain} names "${tool}" but does not share the article's subject: not taken without an independent source`, tried };
      return pickImage(tool, { ...v.verified, evidence: `${v.verified.evidence} [guess]` }, v.html, tried);
    }
    return { found: false, tool, reason, tried };
  } catch (error) {
    return { found: false, tool, reason: `error: ${String(error).slice(0, 150)}`, tried };
  }
}
