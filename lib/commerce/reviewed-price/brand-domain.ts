import type { CommerceBrand } from "@prisma/client";
import { domainCandidates, guessedDomains, NEVER_OFFICIAL, pageSignals, sharesSubject, titleNamesTool, verifyDomain, wikidataOfficialDomain, type DomainHint } from "@/lib/images/comparison-discovery";
import { db } from "@/lib/db";
import { log } from "@/lib/log";
import { audit } from "@/lib/security/audit";
import { clearReviewedPriceOnly, markReviewedPriceOnly } from "./brands";
import { brandKey } from "@/lib/products/page-extract";

/**
 * Free-only official domains for brands that are NOT in the brand registry (the free reviewed-price
 * discovery, ./auto-discovery.ts, is the only reader). Resolved with the same free, deterministic
 * primitives as the comparison images (../../images/comparison-discovery.ts): the one fitting Wikidata
 * entity's official site, else strict guessed domains; accepted only when the homepage (robots.txt
 * respected, HTTP 200, no hop to another registrable domain, not parked, no bot challenge, never
 * worked around) names exactly the brand, and a guess also needs the title to begin with the brand,
 * to be the single such domain, and to share the review's subject words. Ambiguous or unverified: nothing
 * is stored and the review stays "no brand".
 *
 * Stored in AutomationSetting (`reviewed-price-brand:<normalized brand>`). Once verified, the maker photo needs a
 * registry row, so exactly like the Owner list (./owner-list.ts) a DISABLED CommerceBrand marked free-only is
 * created (./brands.ts): every paid selection leaves a disabled brand out, so no paid Apify discovery or crawl
 * can ever select it. The product's own brand field is not touched; a properly added (enabled) registry brand
 * of the same name always wins and retires the free-only store. Re-verified weekly, dropped when it stops verifying.
 */

const PREFIX = "reviewed-price-brand:";
const ACTOR = "reviewed-price-brand";
const DROP_AFTER_FAILURES = 3;
export const REVERIFY_AFTER_MS = 6 * 86_400_000;
/** A definite "no" (another site, parked, gone): dropped at once. Anything else may be passing and is counted. */
const CLEAN_NO = /DNS_FAILURE|BLOCKED_HOST|HTTP 404|HTTP 410|parking|does not name|content-type|another registrable domain|not https/;

export type FreeBrand = { key: string; /** The disabled, free-only registry row made for it. */ brandId?: string; name: string; domain: string; source: string; evidence: string; verifiedAt: string; failures: number };

export async function listFreeBrands(): Promise<FreeBrand[]> {
  const rows = await db.automationSetting.findMany({ where: { key: { startsWith: PREFIX } }, orderBy: { key: "asc" } });
  return rows.flatMap((r) => {
    try {
      const v = JSON.parse(r.value) as Partial<FreeBrand>;
      if (typeof v.domain !== "string" || typeof v.name !== "string") return [];
      return [{ key: r.key.slice(PREFIX.length), brandId: typeof v.brandId === "string" ? v.brandId : undefined, name: v.name, domain: v.domain, source: String(v.source ?? ""), evidence: String(v.evidence ?? ""), verifiedAt: String(v.verifiedAt ?? r.updatedAt.toISOString()), failures: Number(v.failures) || 0 }];
    } catch {
      return [];
    }
  });
}

const save = (b: FreeBrand) => {
  const { key, ...value } = b;
  const data = JSON.stringify(value);
  return db.automationSetting.upsert({ where: { key: PREFIX + key }, create: { key: PREFIX + key, value: data, updatedBy: ACTOR }, update: { value: data, updatedBy: ACTOR } });
};

/** A brand-shaped value for the free check: no id, so nothing stored for it can reference a CommerceBrand. */
export const asFreeBrand = (b: FreeBrand): CommerceBrand => ({ id: "", name: b.name, slug: b.key, officialDomain: b.domain, market: "US", currency: "USD", categories: [], discoveryUrls: [], productUrlPatterns: [], promoUrls: [], dealUrls: [], productUrls: [], enabled: false }) as unknown as CommerceBrand;

export type Resolved = { ok: true; domain: string; source: string; evidence: string; tried: string[] } | { ok: false; reason: string; tried: string[] };

/** The official domain of `brand`, verified, or why not. Never throws; free fetches only. */
export async function resolveBrandDomain(brand: string, context: string, opts: { sleep?: (ms: number) => Promise<void>; delayMs?: number } = {}): Promise<Resolved> {
  const tried: string[] = [];
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const gap = opts.delayMs ?? (process.env.VITEST ? 0 : 1_000);
  try {
    if (brandKey(brand).length < 3) return { ok: false, reason: "the brand name is too short to resolve safely", tried };
    const hints: DomainHint[] = [];
    const w = await wikidataOfficialDomain(brand, context);
    tried.push(`wikidata: ${w.domain ? `${w.domain} (${w.note})` : w.note}`);
    if (w.domain) hints.push({ domain: w.domain, source: "wikidata" });
    const independent = domainCandidates(brand, hints).filter((c) => !NEVER_OFFICIAL.has(c.domain));
    for (const c of independent) {
      const v = await verifyDomain(c.domain, brand);
      tried.push(`${c.domain} (${c.source}): ${v.ok ? "verified" : v.reason}`);
      if (v.ok) return { ok: true, domain: c.domain, source: c.source, evidence: v.verified.evidence, tried };
      // An independent domain that could not be read may be the real one: nothing is guessed in its place.
      if (!CLEAN_NO.test(v.reason)) return { ok: false, reason: `inconclusive: ${c.domain}: ${v.reason}`, tried };
    }
    const named: Array<{ domain: string; evidence: string; html: string }> = [];
    const guesses = guessedDomains(brand).filter((d) => !NEVER_OFFICIAL.has(d) && !independent.some((c) => c.domain === d));
    for (const [i, domain] of guesses.entries()) {
      const v = await verifyDomain(domain, brand);
      tried.push(`${domain} (guess): ${v.ok ? "names the brand" : v.reason}`);
      if (v.ok) named.push({ domain, evidence: v.verified.evidence, html: v.html });
      else if (!CLEAN_NO.test(v.reason) && !named.length) return { ok: false, reason: `inconclusive: ${domain} could not be read (${v.reason})`, tried };
      if ((v.ok || !/DNS_FAILURE|BLOCKED_HOST/.test(v.reason)) && i < guesses.length - 1 && gap > 0) await sleep(gap);
    }
    if (named.length > 1) return { ok: false, reason: `ambiguous: ${named.map((n) => n.domain).join(" and ")} both name "${brand}"`, tried };
    if (!named.length) return { ok: false, reason: "no domain is verifiably the brand's own", tried };
    const sig = pageSignals(named[0].html);
    if (!titleNamesTool(sig.title, brand)) return { ok: false, reason: `${named[0].domain} names "${brand}" only outside its <title>: not taken without an independent source`, tried };
    if (!sharesSubject(`${sig.title ?? ""} ${sig.h1 ?? ""} ${sig.text}`, context, brand)) return { ok: false, reason: `${named[0].domain} names "${brand}" but does not share the review's subject: not taken without an independent source`, tried };
    return { ok: true, domain: named[0].domain, source: "guess", evidence: named[0].evidence, tried };
  } catch (error) {
    return { ok: false, reason: `error: ${String(error).slice(0, 150)}`, tried };
  }
}

const slugOf = (name: string) => name.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);

/**
 * Stores the verified domain and makes its disabled, free-only registry row (idempotent, audited). An
 * existing brand of that name, enabled or not, is never changed: the registry wins and nothing is created.
 * Returns the row the free check should use, or null when the registry already has the brand.
 */
export async function storeFreeBrand(name: string, r: Extract<Resolved, { ok: true }>, now: Date): Promise<CommerceBrand | null> {
  const key = brandKey(name);
  const existing = (await db.commerceBrand.findMany()).filter((b) => brandKey(b.name) === key);
  const mine = (await listFreeBrands()).find((b) => b.key === key);
  if (existing.length) {
    const own = existing.find((b) => b.id === mine?.brandId && !b.enabled);
    if (!own) return null;
    await save({ ...mine!, domain: r.domain, evidence: r.evidence, source: r.source, verifiedAt: now.toISOString(), failures: 0 });
    return own;
  }
  const slug = slugOf(name);
  const taken = slug.length < 2 || (await db.commerceBrand.findUnique({ where: { slug }, select: { id: true } }));
  let created: CommerceBrand | null = null;
  if (!taken) {
    created = await db.commerceBrand.create({ data: { name: name.slice(0, 80), slug, officialDomain: r.domain, categories: [], enabled: false, priority: 0, notes: "Added automatically for the free reviewed-price discovery only (verified official domain). Enable it to allow (paid) crawling." } });
    await markReviewedPriceOnly(created.id, ACTOR);
    await audit({ actor: ACTOR }, { action: "commerce_brand.create", entityType: "commerce_brand", entityId: created.id, after: created, metadata: { source: "reviewed-price automatic brand domain", evidence: r.evidence, domain: r.domain } });
  }
  await save({ key, name, brandId: created?.id, domain: r.domain, source: r.source, evidence: r.evidence, verifiedAt: now.toISOString(), failures: 0 });
  return created;
}

/** Takes the brand out of the free check again: its mark goes, the (disabled) row is deleted when nothing references it. Never touches an enabled brand. */
async function retireBrand(b: FreeBrand, why: string) {
  if (b.brandId) {
    const row = await db.commerceBrand.findUnique({ where: { id: b.brandId } });
    if (row && !row.enabled) {
      await clearReviewedPriceOnly(row.id);
      const used = (await db.commerceProduct.count({ where: { brandId: row.id } })) + (await db.commerceRun.count({ where: { brandId: row.id } }));
      if (!used) await db.commerceBrand.delete({ where: { id: row.id } });
      await audit({ actor: ACTOR }, { action: "commerce_brand.free_only_retired", entityType: "commerce_brand", entityId: row.id, before: { name: row.name, officialDomain: row.officialDomain }, metadata: { reason: why.slice(0, 200), deleted: !used } });
    }
  }
  await db.automationSetting.deleteMany({ where: { key: PREFIX + b.key } });
}

/** Weekly: a stored domain that no longer verifies is dropped (a definite no at once, an unreadable site on the 3rd miss). Bounded, polite. */
export async function reverifyFreeBrands(now: Date, opts: { max?: number; delayMs?: number; force?: boolean } = {}): Promise<Array<{ brand: string; domain: string; outcome: string }>> {
  const out: Array<{ brand: string; domain: string; outcome: string }> = [];
  const due = (await listFreeBrands()).filter((b) => opts.force || now.getTime() - Date.parse(b.verifiedAt) >= REVERIFY_AFTER_MS).slice(0, opts.max ?? 8);
  for (const [i, b] of due.entries()) {
    if (i && (opts.delayMs ?? (process.env.VITEST ? 0 : 1_000)) > 0) await new Promise((r) => setTimeout(r, opts.delayMs ?? 1_000));
    // Added properly to the registry (enabled) later: the registry wins, this free-only store is retired.
    const proper = (await db.commerceBrand.findMany({ where: { enabled: true } })).some((x) => brandKey(x.name) === b.key);
    if (proper) {
      await retireBrand(b, "an enabled registry brand of this name exists");
      out.push({ brand: b.name, domain: b.domain, outcome: "superseded by a registry brand" });
      continue;
    }
    const v = await verifyDomain(b.domain, b.name).catch((e: unknown) => ({ ok: false as const, reason: String(e).slice(0, 100) }));
    if (v.ok) {
      await save({ ...b, verifiedAt: now.toISOString(), failures: 0 });
      out.push({ brand: b.name, domain: b.domain, outcome: "verified again" });
      continue;
    }
    const failures = b.failures + 1;
    if (!CLEAN_NO.test(v.reason) && failures < DROP_AFTER_FAILURES) {
      await save({ ...b, failures });
      out.push({ brand: b.name, domain: b.domain, outcome: `unreadable (${failures}/${DROP_AFTER_FAILURES}), kept for now: ${v.reason}` });
      continue;
    }
    await retireBrand(b, v.reason);
    log.warn("free brand domain dropped", { stage: "COMMERCE", brand: b.name, domain: b.domain, reason: v.reason.slice(0, 200) });
    out.push({ brand: b.name, domain: b.domain, outcome: `dropped: ${v.reason}` });
  }
  return out;
}
