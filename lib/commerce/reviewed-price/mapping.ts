import { commerceAudit } from "@/lib/commerce/audit";
import { REVIEWED_LINK } from "@/lib/commerce/reviewed-identity";
import { variantParam } from "@/lib/commerce/shopify";
import { normalizeDestinationUrl, onDomain } from "@/lib/commerce/urls";
import { db } from "@/lib/db";
import { officialImageUrl } from "@/lib/images/deal-image";
import { OFFICIAL_REGIONAL_DOMAINS, onOfficialImageDomain, ownerImageAllowed } from "@/lib/images/remote-patterns";
import { brandKey, registrableDomain } from "@/lib/products/page-extract";
import { audit, type AuditContext } from "@/lib/security/audit";
import { dropAutoRow, listAutoRows } from "./auto-rows";
import { reviewedPriceBrands } from "./brands";
import { looksLikeGraphic } from "./names";

/**
 * Admin-confirmed "reviewed product → official product page (and variant)" mappings, one
 * AutomationSetting row per product (no schema change). Database only: nothing is fetched here.
 */

const PREFIX = "reviewed-price-url:";
export const MAPPING_PREFIX = PREFIX;
/** Marks a CommerceProduct whose identity was decided by the reviewed-price check on a confirmed URL. */
export const CONFIRMED_REASON = "admin-confirmed URL (reviewed-price-check)";
const MAX_IMPORT_ROWS = 500;
const TRACKING = /^(utm_.*|gclid|gclsrc|fbclid|msclkid|yclid|dclid|gbraid|wbraid|srsltid|igshid|mkt_tok|_ga|_gl|_hsenc|_hsmi|mc_.*|ref|ref_.*|tag|cid|cmp|cmpid|aff|aff_.*|affid|affiliate.*|irclickid|irgwc|clickid|source|campaign|ito|cjevent|sscid|ranmid|raneaid|ransiteid)$/i;

/**
 * What an admin confirmed about one page besides its address. `ownerPhoto`: the owner checked the
 * photo by hand on a maker page that refuses automated reads (HTTP 403); always photo-only (./check.ts). `officialImage`: a hand-checked official image for a row whose page cannot
 * satisfy the product-page identity checks (software, a catalogue photo); no page is read, photo only.
 */
export type MappingExtra = { photoOnly?: boolean; image?: string | null; ownerPhoto?: boolean; pageName?: string | null; officialImage?: boolean };
/**
 * Modes an earlier release saved ("From" and subscription starting prices, since removed). A stored
 * mapping carrying one is photo-only: its page never states the reviewed unit's own price.
 */
const RETIRED_MODES: readonly unknown[] = ["from", "subscription"];
/**
 * The Owner list mode "page-name=<the page's product name>": an owner-confirmed other name of exactly
 * this product on its maker's page (./judge.ts). A normal price check otherwise.
 */
export const PAGE_NAME_MODE = "page-name=";
const MAX_PAGE_NAME = 200;
/** The Owner list mode that sets `ownerPhoto`. */
export const OWNER_PHOTO_MODE = "owner-confirmed-photo";
/** The Owner list mode that sets `officialImage`. */
export const OFFICIAL_IMAGE_MODE = "official-image";
const makerOf = (officialDomain: string) => registrableDomain(officialDomain.toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, ""));
/** The domains a row's page may be on: the brand's own, and for an official-image row its listed regional ones. */
export const pageDomains = (officialDomain: string, officialImage?: boolean) => [officialDomain, ...(officialImage ? (OFFICIAL_REGIONAL_DOMAINS[makerOf(officialDomain)] ?? []) : [])];
/** The hand-checked image of an official-image row, if the rule allows it for one of the brand's domains. */
export const officialModeImage = (image: string | null | undefined, officialDomain: string): image is string => Boolean(image) && /^https:\/\//i.test(image!) && ownerImageAllowed(image!, makerOf(officialDomain));
export type Mapping = MappingExtra & { productEntityId: string; url: string; variant: string | null; addedBy: string; addedAt: string };
export type PlannedBrand = { name: string; officialDomain: string };

export async function listMappings(): Promise<Mapping[]> {
  const rows = await db.automationSetting.findMany({ where: { key: { startsWith: PREFIX } }, orderBy: { key: "asc" } });
  return rows.flatMap((r) => {
    try {
      const v = JSON.parse(r.value) as Partial<Mapping> & { mode?: unknown };
      if (typeof v.url !== "string") return [];
      const retired = RETIRED_MODES.includes(v.mode);
      return [{ productEntityId: r.key.slice(PREFIX.length), url: v.url, variant: typeof v.variant === "string" && v.variant ? v.variant : null, photoOnly: v.photoOnly === true || retired, image: typeof v.image === "string" && v.image ? v.image : null, ownerPhoto: v.ownerPhoto === true, pageName: !retired && typeof v.pageName === "string" && v.pageName ? v.pageName : null, officialImage: v.officialImage === true, addedBy: v.addedBy ?? r.updatedBy ?? "", addedAt: v.addedAt ?? r.updatedAt.toISOString() }];
    } catch {
      return [];
    }
  });
}

export type UrlCheck = { ok: true; url: string; variant: string | null } | { ok: false; error: string };

/** https, on one of the brand's official domains, a product page, no tracking parameters. */
export function checkOfficialUrl(raw: string, variant: string | null, officialDomains: string[], opts: { /** A software maker's home page is its product page (official-image rows). */ allowHome?: boolean } = {}): UrlCheck {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return { ok: false, error: "not a valid URL" };
  }
  if (u.protocol !== "https:") return { ok: false, error: "the URL must use https" };
  if (u.username || u.password || u.port) return { ok: false, error: "the URL must not carry credentials or a port" };
  if (u.hash) return { ok: false, error: "remove the #fragment from the URL" };
  const tracked = [...u.searchParams.keys()].filter((k) => TRACKING.test(k));
  if (tracked.length) return { ok: false, error: `remove tracking parameters: ${tracked.join(", ")}` };
  if (!officialDomains.some((d) => onDomain(u.toString(), d))) return { ok: false, error: `not on the brand's official domain (${officialDomains.join(", ")})` };
  if (u.pathname === "/" && !opts.allowHome) return { ok: false, error: "use the product's own page, not the home page" };
  const v = variant?.trim().slice(0, 120) || null;
  // A numeric Shopify variant id belongs in the URL, so the offer link opens that variant.
  if (v && /^\d{6,}$/.test(v)) {
    const inUrl = variantParam(u.toString());
    if (inUrl && inUrl !== v) return { ok: false, error: "the URL names a different variant than the variant field" };
    u.searchParams.set("variant", v);
  }
  const url = normalizeDestinationUrl(u.toString());
  return url ? { ok: true, url, variant: v } : { ok: false, error: "not a usable URL" };
}

/** A confirmed photo: https, on the maker's own domain or a listed product CDN, and not a logo, badge or bundle graphic. */
export function checkOfficialImage(raw: string, officialDomains: string[]): { ok: true; image: string } | { ok: false; error: string } {
  const image = officialDomains
    .map((d) => registrableDomain(d.toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "")))
    .map((d) => officialImageUrl(raw.trim(), `https://${d}/`, d))
    .find(Boolean);
  if (!image || !/^https:\/\//i.test(raw.trim())) return { ok: false, error: "the photo must be an https image on the maker's own domain or a listed product image host" };
  if (looksLikeGraphic(image)) return { ok: false, error: "the photo address names a logo, badge or bundle graphic" };
  return { ok: true, image };
}

/**
 * A photo the owner may vouch for without the page being read: on the maker's own domain (never a
 * shared CDN, where only the page could prove whose photo it is) and on the reviewed domain list.
 */
export function ownerPhotoAllowed(image: string | null | undefined, officialDomain: string): image is string {
  return Boolean(image) && /^https:\/\//i.test(image!) && onDomain(image!, officialDomain) && onOfficialImageDomain(image!) && checkOfficialImage(image!, [officialDomain]).ok;
}

/** Two products may share one page only when both confirm a variant and the two differ. */
const distinctVariants = (a: string | null, b: string | null) => Boolean(a && b) && a!.trim().toLowerCase() !== b!.trim().toLowerCase();

/** Whether `productEntityId` and `otherId` are both confirmed on `url` with distinct variants. */
export async function sharesPage(productEntityId: string, url: string, otherId: string): Promise<boolean> {
  const on = (await listMappings()).filter((m) => normalizeDestinationUrl(m.url) === url);
  const a = on.find((m) => m.productEntityId === productEntityId);
  const b = on.find((m) => m.productEntityId === otherId);
  return Boolean(a && b && distinctVariants(a.variant, b.variant));
}

/** The reviewed product a reference names: a review slug, a product slug or a product id. */
export async function reviewedEntity(ref: string) {
  const select = { id: true, name: true, brand: true } as const;
  const direct = await db.productEntity.findFirst({ where: { OR: [{ id: ref }, { slug: ref }], content: { some: REVIEWED_LINK } }, select });
  if (direct) return direct;
  const link = await db.contentEntity.findFirst({ where: { role: "PRIMARY", review: { slug: ref, status: "PUBLISHED", kind: "REVIEW" } }, select: { entity: { select } } });
  return link?.entity ?? null;
}

export type AddResult = (MappingExtra & { ok: true; productEntityId: string; product: string; url: string; variant: string | null; change: "ADD" | "REPLACE" | "UNCHANGED" }) | { ok: false; error: string };

async function validateAdd(ref: string, rawUrl: string, variant: string | null, mappings: Mapping[], extra: MappingExtra = {}, planned: PlannedBrand[] = [], productBrands?: ReadonlyMap<string, string>): Promise<AddResult> {
  const entity = await reviewedEntity(ref.trim());
  if (!entity) return { ok: false, error: `no published review matches "${ref.trim()}"` };
  const brand = entity.brand?.trim() || productBrands?.get(entity.id) || null;
  const key = brandKey(brand);
  if (!key) return { ok: false, error: `"${entity.name}" has no brand: set it first` };
  const domains = [...(await reviewedPriceBrands()), ...planned].filter((b) => brandKey(b.name) === key).map((b) => b.officialDomain);
  if (!domains.length) return { ok: false, error: `brand "${brand}" is not in the brand registry (or is disabled): add it in Admin → Commerce sources` };
  const officialImage = Boolean(extra.officialImage);
  const c = checkOfficialUrl(rawUrl, variant, domains.flatMap((d) => pageDomains(d, officialImage)), { allowHome: officialImage });
  if (!c.ok) return c;
  const raw = extra.image?.trim() || null;
  if (officialImage && !domains.some((d) => officialModeImage(raw, d))) return { ok: false, error: `${OFFICIAL_IMAGE_MODE} needs an https image on the maker's own listed domain, a host listed for that maker, or Icecat without a query` };
  // An official-image row is checked by the rule above (a share banner is allowed there).
  const photo = officialImage ? { ok: true as const, image: new URL(raw!).toString() } : raw ? checkOfficialImage(raw, domains) : null;
  if (photo && !photo.ok) return photo;
  if (extra.ownerPhoto && !domains.some((d) => ownerPhotoAllowed(photo?.image, d))) return { ok: false, error: `${OWNER_PHOTO_MODE} needs a photo on the maker's own listed domain (not a shared image host)` };
  const pageName = extra.pageName?.trim() || null;
  if (pageName && (pageName.length > MAX_PAGE_NAME || extra.photoOnly || extra.ownerPhoto || extra.officialImage)) return { ok: false, error: `a page name is at most ${MAX_PAGE_NAME} characters and goes with a normal price check only` };
  const sharing = mappings.filter((m) => m.url === c.url && m.productEntityId !== entity.id);
  if (sharing.some((m) => !distinctVariants(m.variant, c.variant))) return { ok: false, error: "this URL is already mapped to another product (one page serves two products only with a different confirmed variant for each)" };
  const owner = await db.commerceProduct.findUnique({ where: { canonicalUrl: c.url }, select: { productEntityId: true } });
  if (owner?.productEntityId && owner.productEntityId !== entity.id && !sharing.some((m) => m.productEntityId === owner.productEntityId)) return { ok: false, error: "this URL's stored product already belongs to another reviewed product" };
  const old = mappings.find((m) => m.productEntityId === entity.id);
  const next = { url: c.url, variant: c.variant, photoOnly: Boolean(extra.photoOnly || extra.ownerPhoto || officialImage), image: photo?.image ?? null, ownerPhoto: Boolean(extra.ownerPhoto), pageName, officialImage };
  const unchanged = old && old.url === next.url && old.variant === next.variant && Boolean(old.photoOnly) === next.photoOnly && (old.image ?? null) === next.image && Boolean(old.ownerPhoto) === next.ownerPhoto && (old.pageName ?? null) === pageName && Boolean(old.officialImage) === officialImage;
  return { ok: true, productEntityId: entity.id, product: entity.name, ...next, change: !old ? "ADD" : unchanged ? "UNCHANGED" : "REPLACE" };
}

/** Prices observed through a withdrawn URL stop being shown; offers and images are kept, never deleted. */
async function unlink(productEntityId: string, url: string): Promise<void> {
  // The page itself, or this product's own row on a page it shares ("url#variant=…").
  const p = await db.commerceProduct.findFirst({ where: { productEntityId, OR: [{ canonicalUrl: url }, { canonicalUrl: { startsWith: `${url}#` } }] }, select: { id: true, identityReason: true } });
  if (!p || !p.identityReason?.startsWith(CONFIRMED_REASON)) return;
  await db.commerceProduct.update({ where: { id: p.id }, data: { productEntityId: null, identityStatus: "UNMATCHED", identityReason: "the confirmed URL was removed by an admin" } });
  await commerceAudit("PRODUCT_UPDATED", "commerce_product", p.id, { before: { productEntityId }, after: { productEntityId: null }, metadata: { url, reason: "confirmed URL removed" } });
}

async function save(r: Extract<AddResult, { ok: true }>, ctx: AuditContext): Promise<void> {
  if (r.change === "UNCHANGED") return;
  const key = PREFIX + r.productEntityId;
  const old = (await listMappings()).find((m) => m.productEntityId === r.productEntityId);
  const value = JSON.stringify({ url: r.url, variant: r.variant, photoOnly: r.photoOnly || undefined, image: r.image || undefined, ownerPhoto: r.ownerPhoto || undefined, pageName: r.pageName || undefined, officialImage: r.officialImage || undefined, addedBy: ctx.actor, addedAt: new Date().toISOString() });
  await db.automationSetting.upsert({ where: { key }, create: { key, value, updatedBy: ctx.actor }, update: { value, updatedBy: ctx.actor } });
  if (old && old.url !== r.url) await unlink(r.productEntityId, old.url);
  await audit(ctx, { action: "reviewed_price.url_set", entityType: "product_entity", entityId: r.productEntityId, before: old ? { url: old.url, variant: old.variant } : undefined, after: { url: r.url, variant: r.variant, photoOnly: r.photoOnly, image: r.image, ownerPhoto: r.ownerPhoto, pageName: r.pageName ?? null, officialImage: r.officialImage } });
}

export async function addMapping(ref: string, url: string, variant: string | null, ctx: AuditContext, extra: MappingExtra = {}): Promise<AddResult> {
  const r = await validateAdd(ref, url, variant, await listMappings(), extra);
  if (r.ok) await save(r, ctx);
  return r;
}

export async function removeMapping(productEntityId: string, ctx: AuditContext): Promise<boolean> {
  const old = (await listMappings()).find((m) => m.productEntityId === productEntityId);
  if (!old) {
    // An automatically found page: the admin's removal is final (discovery leaves a removed URL alone).
    const auto = (await listAutoRows()).find((r) => r.productEntityId === productEntityId);
    if (!auto) return false;
    await dropAutoRow(productEntityId, auto.url);
    await audit(ctx, { action: "reviewed_price.url_removed", entityType: "product_entity", entityId: productEntityId, before: { url: auto.url, variant: null }, metadata: { auto: true } });
    return true;
  }
  await db.automationSetting.delete({ where: { key: PREFIX + productEntityId } });
  await unlink(productEntityId, old.url);
  await audit(ctx, { action: "reviewed_price.url_removed", entityType: "product_entity", entityId: productEntityId, before: { url: old.url, variant: old.variant } });
  return true;
}

export type SeedRow = { line: number; ref: string; url: string; variant: string | null; brand: string | null; domain: string | null; photoOnly: boolean; ownerPhoto: boolean; pageName: string | null; officialImage: boolean; image: string | null; error?: string };

/**
 * Seed list, one mapping per line (comma or tab separated):
 * `review-slug,https://brand.example/product[,variant[,brand,domain[,photo-only[,https://photo]]]]`.
 * Blank lines, `#` comments and a `product,url,…` header are ignored. Brand and domain are used by the
 * Admin "Owner list" to create a missing registry brand. Mode `owner-confirmed-photo` is photo-only
 * and also vouches for the photo when the maker's page refuses to be read. Mode `page-name=<name>`
 * (no comma or tab in the name) is the owner-confirmed other name the page gives exactly this product.
 * Mode `official-image` attaches the row's hand-checked official image without reading the page.
 */
export function parseSeedList(text: string): SeedRow[] {
  return text.split(/\r?\n/).flatMap((raw, i) => {
    const l = raw.trim();
    if (!l || l.startsWith("#")) return [];
    const sep = l.includes("\t") ? "\t" : ",";
    const [ref = "", url = "", variant = "", brand = "", domain = "", mode = "", ...image] = l.split(sep).map((x) => x.trim().replace(/^"(.*)"$/, "$1"));
    if (ref.toLowerCase() === "product" && url.toLowerCase() === "url") return [];
    const ownerPhoto = mode.toLowerCase() === OWNER_PHOTO_MODE;
    const pageName = mode.toLowerCase().startsWith(PAGE_NAME_MODE) ? mode.slice(PAGE_NAME_MODE.length).trim() || null : null;
    const officialImage = mode.toLowerCase() === OFFICIAL_IMAGE_MODE;
    const error = mode && mode.toLowerCase() !== "photo-only" && !ownerPhoto && !pageName && !officialImage ? `unknown mode "${mode}" (leave empty or use photo-only, ${OWNER_PHOTO_MODE}, ${OFFICIAL_IMAGE_MODE} or ${PAGE_NAME_MODE}<name>)` : undefined;
    return [{ line: i + 1, ref, url, variant: variant || null, brand: brand || null, domain: domain || null, photoOnly: mode.toLowerCase() === "photo-only" || ownerPhoto || officialImage, ownerPhoto, pageName, officialImage, image: image.join(sep).trim() || null, ...(error ? { error } : {}) }];
  });
}

export type ImportRow = { line: number; ref: string } & AddResult;

/** Dry run unless `apply`; valid rows are saved, rejected rows are reported with the reason. */
export async function importMappings(text: string, ctx: AuditContext, opts: { apply?: boolean; plannedBrands?: PlannedBrand[]; /** Dry run only: brands the Owner list would set on products that have none (by product id). */ productBrands?: ReadonlyMap<string, string> } = {}) {
  const parsed = parseSeedList(text);
  const mappings = await listMappings();
  const seen = new Set<string>();
  const rows: ImportRow[] = [];
  for (const p of parsed.slice(0, MAX_IMPORT_ROWS)) {
    let r: AddResult = p.error ? { ok: false, error: p.error } : await validateAdd(p.ref, p.url, p.variant, mappings, p, opts.plannedBrands, opts.apply ? undefined : opts.productBrands);
    if (r.ok && seen.has(r.productEntityId)) r = { ok: false, error: "this product appears twice in the list" };
    if (r.ok) {
      seen.add(r.productEntityId);
      if (opts.apply) await save(r, ctx);
      const next: Mapping = { productEntityId: r.productEntityId, url: r.url, variant: r.variant, photoOnly: r.photoOnly, image: r.image, ownerPhoto: r.ownerPhoto, pageName: r.pageName, officialImage: r.officialImage, addedBy: ctx.actor, addedAt: "" };
      const at = mappings.findIndex((m) => m.productEntityId === next.productEntityId);
      if (at >= 0) mappings[at] = next;
      else mappings.push(next);
    }
    rows.push({ line: p.line, ref: p.ref, ...r });
  }
  const valid = rows.filter((r) => r.ok).length;
  return { applied: Boolean(opts.apply), total: parsed.length, valid, rejected: rows.length - valid, skipped: Math.max(0, parsed.length - MAX_IMPORT_ROWS), rows };
}
