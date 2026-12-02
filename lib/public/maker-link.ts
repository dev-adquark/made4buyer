import { readFileSync } from "node:fs";
import path from "node:path";
import { db } from "@/lib/db";
import { log } from "@/lib/log";
import { AUTO_PREFIX } from "@/lib/commerce/reviewed-price/auto-rows";
import { GONE_PREFIX, isGoneRecord } from "@/lib/commerce/reviewed-price/page-gone";
import { MAPPING_PREFIX, parseSeedList } from "@/lib/commerce/reviewed-price/mapping";
import { DEAD_LINK_STATUSES } from "@/lib/products/current-facts";
import { registrableDomain } from "@/lib/net/ip";
import { CATEGORY_BY_SLUG } from "@/lib/taxonomy/definitions";
import { config } from "@/lib/config";
import type { ComparisonImageRow } from "@/lib/images/comparison-images";
import { canonicalDestination } from "./display";
import net from "node:net";
import { validateOutboundUrl } from "@/lib/net/safe-fetch";
import { canonicalProductUrl, isAffiliateRedirectUrl } from "@/lib/net/product-url";

/**
 * The maker's own page as a "Where to buy" link, built ONLY from URLs already stored and verified
 * for the product: the reviewed-price mapping, the automatically found official page, then the
 * owner's CSV row (data/commerce/reviewed-product-urls.csv, parsed by the same loader the weekly job
 * uses). A plain direct link with no tracking and no price; never an invented URL.
 */

export type MakerLink = { url: string; label: string; merchant: string; kind: "official"; source: "mapping" | "auto" | "csv" };
export type MakerCandidate = { url: string; source: MakerLink["source"]; officialImage?: boolean };

/** A software/service maker's own page that is not a place to get the product (press, support, download, help). */
const NOT_A_STORE = /^\/(press|support|help|hc|blog|download|downloads|apps?|docs?|articles?|learn)([-_/]|$)/i;
const NOT_A_STORE_HOST = /^(support|help|docs?|press|blog)\./i;

export const isSoftwareCategory = (categorySlug: string | null | undefined) => Boolean(categorySlug && CATEGORY_BY_SLUG.get(categorySlug)?.software);

export function makerLabel(merchant: string, software: boolean): string {
  return software ? `Official site (${merchant})` : `Buy at the maker (${merchant})`;
}

const ASSET_PATH = /\.(jpe?g|png|gif|webp|avif|svg|bmp|ico|tiff?|heic|mp4|webm|pdf|css|js)$/i;

/**
 * A canonical, public, tracking-free https page of a MAKER whose domain was already verified (owner list,
 * mapping, automatic discovery, comparison rows). Unlike a retailer link, a maker's own domain may be one
 * an asset-CDN rule would refuse (cloudflare.com); IP literals, other ports, affiliate redirectors, files and this site are still refused.
 * Needed parameters (?country=US, a variant) are kept; tracking ones are stripped.
 */
function makerUrl(raw: unknown, excludedDomains: Set<string>): { url: string; merchant: string } | undefined {
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  const v = validateOutboundUrl(raw.trim(), { standardPortsOnly: true });
  if (!v.url || v.url.protocol !== "https:") return undefined;
  const host = v.url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (net.isIP(host) || host === "localhost" || host.endsWith(".localhost") || isAffiliateRedirectUrl(v.url.toString()) || ASSET_PATH.test(v.url.pathname)) return undefined;
  const merchant = registrableDomain(host);
  if (merchant.includes("made4buyers") || excludedDomains.has(merchant)) return undefined;
  const url = canonicalProductUrl(v.url.toString());
  return url ? { url, merchant } : undefined;
}

/**
 * Pure. The first candidate (in precedence order) that is a valid public URL, is not recorded gone and
 * is not already offered on the same domain; null otherwise. A software maker's hand-checked
 * image-only row may point at a press, support or download page: the link then goes to the maker's own site.
 */
export function makerLinkFor(input: { software: boolean; candidates: readonly MakerCandidate[]; goneUrls?: Iterable<string>; takenDomains?: Iterable<string>; takenUrls?: Iterable<string>; siteUrl?: string }): MakerLink | null {
  const gone = new Set([...(input.goneUrls ?? [])].map((u) => canonicalDestination(u)).filter((u): u is string => Boolean(u)));
  const taken = new Set(input.takenDomains ?? []);
  const takenUrls = new Set([...(input.takenUrls ?? [])].map((u) => canonicalDestination(u)).filter((u): u is string => Boolean(u)));
  const excluded = new Set<string>();
  try {
    if (input.siteUrl) excluded.add(registrableDomain(new URL(input.siteUrl).hostname.toLowerCase()));
  } catch {
    /* no site URL */
  }
  for (const c of input.candidates) {
    let raw = c.url;
    if (input.software && c.officialImage) {
      try {
        const u = new URL(raw);
        if (NOT_A_STORE.test(u.pathname) || NOT_A_STORE_HOST.test(u.hostname)) raw = `https://${registrableDomain(u.hostname.toLowerCase())}/`;
      } catch {
        continue;
      }
    }
    const l = makerUrl(raw, excluded);
    if (!l) continue;
    const key = canonicalDestination(l.url);
    // The page is recorded gone (404, 410, DNS): never linked. A 403 or robots block is not "gone".
    if (!key || gone.has(key)) continue;
    // An offer or plain link already goes to this maker: that one stays as it is.
    if (taken.has(l.merchant) || takenUrls.has(key)) return null;
    return { url: l.url, merchant: l.merchant, label: makerLabel(l.merchant, input.software), kind: "official", source: c.source };
  }
  return null;
}

let csvText: string | undefined;
function csvRows() {
  try {
    csvText ??= readFileSync(path.join(process.cwd(), "data/commerce/reviewed-product-urls.csv"), "utf8");
  } catch {
    return [];
  }
  return parseSeedList(csvText);
}
/** The owner list's rows for a review slug (the list's own reference is the review slug), valid or not: the maker's page is the maker's page. */
export const csvCandidates = (slug: string): MakerCandidate[] => csvRows().filter((r) => r.ref === slug && r.url && !r.error).map((r) => ({ url: r.url, source: "csv" as const, officialImage: r.officialImage }));

const jsonOf = (value: string | undefined): Record<string, unknown> => {
  try {
    const v = JSON.parse(value ?? "") as unknown;
    return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

/** Stored candidates of one product: its mapping, then its automatically found page. */
export function storedCandidates(stored: ReadonlyMap<string, string>, productEntityId: string): MakerCandidate[] {
  const out: MakerCandidate[] = [];
  const m = jsonOf(stored.get(MAPPING_PREFIX + productEntityId));
  if (typeof m.url === "string") out.push({ url: m.url, source: "mapping", officialImage: m.officialImage === true });
  const a = jsonOf(stored.get(AUTO_PREFIX + productEntityId));
  if (typeof a.url === "string") out.push({ url: a.url, source: "auto" });
  return out;
}

/** Everything the request needs for one review: its primary product's stored rows and dead offer links. Database only. */
export async function loadMakerLink(review: { id: string; slug: string; categorySlug: string | null | undefined }, existing: { domains: Iterable<string>; urls: Iterable<string> }): Promise<MakerLink | null> {
  try {
    const primary = await db.contentEntity.findFirst({ where: { normalizedReviewId: review.id, role: "PRIMARY" }, select: { productEntityId: true } });
    const pid = primary?.productEntityId;
    const stored = pid
      ? new Map((await db.automationSetting.findMany({ where: { key: { in: [MAPPING_PREFIX + pid, AUTO_PREFIX + pid, GONE_PREFIX + pid] } }, select: { key: true, value: true } })).map((r) => [r.key, r.value]))
      : new Map<string, string>();
    const dead = pid ? await db.commerceOffer.findMany({ where: { linkStatus: { in: [...DEAD_LINK_STATUSES] }, product: { productEntityId: pid } }, select: { destinationUrl: true } }) : [];
    const goneRecord = pid ? jsonOf(stored.get(GONE_PREFIX + pid)) : {};
    return makerLinkFor({
      software: isSoftwareCategory(review.categorySlug),
      candidates: [...(pid ? storedCandidates(stored, pid) : []), ...csvCandidates(review.slug)],
      goneUrls: [...dead.map((d) => d.destinationUrl), ...(isGoneRecord(goneRecord) ? [goneRecord.url] : [])],
      takenDomains: existing.domains,
      takenUrls: existing.urls,
      siteUrl: config.siteUrl(),
    });
  } catch (error) {
    // Never breaks the page: no maker link is shown, the rest of the panel is unchanged.
    log.warn("maker link unreadable", { stage: "PUBLIC", slug: review.slug, error: String(error).slice(0, 200) });
    return null;
  }
}

/** A source page that only holds the tool's logo or brand assets (a repository folder, a press kit): never a place to get the tool. */
const IMAGE_ONLY_PAGE = /(^|\/)(logos?|brand(ing)?|assets|press([-_]?kit)?|media)(\/|$)/i;

export type ToolLink = { tool: string; url: string; merchant: string };

/** Pure: one plain link per compared tool that has a verified official page (comparison rows: CSV + automatic). */
export function toolLinksFor(rows: readonly ComparisonImageRow[], slug: string, siteUrl?: string): ToolLink[] {
  const excluded = new Set<string>();
  try {
    if (siteUrl) excluded.add(registrableDomain(new URL(siteUrl).hostname.toLowerCase()));
  } catch {
    /* none */
  }
  const out: ToolLink[] = [];
  const seen = new Set<string>();
  for (const r of rows.filter((x) => x.slug === slug).sort((a, b) => a.order - b.order)) {
    if (!r.sourcePage || !r.domain) continue;
    const l = IMAGE_ONLY_PAGE.test(new URL(r.sourcePage).pathname) ? undefined : makerUrl(r.sourcePage, excluded);
    const key = l ? canonicalDestination(l.url) : null;
    if (!l || !key || seen.has(`${r.tool.toLowerCase()}|${key}`)) continue;
    seen.add(`${r.tool.toLowerCase()}|${key}`);
    out.push({ tool: r.tool, url: l.url, merchant: l.merchant });
  }
  return out;
}
