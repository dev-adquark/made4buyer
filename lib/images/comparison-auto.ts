import brandsSeed from "@/data/commerce/brands.seed.json";
import { db } from "@/lib/db";
import { entityKey, parseComparisonTitle } from "@/lib/entities/resolve";
import { log } from "@/lib/log";
import { revalidateReviewPaths } from "@/lib/pipeline/revalidate-paths";
import { registrableDomain } from "@/lib/products/page-extract";
import { discoverTool, imageCandidates, norm, type Discovery, type DomainHint } from "./comparison-discovery";
import { comparisonImageAllowed, makerPageAllowed, stateKey, STATE_PREFIX, type ComparisonImageRow, type VerifiedMakers } from "./comparison-images";

/**
 * Automatic official images for the tools of NEW comparison articles, with no human step: stored as
 * AutomationSetting rows (key "comparison-auto:<slug>:<order>", no schema change), read next to the
 * hand-made CSV at display time (the CSV always wins for a slug it lists, and is never written).
 * The weekly comparison-image-check runs this discovery first, then re-verifies every row (hand and
 * automatic) and drops or refreshes the broken ones.
 */

export const AUTO_PREFIX = "comparison-auto:";
export const autoKey = (slug: string, order: number) => `${AUTO_PREFIX}${slug}:${order}`;
const ACTOR = "comparison-image-discovery";
/** At most this many tools are discovered per weekly run (each is a handful of polite free requests). */
export const MAX_TOOLS_PER_RUN = 8;
const BUDGET_MS = 110_000;
/** A tool with no honest image is looked at again after this long. */
const RETRY_MS = 14 * 24 * 3_600_000;

/** What discovery decided for one tool of one comparison (stored as the AutomationSetting value). */
export type AutoRecord = {
  v: 1;
  slug: string;
  order: number;
  tool: string;
  /** Verified official registrable domain and page; null with no image. */
  domain: string | null;
  sourcePage: string | null;
  image: string | null;
  /** The exact host the image was verified on: the row's only allowance beyond its own domain. */
  imageHost: string | null;
  /** What named the tool on the official page. */
  evidence: string | null;
  reason: string | null;
  checkedAt: string;
};

const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export function parseAutoRecord(key: string, value: string | undefined): AutoRecord | null {
  if (!value || !key.startsWith(AUTO_PREFIX)) return null;
  try {
    const r = JSON.parse(value) as AutoRecord;
    if (r.v !== 1 || typeof r.slug !== "string" || !SLUG.test(r.slug) || !Number.isInteger(r.order) || r.order < 0 || typeof r.tool !== "string" || !r.tool) return null;
    if (key !== autoKey(r.slug, r.order)) return null;
    return r;
  } catch {
    return null;
  }
}

/** The row a record shows: every rule re-applied at read time (a hand-edited or stale value never widens what may be shown). */
export function autoRowFrom(r: AutoRecord): ComparisonImageRow {
  const none: ComparisonImageRow = { slug: r.slug, order: r.order, tool: r.tool, domain: r.domain ?? "", sourcePage: null, image: null, hosts: [] };
  if (!r.domain || !r.image || !r.sourcePage || !r.imageHost || r.domain !== registrableDomain(r.domain)) return none;
  const hosts = [r.imageHost.toLowerCase()];
  const verified: VerifiedMakers = new Map([[r.domain, hosts]]);
  if (!makerPageAllowed(r.sourcePage, r.domain, verified) || !comparisonImageAllowed(r.image, r.domain, verified)) return none;
  if (imageCandidates([r.image], r.sourcePage).length !== 1) return none;
  return { ...none, sourcePage: r.sourcePage, image: r.image, hosts };
}

export function autoRows(stored: ReadonlyMap<string, string>): ComparisonImageRow[] {
  const rows: ComparisonImageRow[] = [];
  for (const [key, value] of stored) {
    const r = parseAutoRecord(key, value);
    if (r) rows.push(autoRowFrom(r));
  }
  return rows.sort((a, b) => a.slug.localeCompare(b.slug) || a.order - b.order);
}

/** domain -> exact image hosts of every verified automatic row: what lets a hand row for a discovered maker pass without a code change. */
export function verifiedMakers(rows: readonly ComparisonImageRow[]): VerifiedMakers {
  const map = new Map<string, string[]>();
  for (const r of rows) if (r.image && r.hosts) map.set(r.domain, [...new Set([...(map.get(r.domain) ?? []), ...r.hosts])]);
  return map;
}

/** Hand rows win: a slug the CSV lists is shown from the CSV alone; automatic rows fill every other slug. */
export function mergeComparisonRows(hand: readonly ComparisonImageRow[], auto: readonly ComparisonImageRow[]): ComparisonImageRow[] {
  const handSlugs = new Set(hand.map((r) => r.slug));
  return [...hand, ...auto.filter((r) => !handSlugs.has(r.slug))];
}

export type DiscoveryReport = {
  considered: number;
  discovered: number;
  none: number;
  kept: number;
  deferred: number;
  tools: Array<{ slug: string; tool: string; outcome: "FOUND" | "NONE" | "KEPT" | "DEFERRED" | "SKIPPED"; domain: string | null; image: string | null; reason: string | null }>;
};

type Candidate = { slug: string; title: string; summary: string; body: string; sourceUrl: string | null; entities: Array<{ name: string; brand: string | null; role: string; position: number }> };

/** The compared tools of an article: its "A vs B vs C" title, else the entities the pipeline linked as COMPARED. */
export function comparedTools(c: Pick<Candidate, "title" | "entities">): string[] {
  const fromTitle = parseComparisonTitle(c.title);
  if (fromTitle) return fromTitle;
  const compared = c.entities.filter((e) => e.role === "COMPARED").sort((a, b) => a.position - b.position).map((e) => e.name.trim());
  return compared.length >= 2 && new Set(compared.map(entityKey)).size === compared.length ? compared : [];
}

const seedBrands: ReadonlyArray<{ name: string; officialDomain: string }> = brandsSeed;

/** Domains for one tool: the registry brand named exactly like it, then every domain the article itself links. */
export function hintsFor(tool: string, article: Pick<Candidate, "body" | "sourceUrl">, brands: ReadonlyArray<{ name: string; officialDomain: string }>): DomainHint[] {
  const hints: DomainHint[] = brands.filter((b) => entityKey(b.name) === entityKey(tool)).map((b) => ({ domain: registrableDomain(b.officialDomain.toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "")), source: "registry" as const }));
  const links = new Set<string>();
  const text = `${article.body}\n${article.sourceUrl ?? ""}`;
  for (const m of text.matchAll(/https?:\/\/[^\s)<>"'\]]+/gi)) {
    try {
      links.add(registrableDomain(new URL(m[0]).hostname));
    } catch {
      /* not a URL */
    }
  }
  // A domain the article just names ("on clerk.com").
  for (const m of text.matchAll(/(?<![\w@/.-])((?:[a-z0-9-]+\.)+(?:com|io|dev|ai|org|app|net|co|sh|so))\b/gi)) links.add(registrableDomain(m[1].toLowerCase()));
  for (const d of links) if (d.split(".")[0].replace(/-/g, "").includes(norm(tool))) hints.push({ domain: d, source: "article" });
  return hints;
}

export async function runComparisonDiscovery(
  trigger: string,
  opts: { handSlugs: ReadonlySet<string>; stored: ReadonlyMap<string, string>; now?: Date; budgetMs?: number; maxTools?: number; delayMs?: number; discover?: typeof discoverTool },
): Promise<DiscoveryReport> {
  const started = Date.now();
  const now = opts.now ?? new Date();
  const discover = opts.discover ?? discoverTool;
  const report: DiscoveryReport = { considered: 0, discovered: 0, none: 0, kept: 0, deferred: 0, tools: [] };
  const articles = await db.normalizedReview.findMany({
    where: { status: "PUBLISHED", kind: "COMPARISON" },
    orderBy: { publishedAt: "desc" },
    take: 200,
    select: { slug: true, canonicalTitle: true, summary: true, body: true, sourceUrl: true, contentEntities: { select: { role: true, position: true, entity: { select: { name: true, brand: true } } } } },
  });
  const dbBrands = await db.commerceBrand.findMany({ select: { name: true, officialDomain: true } }).catch(() => [] as Array<{ name: string; officialDomain: string }>);
  const brands = [...seedBrands, ...dbBrands];

  type Work = { slug: string; order: number; tool: string; article: Candidate };
  const queue: Work[] = [];
  const stale: string[] = [];
  for (const a of articles) {
    if (opts.handSlugs.has(a.slug)) continue;
    const article: Candidate = { slug: a.slug, title: a.canonicalTitle, summary: a.summary ?? "", body: a.body ?? "", sourceUrl: a.sourceUrl, entities: a.contentEntities.map((c) => ({ name: c.entity.name, brand: c.entity.brand, role: c.role, position: c.position })) };
    const tools = comparedTools(article);
    if (tools.length < 2) continue;
    for (const [key] of opts.stored) if (key.startsWith(`${AUTO_PREFIX}${a.slug}:`) && Number(key.slice(`${AUTO_PREFIX}${a.slug}:`.length)) >= tools.length) stale.push(key);
    tools.forEach((tool, i) => {
      report.considered++;
      const key = autoKey(a.slug, i + 1);
      const record = parseAutoRecord(key, opts.stored.get(key));
      const state = opts.stored.get(stateKey({ slug: a.slug, order: i + 1 }));
      const broken = (() => { try { return state ? (JSON.parse(state) as { image: unknown }).image === null : false; } catch { return false; } })();
      const same = record && norm(record.tool) === norm(tool);
      const fresh = same && record.image && !broken;
      const recentNone = same && !record.image && now.getTime() - Date.parse(record.checkedAt) < RETRY_MS;
      if (fresh || recentNone) {
        report.kept++;
        report.tools.push({ slug: a.slug, tool, outcome: "KEPT", domain: record.domain, image: record.image, reason: record.reason });
        return;
      }
      queue.push({ slug: a.slug, order: i + 1, tool, article });
    });
  }
  if (stale.length) await db.automationSetting.deleteMany({ where: { key: { in: [...new Set(stale)].flatMap((k) => [k, `${STATE_PREFIX}${k.slice(AUTO_PREFIX.length)}`]) } } }).catch(() => undefined);
  // Never looked at first, then the longest ago.
  queue.sort((x, y) => (parseAutoRecord(autoKey(x.slug, x.order), opts.stored.get(autoKey(x.slug, x.order)))?.checkedAt ?? "").localeCompare(parseAutoRecord(autoKey(y.slug, y.order), opts.stored.get(autoKey(y.slug, y.order)))?.checkedAt ?? ""));
  const changed = new Set<string>();
  const cache = new Map<string, Discovery>();
  let done = 0;
  for (const w of queue) {
    if (done >= (opts.maxTools ?? MAX_TOOLS_PER_RUN) || Date.now() - started > (opts.budgetMs ?? BUDGET_MS)) {
      report.deferred++;
      report.tools.push({ slug: w.slug, tool: w.tool, outcome: "DEFERRED", domain: null, image: null, reason: "left for the next run (per-run limit)" });
      continue;
    }
    const cached = cache.get(norm(w.tool));
    const result = cached ?? (await discover(w.tool, hintsFor(w.tool, w.article, brands), { delayMs: opts.delayMs, context: `${w.article.title} ${w.article.summary} ${w.article.body.slice(0, 12_000)}` }));
    if (!cached) {
      cache.set(norm(w.tool), result);
      done++;
    }
    const key = autoKey(w.slug, w.order);
    const record: AutoRecord = result.found
      ? { v: 1, slug: w.slug, order: w.order, tool: w.tool, domain: result.domain, sourcePage: result.sourcePage, image: result.image, imageHost: result.imageHost, evidence: result.evidence, reason: null, checkedAt: now.toISOString() }
      : { v: 1, slug: w.slug, order: w.order, tool: w.tool, domain: null, sourcePage: null, image: null, imageHost: null, evidence: null, reason: result.reason.slice(0, 300), checkedAt: now.toISOString() };
    const before = parseAutoRecord(key, opts.stored.get(key));
    const value = JSON.stringify(record);
    try {
      await db.automationSetting.upsert({ where: { key }, create: { key, value, updatedBy: ACTOR }, update: { value, updatedBy: ACTOR } });
      // A replaced decision starts the weekly check afresh.
      if (!before || before.image !== record.image) {
        await db.automationSetting.deleteMany({ where: { key: `${STATE_PREFIX}${w.slug}:${w.order}` } }).catch(() => undefined);
        changed.add(w.slug);
      }
    } catch (error) {
      log.warn("comparison discovery not stored", { stage: "IMAGE_ENRICHMENT", slug: w.slug, error: String(error).slice(0, 150) });
    }
    if (result.found) report.discovered++;
    else report.none++;
    report.tools.push({ slug: w.slug, tool: w.tool, outcome: result.found ? "FOUND" : "NONE", domain: result.found ? result.domain : null, image: result.found ? result.image : null, reason: result.found ? result.evidence : result.reason });
  }
  if (changed.size) {
    const reviews = await db.normalizedReview.findMany({ where: { status: "PUBLISHED", slug: { in: [...changed] } }, select: { slug: true, categorySlug: true, brandSlug: true } });
    for (const review of reviews) revalidateReviewPaths(review);
  }
  log.info("comparison discovery", { stage: "IMAGE_ENRICHMENT", trigger, considered: report.considered, discovered: report.discovered, none: report.none });
  return report;
}
