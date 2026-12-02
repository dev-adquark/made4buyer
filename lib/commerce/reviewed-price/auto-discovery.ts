import type { CommerceBrand } from "@prisma/client";
import { codeKey, gtinKey, REVIEWED_LINK, reviewedProducts, type ReviewedCandidate } from "@/lib/commerce/reviewed-identity";
import { normalizeDestinationUrl, onDomain } from "@/lib/commerce/urls";
import { db } from "@/lib/db";
import { log } from "@/lib/log";
import { freeFetchOnly } from "@/lib/net/outbound-block";
import { LOGO_USER_AGENT } from "@/lib/net/page-parts";
import { checkRobots, robotsAllows } from "@/lib/net/robots";
import { safeFetch } from "@/lib/net/safe-fetch";
import { brandKey } from "@/lib/products/page-extract";
import { reviewedPriceBrands } from "./brands";
import { readTarget, type Target } from "./check";
import { AUTO_ACTOR, listAutoRows, saveAuto } from "./auto-rows";
import { asFreeBrand, listFreeBrands, resolveBrandDomain, reverifyFreeBrands, storeFreeBrand } from "./brand-domain";
import { checkOfficialUrl, listMappings, parseSeedList, reviewedEntity } from "./mapping";
import { exactNameKey, isEditionWord, nameTokens } from "./names";
import { ownerListText } from "./owner-list";

/**
 * Automatic discovery of the maker's official page for a published review that has none (no human, no
 * paid call, no AI). Free, deterministic sources only, per review whose brand is in the registry:
 *   1. products the commerce engine already stored for that brand (exact normalized name, or an exact
 *      model / MPN / GTIN) that no other product owns;
 *   2. the brand's own sitemap (robots.txt respected, ../discovery.ts) filtered by a URL that names
 *      exactly this product;
 *   3. a Shopify-style store's /products.json (only when robots.txt allows it).
 * A candidate is never trusted: it is read once with the normal free page read and accepted ONLY when
 * the normal strict judgement (./judge.ts, `auto`: the page states the exact name or a matching
 * identifier, the brand itself, the exact variant for a price, the photo on the maker's own hosts and
 * loading as an image) passes and gives a photo or a price. The owner-only relaxed modes are never
 * used. Nothing found: nothing changes (retried a week later). Rows live in AutomationSetting
 * (`reviewed-price-auto:<product id>`); hand-written rows (CSV or Admin) always win and are never touched.
 * The weekly check re-verifies every auto row and drops one that stops passing (recordAutoOutcome).
 */

export const MAX_REVIEWS_PER_RUN = 8;
const BUDGET_MS = 75_000;
const POLITE_DELAY_MS = 1_000;
const RETRY_AFTER_MS = 6 * 86_400_000;
const MAX_CANDIDATES = 3;
const CATALOG_PAGES = 3;
const MAX_SITEMAPS = 6;
const TRIED = "reviewed-price-auto-tried:";

// ── Candidate sources ───────────────────────────────────────────────────────

const PATH_WORDS = new Set(["products", "product", "p", "dp", "pd", "item", "items", "shop", "store", "buy", "us", "en", "en-us", "html", "htm", "www", "collections", "all"]);
const STOP = new Set(["the", "and", "with", "for", "by", "of", "new"]);
const ADDED_BAD = new Set(["pro", "max", "ultra", "plus", "mini", "lite", "fold", "flip", "xl", "xs", "se", "fe", "edge", "slim", "air", "neo", "prime", "go", "s", "a", "e", "r", "x", "kids", "jr", "junior", "lt", "sport", "classic", "case", "cases", "cover", "covers", "charger", "cable", "protector", "screen", "strap", "straps", "band", "bands", "mount", "stand", "dock", "bundle", "kit", "refurbished", "renewed", "certified", "replacement", "parts", "part", "filter", "filters", "sleeve", "skin", "skins", "insert", "pouch", "adapter", "battery", "accessory", "accessories", "gift", "card", "warranty", "protection", "plan"]);
const splitParts = (words: string[]) => words.flatMap((w) => w.match(/[a-z]+|\d+/g) ?? []);

/** True when one path segment names exactly this product (all its words in order, no other model, edition, number or accessory word). */
export function slugNamesProduct(url: string, productName: string, brand: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  const brandWords = new Set(nameTokens(brand, ""));
  const product = splitParts(nameTokens(productName, brand).filter((w) => !STOP.has(w) && !brandWords.has(w)));
  if (!product.length || product.join("").length < 4 || !product.some((w) => /[a-z]{2,}/.test(w))) return false;
  for (const seg of u.pathname.split("/").filter(Boolean)) {
    let text = seg;
    try {
      text = decodeURIComponent(seg);
    } catch {
      /* keep raw */
    }
    const parts = splitParts(text.replace(/\.(html?|aspx?|php)$/i, "").toLowerCase().split(/[^a-z0-9]+/).filter((w) => w && !PATH_WORDS.has(w) && !brandWords.has(w) && !STOP.has(w)));
    for (let i = 0; i + product.length <= parts.length; i++) {
      if (!product.every((w, j) => parts[i + j] === w)) continue;
      const added = [...parts.slice(0, i), ...parts.slice(i + product.length)];
      if (added.some((w) => ADDED_BAD.has(w) || isEditionWord(w) || /^\d+$/.test(w))) continue;
      if (added.length <= 2) return true;
    }
  }
  return false;
}

export type Candidate = { url: string; source: "stored" | "sitemap" | "shopify" };
export type Brand = CommerceBrand;
export type Wanting = { identity: ReviewedCandidate; brand: Brand };
type Pending = { identity: ReviewedCandidate; brand?: Brand };

const originOf = (domain: string) => `https://${domain.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "")}`;

/** A stored product of this brand that no other product owns and that is exactly this one by name or identifier. */
export async function storedCandidates(w: Wanting): Promise<Candidate[]> {
  const { identity, brand } = w;
  // A free-only brand (not in the registry) has no stored commerce products.
  if (!brand.id) return [];
  const want = exactNameKey(identity.name, identity.brand ?? "");
  const rows = await db.commerceProduct.findMany({
    where: { brandId: brand.id, OR: [{ productEntityId: null }, { productEntityId: identity.id }], canonicalUrl: { startsWith: "https://" } },
    select: { canonicalUrl: true, name: true, model: true, mpn: true, gtin: true },
    orderBy: [{ observedAt: "desc" }, { id: "asc" }],
  });
  const code = (v: string | null) => (v && codeKey(v).length >= 4 ? codeKey(v) : "");
  const mine = [code(identity.model), code(identity.mpn)].filter(Boolean);
  const out: Candidate[] = [];
  for (const r of rows) {
    if (r.canonicalUrl.includes("#") || !onDomain(r.canonicalUrl, brand.officialDomain)) continue;
    const byName = Boolean(want) && exactNameKey(r.name, identity.brand ?? "") === want;
    const byCode = [code(r.model), code(r.mpn)].some((c) => c && mine.includes(c)) || Boolean(gtinKey(identity.gtin) && gtinKey(r.gtin) === gtinKey(identity.gtin));
    if (byName || byCode) out.push({ url: r.canonicalUrl, source: "stored" });
  }
  return out;
}

export type Shared = { sitemap: Map<string, Promise<string[]>>; catalog: Map<string, Promise<Array<{ handle: string; title: string }>>> };

/**
 * Product URLs of the brand's own sitemaps that `accepts`: robots.txt is read first (a site that disallows
 * "/" or cannot be read is left alone; every sitemap and page path must be allowed), sitemaps come from the
 * registry's discovery URLs or robots.txt "Sitemap:" lines, never guessed; at most 6 files, 5 MB each.
 */
async function readSitemaps(brand: Brand, accepts: (url: string) => boolean): Promise<string[]> {
  const origin = originOf(brand.officialDomain);
  const opts = { timeoutMs: 8_000, maxRedirects: 3, readBody: true, standardPortsOnly: true, headers: { "User-Agent": LOGO_USER_AGENT(), Accept: "application/xml,text/xml,text/plain,*/*;q=0.5" } };
  const robots = await safeFetch(`${origin}/robots.txt`, { ...opts, maxBytes: 500_000 });
  if (!robots.ok && !(robots.status >= 400 && robots.status < 500)) return [];
  const rules = robots.ok ? (robots.body ?? "") : "";
  if (!robotsAllows(rules, "/")) return [];
  const allowed = (u: URL) => onDomain(u.toString(), brand.officialDomain) && u.protocol === "https:" && robotsAllows(rules, u.pathname + u.search);
  const listed = brand.discoveryUrls.length ? brand.discoveryUrls : [...rules.matchAll(/^\s*sitemap\s*:\s*(\S+)/gim)].map((m) => m[1]);
  const queue = listed.flatMap((x) => {
    try {
      const u = new URL(x);
      return allowed(u) ? [u.toString()] : [];
    } catch {
      return [];
    }
  });
  const seen = new Set(queue);
  const out: string[] = [];
  for (let read = 0; queue.length && read < MAX_SITEMAPS; read++) {
    const res = await safeFetch(queue.shift()!, { ...opts, maxBytes: 5_000_000 });
    if (!res.ok || !res.body) continue;
    const locs = [...res.body.matchAll(/<loc>\s*(?:<!\[CDATA\[)?\s*([^<\s]+?)\s*(?:\]\]>)?\s*<\/loc>/gi)].map((m) => m[1].replace(/&amp;/g, "&"));
    for (const loc of locs) {
      let u: URL;
      try {
        u = new URL(loc);
      } catch {
        continue;
      }
      if (!allowed(u)) continue;
      if (/<sitemapindex/i.test(res.body)) {
        // Product sitemaps first; a child is read at most once.
        if (!seen.has(u.toString())) {
          seen.add(u.toString());
          if (/product/i.test(u.pathname)) queue.unshift(u.toString());
          else queue.push(u.toString());
        }
      } else if (accepts(u.toString())) out.push(u.toString());
    }
  }
  return out;
}

const sitemapUrls = (brand: Brand, wants: Wanting[], shared: Shared): Promise<string[]> => {
  let p = shared.sitemap.get(brand.officialDomain);
  if (!p) {
    p = freeFetchOnly((u) => onDomain(u.toString(), brand.officialDomain), () => readSitemaps(brand, (url) => wants.some((x) => slugNamesProduct(url, x.identity.name, x.identity.brand ?? brand.name)))).catch(() => []);
    shared.sitemap.set(brand.officialDomain, p);
  }
  return p;
};

/** /products.json of a Shopify-style store, only when its robots.txt allows reading it. */
async function catalog(brand: Brand): Promise<Array<{ handle: string; title: string }>> {
  const origin = originOf(brand.officialDomain);
  const out: Array<{ handle: string; title: string }> = [];
  for (let page = 1; page <= CATALOG_PAGES; page++) {
    const url = `${origin}/products.json?limit=250&page=${page}`;
    if (!(await checkRobots(url).catch(() => ({ allowed: false }))).allowed) break;
    const res = await safeFetch(url, { timeoutMs: 8_000, maxRedirects: 2, readBody: true, maxBytes: 6_000_000, standardPortsOnly: true, headers: { "User-Agent": LOGO_USER_AGENT(), Accept: "application/json" } });
    if (!res.ok || !res.body || !onDomain(res.finalUrl, brand.officialDomain)) break;
    let products: unknown;
    try {
      products = (JSON.parse(res.body) as { products?: unknown }).products;
    } catch {
      break;
    }
    if (!Array.isArray(products) || !products.length) break;
    for (const x of products as Array<{ handle?: unknown; title?: unknown }>) if (typeof x.handle === "string" && typeof x.title === "string") out.push({ handle: x.handle, title: x.title });
    if (products.length < 250) break;
  }
  return out;
}

const shopifyCatalog = (brand: Brand, shared: Shared) => {
  let p = shared.catalog.get(brand.officialDomain);
  if (!p) {
    p = freeFetchOnly((u) => onDomain(u.toString(), brand.officialDomain), () => catalog(brand)).catch(() => []);
    shared.catalog.set(brand.officialDomain, p);
  }
  return p;
};

/** Candidates in order of trust: stored products, the sitemap, the store catalogue. Nothing is fetched for a source that has none. */
export async function candidatesFor(w: Wanting, shared: Shared, wantsOfBrand: Wanting[]): Promise<Candidate[]> {
  return webCandidates(w, shared, wantsOfBrand, await storedCandidates(w));
}

/** The sitemap and catalogue sources after the stored ones (no database read). */
export async function webCandidates(w: Wanting, shared: Shared, wantsOfBrand: Wanting[], first: Candidate[] = []): Promise<Candidate[]> {
  const out: Candidate[] = [];
  const add = (list: Candidate[]) => {
    for (const c of list) {
      const url = normalizeDestinationUrl(c.url);
      const ok = url && checkOfficialUrl(url, null, [w.brand.officialDomain]).ok;
      if (ok && !out.some((x) => x.url === url)) out.push({ ...c, url });
    }
  };
  const brand = w.identity.brand ?? w.brand.name;
  add(first);
  if (out.length < MAX_CANDIDATES) add((await sitemapUrls(w.brand, wantsOfBrand, shared)).filter((u) => slugNamesProduct(u, w.identity.name, brand)).sort((a, b) => a.length - b.length).slice(0, MAX_CANDIDATES).map((url) => ({ url, source: "sitemap" as const })));
  if (out.length < MAX_CANDIDATES) {
    const want = exactNameKey(w.identity.name, brand);
    add((await shopifyCatalog(w.brand, shared)).filter((x) => exactNameKey(x.title, brand) === want || slugNamesProduct(`/products/${x.handle}`, w.identity.name, brand)).slice(0, MAX_CANDIDATES).map((x) => ({ url: `${originOf(w.brand.officialDomain)}/products/${x.handle}`, source: "shopify" as const })));
  }
  return out.slice(0, MAX_CANDIDATES);
}

export const newShared = (): Shared => ({ sitemap: new Map(), catalog: new Map() });

// ── The run ─────────────────────────────────────────────────────────────────

export type AutoItem = { product: string; status: "FOUND" | "NOT_FOUND" | "NO_BRAND" | "ERROR"; url?: string; source?: string; price?: number; image?: string | null; reason: string };
export type AutoDiscoveryOptions = { now?: Date; maxReviews?: number; budgetMs?: number; delayMs?: number; dryRun?: boolean; /** The Owner list text (default: the repository's file). */ ownerText?: string; ignoreTried?: boolean };

/** Whether `identity` already has a page the weekly check reads: a mapping, an auto row, or a linked official product page. */
async function covered(ids: string[], brandOf: (id: string) => Brand | undefined) {
  const set = new Set<string>();
  for (const m of await listMappings()) set.add(m.productEntityId);
  for (const a of await listAutoRows()) set.add(a.productEntityId);
  const linked = await db.commerceProduct.findMany({ where: { identityStatus: "MATCHED", productEntityId: { in: ids } }, select: { productEntityId: true, canonicalUrl: true } });
  for (const l of linked) {
    const b = brandOf(l.productEntityId!);
    if (b && l.canonicalUrl.startsWith("https://") && onDomain(l.canonicalUrl, b.officialDomain)) set.add(l.productEntityId!);
  }
  return set;
}

export async function runAutoDiscovery(trigger: string, opts: AutoDiscoveryOptions = {}) {
  const now = opts.now ?? new Date();
  const deadline = Date.now() + (opts.budgetMs ?? BUDGET_MS);
  const delay = opts.delayMs ?? (process.env.VITEST ? 0 : POLITE_DELAY_MS);
  const identities = await reviewedProducts();
  const brands = await reviewedPriceBrands();
  // Registry brands first; then the free-only verified domains of brands that are not in the registry (never a CommerceBrand row).
  const verifiedAgain = opts.dryRun ? [] : await reverifyFreeBrands(now, { delayMs: delay });
  const freeBrands = (await listFreeBrands()).map((b) => asFreeBrand(b));
  const brandOfIdentity = (i: ReviewedCandidate) => brands.find((b) => brandKey(b.name) === brandKey(i.brand)) ?? freeBrands.find((b) => brandKey(b.name) === brandKey(i.brand));
  const byId = new Map(identities.map((i) => [i.id, i]));
  const have = await covered(identities.map((i) => i.id), (id) => (byId.get(id) ? brandOfIdentity(byId.get(id)!) : undefined));
  // A person's decisions win: a row in the Owner list (even one not accepted yet) and a removed URL are left alone.
  const handWritten = new Set<string>();
  try {
    for (const r of parseSeedList(opts.ownerText ?? ownerListText())) {
      const e = r.error ? null : await reviewedEntity(r.ref);
      if (e) handWritten.add(e.id);
    }
  } catch (error) {
    log.warn("auto discovery: owner list unreadable", { stage: "COMMERCE", error: String(error).slice(0, 200) });
  }
  const history = await db.auditLog.findMany({ where: { action: { in: ["reviewed_price.url_set", "reviewed_price.url_removed"] } }, select: { action: true, entityId: true }, orderBy: { createdAt: "asc" } });
  const last = new Map(history.map((h) => [h.entityId, h.action]));
  const marks = new Map((await db.automationSetting.findMany({ where: { key: { startsWith: TRIED } }, select: { key: true, value: true } })).map((r) => [r.key.slice(TRIED.length), Date.parse(r.value) || 0]));
  const needy = identities.filter((i) => !have.has(i.id) && !handWritten.has(i.id) && last.get(i.id) !== "reviewed_price.url_removed");
  const items: AutoItem[] = [];
  const workable: Pending[] = [];
  for (const i of needy) {
    const brand = brandOfIdentity(i);
    // A brand with no known domain is resolved (free, verified) inside the run; a product with no brand at all cannot be.
    if (!brand && !brandKey(i.brand)) items.push({ product: i.name, status: "NO_BRAND", reason: "the product has no brand (its brand field is set only by the product-brand rule)" });
    else if (opts.ignoreTried || now.getTime() - (marks.get(i.id) ?? 0) >= RETRY_AFTER_MS) workable.push({ identity: i, brand });
  }
  workable.sort((a, b) => (marks.get(a.identity.id) ?? 0) - (marks.get(b.identity.id) ?? 0) || a.identity.id.localeCompare(b.identity.id));
  const batch = workable.slice(0, opts.maxReviews ?? MAX_REVIEWS_PER_RUN);
  const shared = newShared();
  let fetched = 0;
  const pause = async () => {
    if (fetched++ && delay > 0) await new Promise((r) => setTimeout(r, delay));
  };

  // First, a verified official domain for every brand of the batch that the registry does not know.
  const markTried = (id: string) => (opts.dryRun ? Promise.resolve() : db.automationSetting.upsert({ where: { key: TRIED + id }, create: { key: TRIED + id, value: now.toISOString(), updatedBy: AUTO_ACTOR }, update: { value: now.toISOString() } }).then(() => undefined, () => undefined));
  const resolvedBrands = new Map<string, Awaited<ReturnType<typeof resolveBrandDomain>>>();
  const ready: Wanting[] = [];
  const madeBrands = new Map<string, Awaited<ReturnType<typeof storeFreeBrand>>>();
  for (const p of batch) {
    if (p.brand) {
      ready.push({ identity: p.identity, brand: p.brand });
      continue;
    }
    const name = p.identity.brand!;
    if (Date.now() >= deadline) break;
    let r = resolvedBrands.get(brandKey(name));
    if (!r) {
      try {
        const link = await db.contentEntity.findFirst({ where: { productEntityId: p.identity.id, ...REVIEWED_LINK }, select: { review: { select: { canonicalTitle: true, productName: true, summary: true, body: true } } } });
        const context = [link?.review.canonicalTitle, link?.review.productName, link?.review.summary, link?.review.body?.slice(0, 4000)].filter(Boolean).join(" ");
        r = await resolveBrandDomain(name, context, { delayMs: delay });
      } catch (error) {
        r = { ok: false, reason: `error: ${String(error).slice(0, 150)}`, tried: [] };
      }
      resolvedBrands.set(brandKey(name), r);
      if (r.ok && !opts.dryRun) madeBrands.set(brandKey(name), await storeFreeBrand(name, r, now));
    }
    if (r.ok && madeBrands.get(brandKey(name)) === null) {
      items.push({ product: p.identity.name, status: "NO_BRAND", reason: `the registry already has a brand named "${name}" that the free check may not read (disabled by an admin): left as it is` });
      await markTried(p.identity.id);
    } else if (r.ok) ready.push({ identity: p.identity, brand: madeBrands.get(brandKey(name)) ?? asFreeBrand({ key: brandKey(name), name, domain: r.domain, source: r.source, evidence: r.evidence, verifiedAt: now.toISOString(), failures: 0 }) });
    else {
      items.push({ product: p.identity.name, status: "NO_BRAND", reason: `brand "${name}" is not in the brand registry and no verified official domain was found: ${r.reason}`.slice(0, 400) });
      await markTried(p.identity.id);
    }
  }

  for (const w of ready) {
    if (Date.now() >= deadline) break;
    const item: AutoItem = { product: w.identity.name, status: "NOT_FOUND", reason: "no candidate page" };
    items.push(item);
    try {
      const cands = await candidatesFor(w, shared, ready.filter((x) => x.brand.officialDomain === w.brand.officialDomain));
      const why: string[] = [];
      for (const c of cands) {
        if (Date.now() >= deadline) break;
        // One page = one product: never one a hand-confirmed or other product already owns.
        const owner = await db.commerceProduct.findUnique({ where: { canonicalUrl: c.url }, select: { productEntityId: true } });
        if (owner?.productEntityId && owner.productEntityId !== w.identity.id) {
          why.push(`${c.url}: belongs to another product`);
          continue;
        }
        await pause();
        const t: Target = { identity: w.identity, url: c.url, variant: null, confirmed: false, auto: true, brand: w.brand, lastChecked: 0 };
        const read = await readTarget(t, now);
        const j = read.judgement;
        if (!j.ok) {
          why.push(`${c.url}: ${j.code}`);
          continue;
        }
        if (!j.price && !read.image) {
          why.push(`${c.url}: exact page, but neither a price nor a loadable maker photo`);
          continue;
        }
        Object.assign(item, { status: "FOUND", url: c.url, source: c.source, price: j.price?.price, image: read.image?.src ?? null, reason: `accepted by the strict page checks (${j.basis})${j.price ? "" : "; photo only"}` });
        if (!opts.dryRun) await saveAuto({ productEntityId: w.identity.id, url: c.url, source: c.source, foundAt: now.toISOString(), verifiedAt: now.toISOString(), failures: 0 });
        break;
      }
      if (item.status !== "FOUND") item.reason = cands.length ? `no candidate passed: ${why.join("; ")}`.slice(0, 400) : "no exact page found in the stored products, the sitemap or the store catalogue";
    } catch (error) {
      Object.assign(item, { status: "ERROR", reason: String(error).slice(0, 200) });
      log.warn("auto discovery failed for a review", { stage: "COMMERCE", product: w.identity.name, error: String(error).slice(0, 200) });
    } finally {
      await markTried(w.identity.id);
    }
  }
  const count = (s: AutoItem["status"]) => items.filter((i) => i.status === s).length;
  const result = { reviewed: identities.length, withoutPage: needy.length, attempted: items.filter((i) => i.status !== "NO_BRAND").length, found: count("FOUND"), notFound: count("NOT_FOUND"), noBrand: count("NO_BRAND"), brandsChecked: verifiedAgain, errors: count("ERROR"), deferred: Math.max(0, workable.length - batch.length), items: items.slice(0, 100) };
  log.info("reviewed price auto discovery", { stage: "COMMERCE", trigger, ...{ ...result, items: undefined } });
  return result;
}
