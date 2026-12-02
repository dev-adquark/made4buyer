import { fetchDirectPage } from "@/lib/commerce/direct-crawl";
import { looksLikeGraphic } from "@/lib/commerce/reviewed-price/names";
import { db } from "@/lib/db";
import { log } from "@/lib/log";
import { freeFetchOnly } from "@/lib/net/outbound-block";
import { revalidateReviewPaths } from "@/lib/pipeline/revalidate-paths";
import { comparisonImageRows, comparisonRowsFrom } from "@/lib/public/comparison-images";
import { comparisonImageAllowed, makerPageAllowed, rowVerified, stateFor, stateKey, STATE_PREFIX, type ComparisonImageRow, type ComparisonImageState } from "./comparison-images";
import { probeComparisonImage, type Probe } from "./comparison-probe";
import { AUTO_PREFIX, runComparisonDiscovery } from "./comparison-auto";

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
export { probeComparisonImage, type Probe };
const PARALLEL = 4;

/** The og:image the row's official page names now (resolved), read free and robots.txt respected. */
export async function sourcePageOgImage(row: ComparisonImageRow): Promise<{ image: string; reason: null } | { image: null; reason: string }> {
  const page = row.sourcePage;
  if (!page) return { image: null, reason: "no official source page" };
  const host = new URL(page).hostname;
  const permitted = (u: URL) => (u.pathname === "/robots.txt" && u.hostname === host) || makerPageAllowed(u.toString(), row.domain, rowVerified(row));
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
  const own = await probeComparisonImage(row.image, row.domain, rowVerified(row));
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
  if (shown && shown !== row.image && (await probeComparisonImage(shown, row.domain, rowVerified(row))).result !== "BROKEN") return state(shown, "REPLACED", own.reason);
  // Verify only: a page whose og:image never named this file is no source for another picture.
  if (!named) return state(null, "BROKEN", `${own.reason}; not replaced: the source page's og:image never named this file`);
  const og = await sourcePageOgImage(row);
  if (og.image === null) return state(null, "BROKEN", `${own.reason}; ${og.reason}`);
  if (og.image === row.image) return state(null, "BROKEN", `${own.reason}; the source page still names this image`);
  if (!comparisonImageAllowed(og.image, row.domain, rowVerified(row)) || looksLikeGraphic(og.image)) return state(null, "BROKEN", `${own.reason}; the source page's og:image breaks the image rule`);
  const probe = await probeComparisonImage(og.image, row.domain, rowVerified(row));
  return probe.result === "OK" ? state(og.image, "REPLACED", own.reason) : state(null, "BROKEN", `${own.reason}; the source page's og:image does not load: ${probe.reason}`);
}

type Options = { rows?: ComparisonImageRow[]; now?: Date; budgetMs?: number; /** Run the automatic discovery first (default: yes, unless `rows` is given). */ discover?: boolean; discovery?: Partial<Parameters<typeof runComparisonDiscovery>[1]> };

const loadStored = async () => {
  const found = await db.automationSetting.findMany({ where: { OR: [{ key: { startsWith: STATE_PREFIX } }, { key: { startsWith: AUTO_PREFIX } }] }, select: { key: true, value: true } });
  return new Map(found.filter((s) => s.key.startsWith(STATE_PREFIX) || s.key.startsWith(AUTO_PREFIX)).map((s) => [s.key, s.value]));
};

export async function runComparisonImageCheck(trigger: string, opts: Options = {}) {
  const now = opts.now ?? new Date();
  let stored = await loadStored();
  // New comparisons first: each tool's official page is found and verified (free, bounded, failure-tolerant), then every row is re-checked.
  let discovery: Awaited<ReturnType<typeof runComparisonDiscovery>> | { error: string } | null = null;
  if (opts.discover ?? opts.rows === undefined) {
    try {
      discovery = await runComparisonDiscovery(trigger, { handSlugs: new Set(comparisonImageRows().map((r) => r.slug)), stored, now, ...opts.discovery });
      stored = await loadStored();
    } catch (error) {
      discovery = { error: String(error).slice(0, 200) };
      log.warn("comparison discovery failed", { stage: "IMAGE_ENRICHMENT", trigger, error: String(error).slice(0, 200) });
    }
  }
  const started = Date.now();
  const rows = (opts.rows ?? comparisonRowsFrom(stored)).filter((r): r is ComparisonImageRow & { image: string } => Boolean(r.image));
  if (!rows.length) return { status: "OK", reason: "no comparison images listed", checked: 0, discovery };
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
  return { status: "OK", discovery, checked: results.length, ok: count("OK"), replaced: count("REPLACED"), broken: count("BROKEN"), unchanged: count("UNCHANGED"), errors: count("ERROR"), notReached: queue.length, results: attention.slice(0, 50) };
}
