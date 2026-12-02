import { fetchDirectPage } from "@/lib/commerce/direct-crawl";
import { looksLikeGraphic } from "@/lib/commerce/reviewed-price/names";
import { db } from "@/lib/db";
import { log } from "@/lib/log";
import { LOGO_USER_AGENT } from "@/lib/net/page-parts";
import { freeFetchOnly } from "@/lib/net/outbound-block";
import { checkRobots } from "@/lib/net/robots";
import { safeFetch } from "@/lib/net/safe-fetch";
import { revalidateReviewPaths } from "@/lib/pipeline/revalidate-paths";
import { comparisonImageRows } from "@/lib/public/comparison-images";
import { comparisonImageAllowed, makerPageAllowed, stateFor, stateKey, STATE_PREFIX, type ComparisonImageRow, type ComparisonImageState } from "./comparison-images";

/**
 * Weekly, free (comparison-image-check, in the weekly-content cron group): every official image of
 * data/commerce/comparison-images.csv is requested. A broken one (gone, not an image, closed to other
 * sites) is replaced by the og:image of the row's official source page, only if that page's og:image
 * named the file while it worked and the new one passes the same rules and loads; otherwise the tool shows its name tile. A refusal (401/403/429, robots.txt, a bot
 * challenge) or an unreachable host changes nothing and is never worked around. The decision is one
 * AutomationSetting row per file row (no schema change). Plain GET/HEAD only: no paid API.
 */

const ACTOR = "comparison-image-check";
const BUDGET_MS = 60_000;
const PARALLEL = 4;

export type Probe = { result: "OK" | "BROKEN" | "UNKNOWN"; reason: string | null };

/** Whether `src` answers now with an image a visitor of another site may show. */
export async function probeComparisonImage(src: string, domain: string): Promise<Probe> {
  return freeFetchOnly((u) => comparisonImageAllowed(u.toString(), domain), async () => {
    const robots = await checkRobots(src).catch(() => ({ allowed: false, reason: "robots.txt could not be read" }));
    if (!robots.allowed) return { result: "UNKNOWN", reason: robots.reason ?? "robots.txt disallows the image" };
    const opts = { timeoutMs: 8_000, maxRedirects: 3, standardPortsOnly: true, headers: { "User-Agent": LOGO_USER_AGENT(), Accept: "image/*" } };
    let res = await safeFetch(src, { ...opts, method: "HEAD" });
    if (!res.error && [403, 404, 405, 501].includes(res.status)) res = await safeFetch(src, { ...opts, headers: { ...opts.headers, Range: "bytes=0-0" } });
    // A redirect to a host the rule refuses leaves no usable image.
    if (res.error) return { result: res.error.kind === "BLOCKED_HOST" ? "BROKEN" : "UNKNOWN", reason: `${res.error.kind}: ${res.error.message}`.slice(0, 200) };
    if (res.headers["cf-mitigated"]) return { result: "UNKNOWN", reason: "bot challenge" };
    if (res.status === 404 || res.status === 410) return { result: "BROKEN", reason: `HTTP ${res.status}` };
    if (res.status !== 200 && res.status !== 206) return { result: "UNKNOWN", reason: `HTTP ${res.status}` };
    const type = (res.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
    if (!type.startsWith("image/") || type === "image/svg+xml") return { result: "BROKEN", reason: `content-type "${type || "none"}"` };
    const policy = (res.headers["cross-origin-resource-policy"] ?? "").trim().toLowerCase();
    if (policy === "same-origin" || policy === "same-site") return { result: "BROKEN", reason: `closed to other sites (Cross-Origin-Resource-Policy: ${policy})` };
    return { result: "OK", reason: null };
  });
}

/** The og:image the row's official page names now (resolved), read free and robots.txt respected. */
export async function sourcePageOgImage(row: ComparisonImageRow): Promise<{ image: string; reason: null } | { image: null; reason: string }> {
  const page = row.sourcePage;
  if (!page) return { image: null, reason: "no official source page" };
  const host = new URL(page).hostname;
  const permitted = (u: URL) => (u.pathname === "/robots.txt" && u.hostname === host) || makerPageAllowed(u.toString(), row.domain);
  const read = await freeFetchOnly(permitted, () => fetchDirectPage(page, "PRODUCT", { maxBytes: 6_000_000 }));
  if (!read.ok) return { image: null, reason: `source page not read: ${read.code}` };
  const meta = (read.page.meta ?? {}) as Record<string, string | undefined>;
  const raw = meta["og:image:secure_url"] || meta["og:image"];
  if (!raw) return { image: null, reason: "the source page names no og:image" };
  try {
    return { image: new URL(raw, String(read.page.url)).toString(), reason: null };
  } catch {
    return { image: null, reason: "the source page's og:image is not a URL" };
  }
}

/** The same file, whatever its query (sizes and cache busters differ). */
const sameFile = (a: string, b: string) => {
  const [x, y] = [new URL(a), new URL(b)];
  return x.host === y.host && x.pathname === y.pathname;
};

async function decide(row: ComparisonImageRow & { image: string }, previous: ComparisonImageState | null, now: Date): Promise<ComparisonImageState> {
  let named = previous?.named ?? false;
  const state = (image: string | null, status: ComparisonImageState["status"], reason: string | null): ComparisonImageState => ({ file: row.image, page: row.sourcePage, image, status, named, reason, checkedAt: now.toISOString() });
  const own = await probeComparisonImage(row.image, row.domain);
  if (own.result === "OK") {
    // Learnt while the image works: whether this page's og:image is where the file's image comes from.
    if (!named) {
      const og = await sourcePageOgImage(row);
      named = og.image !== null && sameFile(og.image, row.image);
    }
    return state(row.image, "OK", null);
  }
  const shown = previous ? previous.image : row.image;
  if (own.result === "UNKNOWN") return state(shown, "UNCHANGED", own.reason);
  // The file's image is broken. An earlier replacement stays while it is not broken itself.
  if (shown && shown !== row.image && (await probeComparisonImage(shown, row.domain)).result !== "BROKEN") return state(shown, "REPLACED", own.reason);
  // Verify only: a page whose og:image never named this file is no source for another picture.
  if (!named) return state(null, "BROKEN", `${own.reason}; not replaced: the source page's og:image never named this file`);
  const og = await sourcePageOgImage(row);
  if (og.image === null) return state(null, "BROKEN", `${own.reason}; ${og.reason}`);
  if (og.image === row.image) return state(null, "BROKEN", `${own.reason}; the source page still names this image`);
  if (!comparisonImageAllowed(og.image, row.domain) || looksLikeGraphic(og.image)) return state(null, "BROKEN", `${own.reason}; the source page's og:image breaks the image rule`);
  const probe = await probeComparisonImage(og.image, row.domain);
  return probe.result === "OK" ? state(og.image, "REPLACED", own.reason) : state(null, "BROKEN", `${own.reason}; the source page's og:image does not load: ${probe.reason}`);
}

export async function runComparisonImageCheck(trigger: string, opts: { rows?: ComparisonImageRow[]; now?: Date; budgetMs?: number } = {}) {
  const started = Date.now();
  const now = opts.now ?? new Date();
  const rows = (opts.rows ?? comparisonImageRows()).filter((r): r is ComparisonImageRow & { image: string } => Boolean(r.image));
  if (!rows.length) return { status: "OK", reason: "no comparison images listed", checked: 0 };
  const stored = new Map((await db.automationSetting.findMany({ where: { key: { startsWith: STATE_PREFIX } }, select: { key: true, value: true } })).map((s) => [s.key, s.value]));
  const previous = new Map(rows.map((r) => [stateKey(r), stateFor(r, stored.get(stateKey(r)))]));
  // Never checked first, then the longest unchecked: rows a time-limited run did not reach go first next time.
  const queue = [...rows].sort((a, b) => (previous.get(stateKey(a))?.checkedAt ?? "").localeCompare(previous.get(stateKey(b))?.checkedAt ?? ""));
  const results: Array<{ slug: string; tool: string; status: ComparisonImageState["status"] | "ERROR"; image: string | null; reason: string | null }> = [];
  const changed = new Set<string>();
  const worker = async () => {
    while (queue.length && Date.now() - started < (opts.budgetMs ?? BUDGET_MS)) {
      const row = queue.shift()!;
      const key = stateKey(row);
      const before = previous.get(key);
      try {
        const next = await decide(row, before ?? null, now);
        const value = JSON.stringify(next);
        await db.automationSetting.upsert({ where: { key }, create: { key, value, updatedBy: ACTOR }, update: { value, updatedBy: ACTOR } });
        if (next.image !== (before ? before.image : row.image)) changed.add(row.slug);
        results.push({ slug: row.slug, tool: row.tool, status: next.status, image: next.image, reason: next.reason });
      } catch (error) {
        results.push({ slug: row.slug, tool: row.tool, status: "ERROR", image: null, reason: String(error).slice(0, 200) });
      }
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));
  if (changed.size) {
    const reviews = await db.normalizedReview.findMany({ where: { status: "PUBLISHED", slug: { in: [...changed] } }, select: { slug: true, categorySlug: true, brandSlug: true } });
    for (const review of reviews) revalidateReviewPaths(review);
  }
  const count = (status: string) => results.filter((r) => r.status === status).length;
  const attention = results.filter((r) => r.status !== "OK");
  if (attention.length) log.warn("comparison images need attention", { stage: "IMAGE_ENRICHMENT", trigger, rows: attention.slice(0, 12) });
  return { status: "OK", checked: results.length, ok: count("OK"), replaced: count("REPLACED"), broken: count("BROKEN"), unchanged: count("UNCHANGED"), errors: count("ERROR"), notReached: queue.length, results: attention.slice(0, 50) };
}
