import { parseCsv } from "@/lib/csv/parse";
import { registrableDomain } from "@/lib/products/page-extract";

/**
 * The official image of every tool a comparison article compares
 * (data/commerce/comparison-images.csv: slug,order,tool,domain,source_page,image). Pure: parsing and
 * the URL rules. `image` may be empty (no verified image: the tool gets a plain tile with its name).
 */

export const COMPARISON_IMAGES_FILE = "data/commerce/comparison-images.csv";
const HEADER = ["slug", "order", "tool", "domain", "source_page", "image"] as const;

/**
 * Comparison articles only (never product or deal images: lib/images/remote-patterns.ts is separate):
 * each compared maker's registrable domain, and the exact other hosts its own official image is
 * published on. A host listed for one maker counts for no other.
 */
export const COMPARISON_MAKER_HOSTS: Readonly<Record<string, readonly string[]>> = {
  "1password.com": ["images.ctfassets.net"],
  "auth0.com": [],
  "bullmq.io": [],
  "clerk.com": [],
  "cloudflare.com": [],
  "cursor.com": ["ptht05hbb1ssoooe.public.blob.vercel-storage.com"],
  "devin.ai": [],
  "doppler.com": ["cdn.sanity.io"],
  "getunleash.io": [],
  "ghostty.org": [],
  "github.com": ["avatars.githubusercontent.com", "raw.githubusercontent.com"],
  "gnu.org": [],
  "growthbook.io": ["cdn.prod.website-files.com"],
  "infisical.com": [],
  "inngest.com": [],
  "iterm2.com": [],
  "launchdarkly.com": [],
  "mend.io": ["avatars.githubusercontent.com"],
  "neon.com": [],
  "panasonic.com": ["shop.panasonic.com"],
  "posthog.com": [],
  "snyk.io": ["res.cloudinary.com"],
  "socket.dev": ["avatars.githubusercontent.com"],
  "supabase.com": [],
  "temporal.io": [],
  "trigger.dev": [],
  "vercel.com": ["lishhsx6kmthaacj.public.blob.vercel-storage.com"],
  "wezterm.org": [],
  "zellij.dev": [],
};

/** Exact pages off a maker's own domain that are that maker's: the Renovate and Socket GitHub organisation pages. */
const MAKER_PAGE_EXCEPTIONS: Readonly<Record<string, readonly string[]>> = { "mend.io": ["https://github.com/renovatebot"], "socket.dev": ["https://github.com/SocketDev"] };

/** Kinds that may show rows of the file: comparisons, and a listed roundup article (only the slugs in the file are affected). */
export const showsComparisonImages = (kind: string | null | undefined) => kind === "COMPARISON" || kind === "BUYING_GUIDE" || kind === "AI_GUIDE";

/**
 * `verified`: the exact image hosts a maker's domain was verified with by the automatic discovery
 * (lib/images/comparison-auto.ts). A domain is listed when it is in the hand list above or verified.
 */
export type VerifiedMakers = ReadonlyMap<string, readonly string[]>;

const listed = (domain: string, verified?: VerifiedMakers) => Object.prototype.hasOwnProperty.call(COMPARISON_MAKER_HOSTS, domain) || Boolean(verified?.has(domain));
const hostsOf = (domain: string, verified?: VerifiedMakers): readonly string[] => [...(COMPARISON_MAKER_HOSTS[domain] ?? []), ...(verified?.get(domain) ?? [])];
const onDomainHost = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`);

export type ComparisonImageRow = {
  slug: string;
  order: number;
  tool: string;
  /** The maker's registrable domain. */
  domain: string;
  /** The official page the image is published on; null when it is not an https page of the maker. */
  sourcePage: string | null;
  /** The verified official image; null when there is none (or the row's URL breaks a rule). */
  image: string | null;
  /** Automatic rows only: the exact extra image host recorded when the maker's page was verified (the row's own allowance; no code list). */
  hosts?: readonly string[];
};

/** Query parameters that carry an access token or a signature: such an address is never stored or shown. */
const SECRET_PARAM = /token|secret|signature|credential|password|session|^(sig|key|api[-_]?key|auth|authorization|jwt|policy|expires|hmac)$|^x-(amz|goog)-/i;

const parsed = (raw: string): URL | null => {
  try {
    return new URL(raw);
  } catch {
    return null;
  }
};

/** An https address without credentials, another port or a token. */
function plainHttps(raw: string): URL | null {
  const u = parsed(raw);
  if (!u || u.protocol !== "https:" || u.username || u.password || (u.port && u.port !== "443")) return null;
  return [...u.searchParams.keys()].some((k) => SECRET_PARAM.test(k)) ? null : u;
}

/** A page on a listed maker's own domain, or one of its exact listed pages elsewhere. */
export function makerPageAllowed(raw: string, domain: string, verified?: VerifiedMakers): boolean {
  const u = plainHttps(raw);
  if (!u || !listed(domain, verified)) return false;
  return onDomainHost(u.hostname.toLowerCase(), domain) || Boolean(MAKER_PAGE_EXCEPTIONS[domain]?.includes(raw));
}

/** An image on a listed maker's own domain or on a host listed for that maker alone. Never SVG, never a token. */
export function comparisonImageAllowed(src: string, domain: string, verified?: VerifiedMakers): boolean {
  const u = plainHttps(src);
  if (!u || !listed(domain, verified) || /\.svg$/i.test(u.pathname)) return false;
  const host = u.hostname.toLowerCase();
  return onDomainHost(host, domain) || hostsOf(domain, verified).includes(host);
}

/** The allowance of one automatic row: its own domain and the one image host recorded at verification. */
export const rowVerified = (row: Pick<ComparisonImageRow, "domain" | "hosts">): VerifiedMakers | undefined => (row.hosts ? new Map([[row.domain, row.hosts]]) : undefined);

export function parseComparisonImages(text: string, verified?: VerifiedMakers): { rows: ComparisonImageRow[]; problems: string[] } {
  const csv = parseCsv(text, { maxRows: 1_000, maxFieldLength: 2_000 });
  if (!csv.ok) return { rows: [], problems: [csv.error] };
  const [header, ...records] = csv.rows;
  if (!header || header.map((h) => h.trim().toLowerCase()).join(",") !== HEADER.join(",")) return { rows: [], problems: [`header must be ${HEADER.join(",")}`] };
  const rows: ComparisonImageRow[] = [];
  const problems: string[] = [];
  const seen = new Set<string>();
  records.forEach((record, i) => {
    const [slug = "", order = "", tool = "", domainText = "", page = "", image = ""] = record.map((f) => f.trim());
    const at = `row ${i + 2} (${slug || "no slug"} ${tool})`;
    const position = Number(order);
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug) || !tool || !Number.isInteger(position) || position < 0) return void problems.push(`${at}: needs a slug, a whole-number order and a tool name`);
    const key = `${slug}#${position}`;
    if (seen.has(key)) return void problems.push(`${at}: order ${position} is already used for this slug`);
    seen.add(key);
    const domain = registrableDomain(domainText.toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, ""));
    const sourcePage = page && makerPageAllowed(page, domain, verified) ? page : null;
    const ok = Boolean(image && sourcePage && comparisonImageAllowed(image, domain, verified));
    if (image && !ok) problems.push(`${at}: image refused (${!listed(domain, verified) ? `"${domain}" is not a listed maker domain` : !sourcePage ? "source_page is not an https page of the maker" : "image address breaks the official-image rule"})`);
    rows.push({ slug, order: position, tool, domain, sourcePage, image: ok ? image : null });
  });
  rows.sort((a, b) => a.slug.localeCompare(b.slug) || a.order - b.order);
  return { rows, problems };
}

/** What the weekly check last decided for one row (stored as an AutomationSetting value). */
export type ComparisonImageState = {
  /** The file's image and page the decision was made for: an edited file row replaces the decision. */
  file: string;
  page: string | null;
  /** The image to show; null when it is broken and no working replacement was found. */
  image: string | null;
  status: "OK" | "REPLACED" | "BROKEN" | "UNCHANGED";
  /** The source page's og:image has named the file's image: only then may a broken one be replaced from it. */
  named: boolean;
  reason: string | null;
  checkedAt: string;
};

export const STATE_PREFIX = "comparison-image:";
export const stateKey = (row: Pick<ComparisonImageRow, "slug" | "order">) => `${STATE_PREFIX}${row.slug}:${row.order}`;

/** The stored decision for a row, only while it is about the file's current image and page and still passes the rules. */
export function stateFor(row: ComparisonImageRow, value: string | undefined): ComparisonImageState | null {
  if (!value || !row.image) return null;
  try {
    const s = JSON.parse(value) as ComparisonImageState;
    if (s.file !== row.image || s.page !== row.sourcePage) return null;
    if (s.image !== null && !(typeof s.image === "string" && comparisonImageAllowed(s.image, row.domain, rowVerified(row)))) return null;
    return s;
  } catch {
    return null;
  }
}
