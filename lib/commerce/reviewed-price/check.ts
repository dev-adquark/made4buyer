import type { CommerceBrand, Prisma } from "@prisma/client";
import { commerceAudit } from "@/lib/commerce/audit";
import { fetchDirectPage } from "@/lib/commerce/direct-crawl";
import { reviewedProducts, type ReviewedCandidate } from "@/lib/commerce/reviewed-identity";
import { normalizeDestinationUrl, onDomain } from "@/lib/commerce/urls";
import { recordIdentityDecision, recordPriceChange } from "@/lib/commerce/verification-events";
import { db } from "@/lib/db";
import { officialImageUrl, PRODUCT_IMAGES_VERSION, storedDealImages, type StoredDealImage } from "@/lib/images/deal-image";
import { onMakerImageCdn, onOfficialImageCdn } from "@/lib/images/remote-patterns";
import { log } from "@/lib/log";
import { freeFetchOnly } from "@/lib/net/outbound-block";
import { LOGO_USER_AGENT } from "@/lib/net/page-parts";
import { checkRobots } from "@/lib/net/robots";
import { safeFetch } from "@/lib/net/safe-fetch";
import { brandKey, registrableDomain } from "@/lib/products/page-extract";
import { dropSpecFacts, saveSpecFacts } from "@/lib/products/spec-store";
import { specsFromPage, type SpecResult } from "@/lib/products/specs";
import { sha256, stableStringify } from "@/lib/util/text";
import { AUTO_REASON, dropAutoRow, listAutoRows, recordAutoOutcome } from "./auto-rows";
import { asFreeBrand, listFreeBrands } from "./brand-domain";
import { reviewedPriceBrands } from "./brands";
import { embeddedVariants } from "./embedded";
import { judgePage, type Judgement } from "./judge";
import { CONFIRMED_REASON, checkOfficialUrl, listMappings, officialModeImage, ownerPhotoAllowed, pageDomains, sharesPage } from "./mapping";
import { looksLikeGraphic, pageNamesImage } from "./names";
import { lastCheckedTimes, markChecked, turnOrder } from "./order";
import { recordPageOutcome } from "./page-gone";

/**
 * reviewed-price-check: for each reviewed product with an admin-confirmed official URL (or an
 * already linked official page), reads that page ONCE (no retry) with a free direct HTTPS fetch,
 * robots.txt respected, and stores the price, the product photo and the category specs only on an exact identity.
 *
 * Free by construction: every fetch runs inside freeFetchOnly() (only the brand's official domain
 * and the listed product CDNs are reachable; every paid-API call is refused), and no module in this
 * file's import graph calls a paid API (tests/unit/reviewed-price-guard.test.ts). Page rebuilds and
 * the image row are the caller's `publish` hook (./publish.ts).
 *
 * One exception to "only from a page that was read": a maker page that refuses the read with HTTP 403
 * (robots.txt allowing it) can still give its product a photo, never a price or a spec, when the Owner
 * list marks the row `owner-confirmed-photo`, the photo is on the maker's own listed domain, and the
 * photo itself loads as an image in this run. The site is never asked a second way (no retry, no
 * other headers). A page that can be read is judged as always; the mark changes nothing for it.
 *
 * Owner list mode `official-image` (software, or a catalogue photo): the page is never requested. The
 * row's hand-checked image, on a host that rule allows (ownerImageAllowed), is attached as a photo
 * only, in a run where it loads as an image.
 */

export const REVIEWED_PRICE_ACTOR = "reviewed-price-check";
/** Not "PRODUCT": one confirmed page says nothing about a brand having been crawled (official.ts). */
const RUN_PURPOSE = "REVIEWED_PRICE";
const CRON_BUDGET_MS = 60_000;
const MANUAL_BUDGET_MS = 230_000;
const PARALLEL_HOSTS = 4;
const REPORT_LIMIT = 100;
/** Some official store pages are large (Google Store: about 4 MB). */
const PAGE_MAX_BYTES = 6_000_000;

export type Target = { identity: ReviewedCandidate; url: string; variant: string | null; /** An automatically found page (./auto-discovery.ts): the strict, unconfirmed judgement only. */ auto?: boolean; photoOnly?: boolean; image?: string | null; ownerPhoto?: boolean; pageName?: string | null; officialImage?: boolean; confirmed: boolean; brand: CommerceBrand; lastChecked: number };
export type CheckRow = { product: string; url: string; source: "mapped" | "linked"; status: "PRICE" | "NO_PRICE" | "REJECTED" | "FETCH_FAILED" | "NOT_REACHED" | "ERROR"; reason: string | null; price?: number; currency?: string; image?: string | null; specs?: Record<string, string>; specConflicts?: string[]; };
export type PriceChange = { productEntityId: string; image: string | null; /** The image of an official-image row. */ officialImage?: boolean };
export type CheckOptions = { dryRun?: boolean; now?: Date; budgetMs?: number; publish?: (changes: PriceChange[]) => Promise<void> };

async function targets(dryRun?: boolean): Promise<{ list: Target[]; skipped: CheckRow[]; reviewed: number }> {
  const identities = await reviewedProducts();
  const byId = new Map(identities.map((i) => [i.id, i]));
  const brands = await reviewedPriceBrands();
  const brandFor = (identity: ReviewedCandidate, url: string, officialImage?: boolean) => brands.find((b) => brandKey(b.name) === brandKey(identity.brand) && pageDomains(b.officialDomain, officialImage).some((d) => onDomain(url, d)));
  const list: Target[] = [];
  const skipped: CheckRow[] = [];
  const mapped = new Set<string>();
  for (const m of await listMappings()) {
    const identity = byId.get(m.productEntityId);
    if (!identity) continue; // no longer a published review
    mapped.add(identity.id);
    const brand = brandFor(identity, m.url, m.officialImage);
    // Re-checked at run time: the registry may have changed since the URL was added.
    const valid = brand ? checkOfficialUrl(m.url, m.variant, pageDomains(brand.officialDomain, m.officialImage), { allowHome: m.officialImage }) : null;
    if (!brand || !valid?.ok) skipped.push({ product: identity.name, url: m.url, source: "mapped", status: "REJECTED", reason: valid && !valid.ok ? valid.error : `not on an enabled official domain of brand "${identity.brand}"` });
    else list.push({ identity, url: valid.url, variant: m.variant, photoOnly: m.photoOnly, image: m.image, ownerPhoto: m.ownerPhoto, pageName: m.pageName, officialImage: m.officialImage, confirmed: true, brand, lastChecked: 0 });
  }
  // Automatically found pages: never over a hand-written row, re-checked against the registry each run.
  const freeBrands = (await listFreeBrands()).map(asFreeBrand);
  for (const a of await listAutoRows()) {
    const identity = byId.get(a.productEntityId);
    if (!identity || mapped.has(identity.id)) continue;
    mapped.add(identity.id);
    // A registry brand, else a free-only verified domain (never a CommerceBrand row).
    const brand = brandFor(identity, a.url) ?? freeBrands.find((b) => brandKey(b.name) === brandKey(identity.brand) && onDomain(a.url, b.officialDomain));
    const valid = brand ? checkOfficialUrl(a.url, null, [brand.officialDomain]) : null;
    if (!brand || !valid?.ok) {
      if (!dryRun) await dropAutoRow(identity.id, a.url);
      skipped.push({ product: identity.name, url: a.url, source: "linked", status: "REJECTED", reason: `${valid && !valid.ok ? valid.error : `not on an enabled official domain of brand "${identity.brand}"`}${dryRun ? "" : " [auto page dropped]"}` });
    } else list.push({ identity, url: valid.url, variant: null, confirmed: false, auto: true, brand, lastChecked: 0 });
  }
  const linked = await db.commerceProduct.findMany({
    where: { identityStatus: "MATCHED", productEntityId: { in: identities.filter((i) => !mapped.has(i.id)).map((i) => i.id) } },
    select: { productEntityId: true, canonicalUrl: true },
    orderBy: [{ observedAt: "desc" }, { id: "asc" }],
  });
  for (const p of linked) {
    const identity = byId.get(p.productEntityId!)!;
    if (list.some((t) => t.identity.id === identity.id)) continue;
    const brand = brandFor(identity, p.canonicalUrl);
    if (brand && p.canonicalUrl.startsWith("https://")) list.push({ identity, url: p.canonicalUrl, variant: null, confirmed: false, brand, lastChecked: 0 });
  }
  // Longest unchecked first, so products a time-limited run did not reach go first next time. A
  // product without a mark counts from its latest stored price, else as never checked.
  const marks = await lastCheckedTimes();
  const offers = await db.commerceOffer.findMany({ where: { product: { productEntityId: { in: list.map((t) => t.identity.id) } } }, select: { observedAt: true, product: { select: { productEntityId: true } } } });
  for (const t of list) t.lastChecked = marks.get(t.identity.id) ?? Math.max(0, ...offers.filter((o) => o.product.productEntityId === t.identity.id).map((o) => o.observedAt.getTime()));
  list.sort(turnOrder);
  return { list, skipped, reviewed: identities.length };
}

/** Whether `src` answers now with an image (robots.txt respected), ending on an address `accepts` allows. */
async function loadsAsImage(src: string, accepts: (url: string) => boolean): Promise<boolean> {
  if (!(await checkRobots(src).catch(() => ({ allowed: false }))).allowed) return false;
  const opts = { timeoutMs: 8_000, maxRedirects: 3, standardPortsOnly: true, headers: { "User-Agent": LOGO_USER_AGENT(), Accept: "image/*" } };
  let res = await safeFetch(src, { ...opts, method: "HEAD" });
  if (!res.error && [403, 405, 501].includes(res.status)) res = await safeFetch(src, { ...opts, headers: { ...opts.headers, Range: "bytes=0-0" } });
  const type = (res.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
  return !res.error && (res.status === 200 || res.status === 206) && type.startsWith("image/") && type !== "image/svg+xml" && accepts(res.finalUrl);
}

/** The first candidate photo that loads as an image from the brand's domain or product CDN. */
async function verifiedImage(candidates: StoredDealImage[], pageUrl: string, officialDomain: string): Promise<StoredDealImage | null> {
  const domain = registrableDomain(new URL(pageUrl).hostname.toLowerCase());
  if (domain !== registrableDomain(officialDomain.toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, ""))) return null;
  for (const c of candidates.slice(0, 3)) {
    // Award and press graphics are not product photos.
    if (officialImageUrl(c.src, pageUrl, domain) !== c.src || looksLikeGraphic(c.src)) continue;
    if (await loadsAsImage(c.src, (u) => Boolean(officialImageUrl(u, pageUrl, domain)))) return c;
  }
  return null;
}

/** `unread`: the page refused the read; only the owner-confirmed photo is known (no name, price or spec from the page). */
type Read = { judgement: Judgement; page: Record<string, unknown> | null; image: StoredDealImage | null; specs?: SpecResult; unread?: boolean };

/** The fetch failures that mean "the site refused this reader", not "the page is gone" or "robots.txt says no". */
const REFUSED = new Set(["HTTP_403"]);
export const OWNER_PHOTO_BASIS = "owner-confirmed photo";
export const OFFICIAL_IMAGE_BASIS = "owner-confirmed official image";

/** A photo-only result for a page whose content is not known: no name, price or spec comes from it. */
function photoWithoutPage(t: Target, image: StoredDealImage, why: { note: string; method: string; priceReason: string; page: Record<string, unknown> }): Read {
  const record = { ok: true as const, pageUrl: t.url, requestUrl: t.url, canonicalUrl: t.url, notes: [why.note], product: { name: t.identity.name, url: t.url, extractedFrom: [] }, specs: [], images: [], productImages: [image], offers: [], breadcrumbs: [], extractionMethod: why.method, crawlLabel: "PRODUCT" as const };
  return { judgement: { ok: true, basis: "brand+name", record, price: null, priceReason: why.priceReason }, page: why.page, image, unread: true };
}

/**
 * The owner-confirmed photo of a page that refused the read: only for a row marked so, a photo on the
 * maker's own listed domain, and only when that photo loads as an image now. Null leaves the failure as it is.
 */
async function ownerConfirmedPhoto(t: Target, failure: { code: string; reason: string }): Promise<Read | null> {
  if (!t.confirmed || !t.ownerPhoto || !REFUSED.has(failure.code) || !ownerPhotoAllowed(t.image, t.brand.officialDomain)) return null;
  const image = await verifiedImage([{ src: t.image, alt: null, source: "admin-confirmed" }], t.url, t.brand.officialDomain);
  if (!image) return null;
  const priceReason = `the maker's page refused the read (${failure.code}): owner-confirmed photo only, no price`;
  return photoWithoutPage(t, image, { note: `page not read: ${failure.code}`, method: "owner-confirmed-photo", priceReason, page: { url: t.url, unread: failure.code, reason: failure.reason } });
}

/** An official-image row: only its hand-checked image is requested, never the page. */
async function officialImageRead(t: Target): Promise<Read> {
  const failed = (reason: string): Read => ({ judgement: { ok: false, code: "IMAGE_UNAVAILABLE", reason }, page: null, image: null });
  const src = t.image;
  if (!t.confirmed || !officialModeImage(src, t.brand.officialDomain)) return failed("the row's image is not on a host allowed for this maker");
  if (!(await loadsAsImage(src, (u) => officialModeImage(u, t.brand.officialDomain)))) return failed("the official image did not load as an image");
  const priceReason = "official image only: the page is not read, no price";
  return photoWithoutPage(t, { src, alt: null, source: "owner-official-image" }, { note: "page not read: official-image row", method: "owner-official-image", priceReason, page: { url: t.url, unread: "OFFICIAL_IMAGE_ROW", image: src } });
}

/** The confirmed variant's title ("Black Ballistic/…"), which picks its line in a per-material spec list. */
function variantTitle(page: Record<string, unknown>, variant: string | null): string | null {
  const list = (page.shopifyProduct as { variants?: Array<{ sku?: unknown; id?: unknown; title?: unknown }> } | null)?.variants;
  const v = variant && Array.isArray(list) ? list.find((x) => [x.sku, x.id, x.title].some((y) => String(y).toLowerCase() === variant.toLowerCase())) : undefined;
  return typeof v?.title === "string" ? v.title : null;
}

export function readTarget(t: Target, now: Date): Promise<Read> {
  const maker = registrableDomain(t.brand.officialDomain.toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, ""));
  if (t.officialImage) return freeFetchOnly((u) => officialModeImage(u.toString(), t.brand.officialDomain), () => officialImageRead(t));
  const permitted = (u: URL) => onDomain(u.toString(), t.brand.officialDomain) || onOfficialImageCdn(u.toString()) || onMakerImageCdn(u.toString(), maker);
  return freeFetchOnly(permitted, async () => {
    const r = await fetchDirectPage(t.url, "PRODUCT", { maxBytes: PAGE_MAX_BYTES });
    if (!r.ok) return (await ownerConfirmedPhoto(t, r)) ?? { judgement: { ok: false as const, code: r.code, reason: r.reason }, page: null, image: null };
    // Kept with the stored raw page: the variant data the price may have come from.
    const page: Record<string, unknown> = { ...r.page, embeddedVariants: embeddedVariants(r.html) };
    const judgement = judgePage(page, t, now);
    // A confirmed photo replaces whatever the page offers, and only when the page names it: never a fallback.
    if (judgement.ok && t.image) judgement.record.productImages = pageNamesImage(r.html, t.image, String(page.url)) ? [{ src: t.image, alt: null, source: "admin-confirmed" }] : [];
    const image = judgement.ok ? await verifiedImage(judgement.record.productImages, judgement.record.canonicalUrl, t.brand.officialDomain) : null;
    // Specs only from a page accepted as this exact product.
    const specs = judgement.ok ? specsFromPage(r.html, { name: t.identity.name, brand: t.identity.brand ?? "", variant: variantTitle(page, t.variant) }, (judgement.record.specs ?? []).map((s) => ({ name: s.name, value: s.value }))) : undefined;
    return { judgement, page, image, specs };
  });
}

/**
 * Stores one accepted page: the raw page as it was read (history, never overwritten), the product it
 * is, and, when it states one price, the offer. Returns false when the URL belongs to another product.
 */
async function store(t: Target, read: Read & { judgement: Judgement & { ok: true } }, trigger: string, now: Date): Promise<boolean> {
  const { judgement: j, image } = read;
  const url = normalizeDestinationUrl(t.url)!;
  // Two products confirmed on one page (distinct variants): the second is stored under "url#variant=…";
  // its offer still links to the page itself.
  const own = t.confirmed && t.variant ? `${url}#variant=${encodeURIComponent(t.variant.toLowerCase())}` : null;
  let storedUrl = url;
  let existing = own ? await db.commerceProduct.findUnique({ where: { canonicalUrl: own } }) : null;
  if (existing) storedUrl = own!;
  else {
    existing = await db.commerceProduct.findUnique({ where: { canonicalUrl: url } });
    if (existing?.productEntityId && existing.productEntityId !== t.identity.id) {
      if (!own || !(await sharesPage(t.identity.id, url, existing.productEntityId))) return false;
      storedUrl = own;
      existing = null;
    }
  }
  const run = await db.commerceRun.create({ data: { purpose: RUN_PURPOSE, brandId: t.brand.id || null, actorId: REVIEWED_PRICE_ACTOR, trigger, status: "COLLECTED", startUrls: 1, pagesProcessed: 1, extracted: 1, accepted: 1, rejected: 0, startedAt: now, collectedAt: now, finishedAt: now } });
  const raw = await db.commerceRawRecord.create({ data: { runId: run.id, url, purpose: RUN_PURPOSE, payload: read.page as Prisma.InputJsonValue, contentHash: sha256(stableStringify(read.page)), fetchedAt: now } });
  const prev = (existing?.data ?? {}) as Record<string, unknown>;
  const kept = storedDealImages(prev).filter((x) => x.src !== image?.src);
  const p = j.record.product;
  // An unread page states nothing: what an earlier read stored (name, offers) stays; only the photo is new.
  const keep = Boolean(read.unread && existing);
  const unreadBasis = t.officialImage ? OFFICIAL_IMAGE_BASIS : OWNER_PHOTO_BASIS;
  const basis = read.unread ? unreadBasis : j.basis;
  const fromPage = keep ? {} : { product: p, offers: j.record.offers, pageUrl: j.record.pageUrl, extractionMethod: `${REVIEWED_PRICE_ACTOR}:${j.record.extractionMethod}`, identityBasis: basis };
  const data = { ...prev, ...fromPage, productImages: image ? [image, ...kept] : kept, productImagesV: PRODUCT_IMAGES_VERSION } as unknown as Prisma.InputJsonValue;
  const matched = t.pageName && !read.unread ? `owner-confirmed page name "${t.pageName}" for "${t.identity.name}"` : `exact ${j.basis} match with "${t.identity.name}"`;
  const reason = read.unread ? `${CONFIRMED_REASON}: ${t.officialImage ? "the page is not read" : "the page refused the read"}; ${unreadBasis} for "${t.identity.name}"` : `${t.confirmed ? CONFIRMED_REASON : t.auto ? AUTO_REASON : "linked official page (reviewed-price-check)"}: ${matched}`;
  const cols = { brandId: t.brand.id || null, productEntityId: t.identity.id, identityStatus: "MATCHED", identityReason: reason, name: keep ? existing!.name : p.name!, model: p.model ?? existing?.model ?? null, mpn: p.mpn ?? existing?.mpn ?? null, sku: p.sku ?? existing?.sku ?? null, gtin: p.gtin ?? existing?.gtin ?? null, data, lastRawId: raw.id, observedAt: now };
  const product = existing ? await db.commerceProduct.update({ where: { id: existing.id }, data: cols }) : await db.commerceProduct.create({ data: { canonicalUrl: storedUrl, ...cols } });
  if (existing?.productEntityId !== t.identity.id || existing.identityStatus !== "MATCHED") {
    await db.commerceMatchLog.create({ data: { commerceProductId: product.id, productEntityId: t.identity.id, result: "MATCHED", basis, reason } });
    await recordIdentityDecision({ commerceProductId: product.id, result: "MATCHED", basis, reason, productEntityId: t.identity.id, nearEntityId: null, sourceUrl: url, at: now });
    await commerceAudit(existing ? "PRODUCT_UPDATED" : "PRODUCT_CREATED", "commerce_product", product.id, { after: { identityStatus: "MATCHED", productEntityId: t.identity.id }, metadata: { url, reason } });
  }
  // Nothing was read, so nothing the page said earlier is withdrawn.
  if (read.unread) return true;
  const found = read.specs?.specs ?? [];
  await dropSpecFacts(t.identity.id, url, found.map((s) => s.field));
  await saveSpecFacts(t.identity.id, found.map((s) => ({ field: s.field, value: s.value, unit: null, source: "MANUFACTURER" as const, sourceName: t.brand.name, sourceUrl: url, observedAt: now, matchBasis: j.basis, method: s.method })));
  if (!j.price) return true;
  // The seller is the maker itself, never a name taken from the page.
  const fields = { seller: t.brand.name, sellerType: "MANUFACTURER", ...j.price, observedAt: now, sourceRawId: raw.id, status: "FRESH", linkStatus: "OK", linkCheckedAt: now };
  const key = { productId_destinationUrl: { productId: product.id, destinationUrl: url } };
  const before = await db.commerceOffer.findUnique({ where: key, select: { price: true, listPrice: true, currency: true } });
  const offer = await db.commerceOffer.upsert({ where: key, create: { productId: product.id, destinationUrl: url, ...fields }, update: fields });
  await recordPriceChange({ offerId: offer.id, before, after: { price: j.price.price, listPrice: j.price.listPrice, currency: j.price.currency }, sourceUrl: url, at: now });
  if ((before?.price ?? null) !== j.price.price) await commerceAudit("PRICE_UPDATED", "commerce_offer", offer.id, { before: { price: before?.price ?? null, currency: before?.currency ?? null }, after: { price: j.price.price, currency: j.price.currency }, metadata: { url, created: !before } });
  return true;
}

/** `dryRun` reads the pages and reports what would be stored; nothing is written. */
export async function runReviewedPriceCheck(trigger: string, opts: CheckOptions = {}) {
  const now = opts.now ?? new Date();
  const budget = opts.budgetMs ?? (trigger === "cron" ? CRON_BUDGET_MS : MANUAL_BUDGET_MS);
  const deadline = Date.now() + budget;
  const { list, skipped, reviewed } = await targets(opts.dryRun);
  const rows: CheckRow[] = [...skipped];
  const changes: PriceChange[] = [];

  const one = async (t: Target) => {
    const row: CheckRow = { product: t.identity.name, url: t.url, source: t.confirmed ? "mapped" : "linked", status: "NOT_REACHED", reason: "run time limit reached" };
    rows.push(row);
    const left = deadline - Date.now();
    if (left <= 0) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // A read cut off early keeps its turn; one that had most of the run does not, so it cannot block the rest.
    let turnTaken = true;
    try {
      // Reading writes nothing, so a read still going at the deadline is simply abandoned.
      const read = await Promise.race([readTarget(t, now), new Promise<null>((r) => (timer = setTimeout(() => r(null), left)))]);
      if (!read) {
        turnTaken = left >= budget / 2;
        return;
      }
      const j = read.judgement;
      if (!j.ok) {
        Object.assign(row, { status: read.page ? "REJECTED" : "FETCH_FAILED", reason: `${j.code}: ${j.reason}` });
        return;
      }
      Object.assign(row, { status: j.price ? "PRICE" : "NO_PRICE", reason: j.priceReason, image: read.image?.src ?? null, ...(j.price ? { price: j.price.price, currency: j.price.currency } : {}) });
      if (read.specs) Object.assign(row, { specs: Object.fromEntries(read.specs.specs.map((s) => [s.field, s.value])), specConflicts: read.specs.conflicts.map((c) => `${c.field}: ${c.values.join(" | ")}`) });
      if (opts.dryRun) return;
      if (!(await store(t, { ...read, judgement: j }, trigger, now))) {
        Object.assign(row, { status: "REJECTED", reason: "URL_TAKEN: this URL's stored product belongs to another reviewed product" });
        return;
      }
      // Every stored page is published: new, changed or withdrawn specs reach the page too.
      changes.push({ productEntityId: t.identity.id, image: read.image?.src ?? null, ...(t.officialImage ? { officialImage: true } : {}) });
    } catch (error) {
      Object.assign(row, { status: "ERROR", reason: String(error).slice(0, 300) });
      log.warn("reviewed price check failed", { stage: "COMMERCE", url: t.url, error: String(error).slice(0, 200) });
    } finally {
      clearTimeout(timer);
      // An automatically found page that no longer passes is dropped and logged, never kept silently.
      if (t.auto && turnTaken && !opts.dryRun) {
        const note = await recordAutoOutcome(t.identity.id, row, now).catch((error: unknown) => (log.warn("auto row outcome failed", { stage: "COMMERCE", error: String(error).slice(0, 200) }), null));
        if (note) row.reason = `${row.reason ?? ""} [${note}]`.slice(0, 500);
      }
      if (turnTaken && !opts.dryRun) {
        // The public "buy at the maker" link hides only a page recorded gone (404, 410, DNS); a working read clears it.
        const ok = row.status === "PRICE" || row.status === "NO_PRICE";
        if (ok || row.status === "REJECTED" || row.status === "FETCH_FAILED") await recordPageOutcome(t.identity.id, t.url, ok ? null : String(row.reason ?? "").split(":")[0], now);
        await markChecked(t.identity.id, now);
      }
    }
  };

  // One request at a time per site; a few sites side by side.
  const queues = new Map<string, Target[]>();
  for (const t of list) {
    const host = new URL(t.url).hostname;
    queues.set(host, [...(queues.get(host) ?? []), t]);
  }
  const pending = [...queues.values()];
  await Promise.all(Array.from({ length: Math.min(PARALLEL_HOSTS, pending.length) }, async () => {
    for (let q = pending.shift(); q; q = pending.shift()) for (const t of q) await one(t);
  }));

  if (changes.length) await opts.publish?.(changes);
  const count = (s: CheckRow["status"]) => rows.filter((r) => r.status === s).length;
  const counts = { reviewed, targets: rows.length, mapped: rows.filter((r) => r.source === "mapped").length, linked: rows.filter((r) => r.source === "linked").length, prices: count("PRICE"), noPrice: count("NO_PRICE"), images: rows.filter((r) => r.image).length, rejected: count("REJECTED"), fetchFailed: count("FETCH_FAILED"), errors: count("ERROR"), notReached: count("NOT_REACHED") };
  const problems = rows.filter((r) => r.status !== "PRICE").slice(0, 3).map((r) => `${r.product}: ${r.reason}`);
  const diagnostic = `${opts.dryRun ? "Dry run, nothing written. " : ""}${counts.targets} of ${reviewed} reviewed products have a page (${counts.mapped} mapped, ${counts.linked} linked): ${counts.prices} price(s), ${counts.images} photo(s), ${counts.noPrice} without a price, ${counts.rejected} rejected, ${counts.fetchFailed} not fetched, ${counts.errors} error(s), ${counts.notReached} not reached.${problems.length ? ` First issues: ${problems.join(" | ")}` : ""}`.slice(0, 900);
  log.info("reviewed price check", { stage: "COMMERCE", trigger, diagnostic });
  return { status: "OK", reason: diagnostic, mode: opts.dryRun ? "DRY_RUN" : "APPLY", ...counts, results: rows.slice(0, REPORT_LIMIT) };
}
