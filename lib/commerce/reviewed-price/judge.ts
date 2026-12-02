import { jsonLdVariantOffer, normalizeCommerceRecord, SHOPIFY_METHOD, type NormalizedCommerceRecord } from "@/lib/commerce/normalize";
import { codeKey, gtinKey, variantTokens, type ReviewedCandidate } from "@/lib/commerce/reviewed-identity";
import { variantParam } from "@/lib/commerce/shopify";
import { onDomain } from "@/lib/commerce/urls";
import { brandKey, extractOffersFromJsonLd, extractProductFromJsonLd, registrableDomain } from "@/lib/products/page-extract";
import type { EmbeddedVariant } from "./embedded";
import { exactNameKey, isEditionWord, joinTokens, nameTokens, onlyCategoryWordsAdded, otherCapacity, sizeConflict, sizesIn, statesSizes } from "./names";

/**
 * Pure decision on one fetched official page: is it exactly the reviewed product (and variant), and
 * what single price does it state? Anything unclear is a rejection or "no price", never a guess.
 */

export type JudgeTarget = {
  identity: ReviewedCandidate;
  /** The URL that was requested. */
  url: string;
  variant: string | null;
  /** An admin confirmed this URL for this product: only then may an exact brand + name count. */
  confirmed: boolean;
  /**
   * An automatically discovered page (./auto-discovery.ts): judged like a normal unconfirmed page (an
   * identifier match is enough), or on the exact brand + exact name, never by any owner-only relaxation;
   * the page must state the brand itself.
   */
  auto?: boolean;
  /** The admin wants the maker's photo only: no price is ever taken from this page. */
  photoOnly?: boolean;
  /**
   * Owner-confirmed name of a maker page that calls the product something else: the page must then
   * state exactly this name, and the reviewed brand. Only on an admin-confirmed URL; never inferred.
   */
  pageName?: string | null;
  /** The exact photo the admin confirmed; used only when the page itself names it. */
  image?: string | null;
  brand: { name: string; officialDomain: string; currency: string; market: string };
};

export type JudgedPrice = { price: number; listPrice: number | null; currency: string; availability: string | null };
export type Judgement =
  | { ok: false; code: string; reason: string }
  | { ok: true; basis: "gtin" | "mpn" | "model" | "brand+name"; record: NormalizedCommerceRecord & { ok: true }; price: JudgedPrice | null; priceReason: string | null };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown) => (typeof v === "string" ? v.trim().toLowerCase() : typeof v === "number" ? String(v) : "");
const reject = (code: string, reason: string): Judgement => ({ ok: false, code, reason });

/** True when the JSON-LD describes a product group with several variants. */
function severalVariantsStated(v: unknown, depth = 0): boolean {
  if (depth > 10 || !v || typeof v !== "object") return false;
  if (Array.isArray(v)) return v.some((x) => severalVariantsStated(x, depth + 1));
  const o = v as Record<string, unknown>;
  if (Array.isArray(o.hasVariant) && o.hasVariant.length > 1) return true;
  return Object.values(o).some((x) => severalVariantsStated(x, depth + 1));
}

const pagePath = (url: string) => new URL(url).pathname.replace(/\/+$/, "").toLowerCase();

/** The page's brand: the reviewed one, or (confirmed URL) that brand followed by words of the reviewed name ("Motorola Edge"). */
function sameBrand(stated: string, t: JudgeTarget): boolean {
  const key = brandKey(t.identity.brand);
  if (brandKey(stated) === key) return true;
  // The maker's own domain name as its brand ("Away Travel" on awaytravel.com), on a confirmed URL.
  if (t.confirmed && brandKey(stated) === registrableDomain(t.brand.officialDomain.toLowerCase()).split(".")[0]) return true;
  const words = nameTokens(stated, "");
  const name = nameTokens(t.identity.name, "");
  return t.confirmed && words.length > 1 && brandKey(words[0]) === key && words.every((w, i) => name[i] === w);
}

/**
 * Photo-only fallback for an admin-confirmed exact model page whose structured data cannot name the
 * product by itself: the page's own title or heading must be exactly the reviewed product, and the
 * photo is the confirmed one (else the page's og:image). On a page naming several capacities, the
 * confirmed variant code must be part of the photo's address. Never a price.
 */
function judgePhotoPage(page: Record<string, unknown>, t: JudgeTarget): Judgement | null {
  const meta = isObj(page.meta) ? page.meta : {};
  const reviewSizes = sizesIn(t.identity.name);
  const key = (x: string) => joinTokens(nameTokens(x, t.brand.name, { dropSizes: reviewSizes.length > 0 }));
  const want = key(t.identity.name);
  const ldName = extractProductFromJsonLd(Array.isArray(page.jsonLd) ? page.jsonLd : [], String(page.url), meta as Record<string, string>)?.name;
  const names = [ldName, page.h1, meta["og:title"], page.title].filter((x): x is string => typeof x === "string").map((x) => x.split("|")[0].replace(/^\s*buy\s+(the\s+)?/i, "").trim());
  if (!want || !names.some((x) => key(x) === want)) return null;
  // The structured name may add words, never another edition ("… Ultra").
  const tokens = ldName ? nameTokens(ldName, t.brand.name, { dropSizes: reviewSizes.length > 0 }) : [];
  for (let i = 1; i < tokens.length; i++) if (joinTokens(tokens.slice(0, i)) === want && isEditionWord(tokens[i])) return null;
  const sizes = sizesIn(names.join(" / "));
  if (reviewSizes.length && !statesSizes(reviewSizes, sizes)) return null;
  const og = meta["og:image:secure_url"] ?? meta["og:image"];
  let src = t.image ?? null;
  if (!src && typeof og === "string") {
    try {
      src = new URL(og.replace(/^http:/, "https:"), String(page.url)).toString();
    } catch {
      src = null;
    }
  }
  if (!src) return null;
  if (reviewSizes.length && otherCapacity(reviewSizes, sizes) && !(t.image && t.variant && t.image.toLowerCase().includes(t.variant.toLowerCase()))) return reject("SIZE_UNPROVEN", "the page names several sizes: confirm the photo whose address carries the variant code of this size");
  const url = String(page.url);
  const record = { ok: true as const, pageUrl: url, requestUrl: t.url, canonicalUrl: t.url, notes: [], product: { name: names.find((x) => key(x) === want)!, url: t.url, extractedFrom: ["meta" as const] }, specs: [], images: [], productImages: [{ src, alt: null, source: t.image ? ("admin-confirmed" as const) : ("og:image" as const) }], offers: [], breadcrumbs: [], extractionMethod: "admin-confirmed-page", crawlLabel: "PRODUCT" as const };
  return { ok: true, basis: "brand+name", record, price: null, priceReason: PHOTO_ONLY };
}

const PHOTO_ONLY = "photo-only mapping: no price is taken";

const stated = (x: string) => x.replace(/\s+/g, " ").trim().toLowerCase();

export function judgePage(page: Record<string, unknown>, t: JudgeTarget, now = new Date()): Judgement {
  const j = judgeProduct(page, t, now);
  if (!t.photoOnly || !t.confirmed) return j;
  if (!j.ok) return ["NO_PRODUCT", "WRONG_PRODUCT", "SIZE_UNPROVEN"].includes(j.code) ? (judgePhotoPage(page, t) ?? j) : j;
  delete j.record.product.price;
  delete j.record.product.listPrice;
  j.record.offers = [];
  return { ...j, price: null, priceReason: PHOTO_ONLY };
}

function judgeProduct(page: Record<string, unknown>, t: JudgeTarget, now: Date): Judgement {
  const finalUrl = String(page.url ?? "");
  if (!finalUrl.startsWith("https://") || !onDomain(finalUrl, t.brand.officialDomain)) return reject("OFF_DOMAIN", `the page ended at ${finalUrl}, not an https page on ${t.brand.officialDomain}`);
  if (pagePath(finalUrl) !== pagePath(t.url)) return reject("REDIRECTED", `the URL redirects to another page (${finalUrl}); confirm that address if it is the product`);

  // The variant: which one, and is it certain?
  const sp = isObj(page.shopifyProduct) ? page.shopifyProduct : null;
  const variants = sp && Array.isArray(sp.variants) ? sp.variants.filter(isObj) : [];
  // Variant data embedded in the page, used only when there is no Shopify product JSON.
  const embedded = !variants.length && Array.isArray(page.embeddedVariants) ? (page.embeddedVariants as EmbeddedVariant[]) : [];
  const inUrl = variantParam(t.url);
  const wanted = text(t.variant);
  let requestUrl = t.url;
  let chosen: Record<string, unknown> | null = null;
  let record: EmbeddedVariant | null = null;
  if (variants.length) {
    const named = wanted ? variants.filter((v) => [v.id, v.title, v.sku].some((x) => text(x) === wanted)) : [];
    const byUrl = inUrl ? variants.find((v) => String(v.id) === inUrl) : undefined;
    if (inUrl && !byUrl) return reject("VARIANT_MISSING", `variant ${inUrl} is not a variant of this product`);
    if (wanted && named.length !== 1) return reject("VARIANT_AMBIGUOUS", `variant "${t.variant}" matches ${named.length} of the page's variants`);
    if (byUrl && named[0] && byUrl !== named[0]) return reject("VARIANT_AMBIGUOUS", "the URL and the variant field name different variants");
    chosen = byUrl ?? named[0] ?? (variants.length === 1 ? variants[0] : null);
    if (!chosen) return reject("VARIANT_AMBIGUOUS", `the product has ${variants.length} variants and none is confirmed`);
    if (variants.length > 1) {
      const u = new URL(t.url);
      u.searchParams.set("variant", String(chosen.id));
      requestUrl = u.toString();
    }
  } else if (embedded.length) {
    if (!wanted && !inUrl) return reject("VARIANT_AMBIGUOUS", `the page lists ${embedded.length} variant(s) and none is confirmed: add the SKU`);
    const named = embedded.filter((v) => (!wanted || [v.sku, v.title, v.id].some((x) => text(x) === wanted)) && (!inUrl || v.id === inUrl || Boolean(v.id?.endsWith(`/${inUrl}`))));
    if (named.length !== 1) return reject(named.length ? "VARIANT_AMBIGUOUS" : "VARIANT_MISSING", `variant "${t.variant ?? inUrl}" matches ${named.length} of the page's variants`);
    record = named[0];
    const params = [...new URL(t.url).searchParams];
    const clash = record.options.find((o) => params.some(([k, v]) => k.toLowerCase() === o.name.toLowerCase() && text(v) !== text(o.value)));
    if (clash) return reject("VARIANT_AMBIGUOUS", `the URL asks for another ${clash.name} than variant ${record.sku}`);
  } else {
    if (inUrl) return reject("VARIANT_UNVERIFIED", "the URL names a variant, but the page's variant data could not be read");
    if (severalVariantsStated(page.jsonLd)) return reject("VARIANT_AMBIGUOUS", "the page describes several variants; use the page of the exact variant");
  }

  const n = normalizeCommerceRecord({ ...page, requestUrl }, { market: t.brand.market });
  if (!n.ok) return reject(n.code, n.reason);
  if (variants.length > 1 && n.extractionMethod !== SHOPIFY_METHOD) return reject("VARIANT_UNVERIFIED", `the chosen variant could not be read (${n.notes.join("; ") || "no variant data"})`);
  const p = n.product;
  const names = [p.name ?? ""];
  const variantTitle = chosen && text(chosen.title) !== "default title" ? String(chosen.title ?? "") : (record?.title ?? "");
  // With a confirmed variant the product's own title (without the variant suffix) also names it.
  if (chosen && sp && typeof sp.title === "string" && (inUrl || t.variant)) names.push(sp.title);
  // The admin-confirmed SKU, only when the page states it for this very product or variant.
  const skuOnPage = record?.sku ?? (chosen ? chosen.sku : p.sku);
  const sku = t.confirmed && wanted && text(skuOnPage) === wanted ? wanted : null;
  if (!variants.length && !record && wanted && !sku && !exactNameKey(p.name ?? "", t.brand.name).includes(exactNameKey(t.variant!, t.brand.name))) return reject("VARIANT_UNVERIFIED", `the page does not name the variant "${t.variant}"`);

  // Size: nothing on the page may state another one than the review's.
  const reviewSizes = sizesIn(t.identity.name);
  const optionText = (v: Record<string, unknown>) => [v.title, v.option1, v.option2, v.option3, ...(Array.isArray(v.options) ? v.options : [])].filter((x) => typeof x === "string").join(" / ");
  const recordText = (v: EmbeddedVariant) => [v.title, ...v.options.map((o) => o.value)].join(" / ");
  const variantText = chosen ? optionText(chosen) : record ? recordText(record) : "";
  const meta = isObj(page.meta) ? page.meta : {};
  const shown = [...names, page.h1, meta["og:title"], ...new URL(t.url).searchParams.values()].filter((x): x is string => typeof x === "string").join(" / ");
  // The page name may carry the chosen variant's suffix; otherwise only the chosen variant and the page's own texts count.
  const conflict = sizeConflict(reviewSizes, sizesIn(`${shown} / ${variantText}`));
  if (conflict) return reject("SIZE_CONFLICT", `the page or the confirmed variant states ${conflict.value}${conflict.unit}, the review is "${t.identity.name}"`);
  let sizeProblem: string | null = null;
  if (reviewSizes.length && !names.some((x) => statesSizes(reviewSizes, sizesIn(x))) && !statesSizes(reviewSizes, sizesIn(variantText))) {
    const everything = sizesIn([shown, ...variants.map(optionText), ...embedded.map(recordText)].join(" / "));
    const sizeOptions = [...(Array.isArray(sp?.options) ? sp.options : []), ...embedded.flatMap((v) => v.options)].filter(isObj).some((o) => /size|capacity|volume/i.test(String(o.name ?? "")));
    if (!t.variant && !inUrl) sizeProblem = "no variant or SKU is confirmed";
    else if (sizeOptions || otherCapacity(reviewSizes, everything)) sizeProblem = "the page offers sizes and the confirmed variant does not state this one";
  }

  // Identity.
  const pageName = t.confirmed && t.pageName ? stated(t.pageName) : null;
  if (pageName && !p.brand) return reject("WRONG_BRAND", "the page states no brand: an owner-confirmed page name needs the page to state both");
  if (t.auto && !p.brand) return reject("WRONG_BRAND", "the page states no brand: an automatically found page needs the page to state it");
  if (p.brand && !sameBrand(p.brand, t)) return reject("WRONG_BRAND", `the page states brand "${p.brand}", the review is "${t.identity.brand}"`);
  const fields = (["gtin", "mpn", "model"] as const).map((field) => {
    const key = field === "gtin" ? gtinKey : codeKey;
    const a = key(t.identity[field]);
    const b = key(p[field] ?? null);
    return { field, both: Boolean(a && b), equal: Boolean(a) && a === b };
  });
  const conflicts = fields.filter((f) => f.both && !f.equal).map((f) => f.field.toUpperCase());
  if (conflicts.length) return reject("IDENTIFIER_CONFLICT", `${conflicts.join(" and ")} on the page differs from the reviewed product`);
  let basis: "gtin" | "mpn" | "model" | "brand+name" | undefined = fields.find((f) => f.equal)?.field;
  if (basis && basis !== "gtin") {
    // An MPN or model number can be shared by several variants (a confirmed one aside).
    const codes = [codeKey(p.mpn ?? null), codeKey(p.model ?? null)].filter(Boolean);
    const confirmedVariant = t.confirmed && Boolean(variantTitle);
    if (!confirmedVariant && variantTokens(t.identity.name, codes) !== variantTokens(p.name ?? "", codes)) return reject("WRONG_VARIANT", `${basis.toUpperCase()} matches but the names state different variants ("${p.name}" / "${t.identity.name}")`);
  }
  if (pageName) {
    if (!names.some((x) => stated(x) === pageName)) return reject("WRONG_PRODUCT", `the page names "${p.name}", not exactly the owner-confirmed page name "${t.pageName}"`);
    if (!basis && sizeProblem) return reject("SIZE_UNPROVEN", `the page name lacks the size and ${sizeProblem}`);
    basis ??= "brand+name";
  }
  if (!basis) {
    if (!t.confirmed && !t.auto) return reject("NOT_CONFIRMED", "no shared identifier: an admin must confirm this URL for the product");
    if (sizeProblem) return reject("SIZE_UNPROVEN", `the page name lacks the size and ${sizeProblem}`);
    // A code in brackets in the review's name is proven by the confirmed SKU being exactly that code.
    const reviewName = sku ? t.identity.name.replace(/\(([^)]*)\)/g, (all, inner) => (text(inner) === sku ? " " : all)) : t.identity.name;
    const key = (x: string) => joinTokens(nameTokens(x, t.brand.name, { dropSizes: reviewSizes.length > 0 }));
    const want = key(reviewName);
    const bare = reviewName.replace(/\s+/g, " ");
    const exact = Boolean(want) && names.some((x) => key(x) === want);
    // A single-variant page named exactly the reviewed name followed by exactly the confirmed variant
    // words ("Galaxy Watch9, 44mm, Bluetooth, Silver"): never an edition word or a bare number.
    const words = !variants.length && !record && t.variant ? nameTokens(t.variant, "") : [];
    const plusVariant = words.length > 0 && !words.some((w) => isEditionWord(w) || /^\d+$/.test(w)) && names.some((x) => exactNameKey(x, t.brand.name) === exactNameKey(`${reviewName} ${t.variant}`, t.brand.name));
    if (!exact && !plusVariant && !(sku && names.some((x) => onlyCategoryWordsAdded(bare, x, t.brand.name)))) return reject("WRONG_PRODUCT", `the page names "${p.name}", not exactly "${t.identity.name}"`);
    basis = "brand+name";
  }

  // One price, in the storefront currency, or none.
  const blocks = Array.isArray(page.jsonLd) ? page.jsonLd : [];
  const ld = () => extractOffersFromJsonLd(blocks, String(page.url), meta as Record<string, string>).filter((o) => typeof o.price === "number" && o.price > 0);
  const differs = (a: number, b: number) => Math.abs(a - b) >= 0.005;
  const none = (priceReason: string): Judgement => {
    delete p.price;
    delete p.listPrice;
    n.offers = [];
    return { ok: true, basis: basis!, record: n, price: null, priceReason };
  };
  if (record) {
    // Variant data decides; the page's JSON-LD price is never used. A disagreement means no price,
    // unless the admin-confirmed variant itself states the reviewed size: a store's one JSON-LD
    // block may carry another size's price (owner approved, e.g. Peak Design).
    n.productImages = record.image ? [{ src: record.image, alt: null, source: "json-ld" }] : [];
    p.sku = record.sku;
    if (record.price == null) return none("the confirmed variant states no single price");
    const sizeConfirmed = t.confirmed && Boolean(wanted || inUrl) && reviewSizes.length > 0 && statesSizes(reviewSizes, sizesIn(variantText));
    const other = sizeConfirmed ? undefined : ld().find((o) => differs(o.price!, record.price!));
    if (other) return none(`the page's JSON-LD price (${other.price}) disagrees with the confirmed variant (${record.price})`);
    const availability = record.available == null ? (p.availability ?? undefined) : record.available ? "InStock" : "OutOfStock";
    n.offers = [{ type: "Offer", source: "json-ld", price: record.price, currency: record.currency ?? undefined, availability, ...(record.listPrice ? { listPrice: record.listPrice } : {}) }];
    p.price = record.price;
  } else if (chosen) {
    const price = typeof n.offers[0]?.price === "number" ? n.offers[0].price : null;
    const own = jsonLdVariantOffer(blocks, String(page.url), String(chosen.id), typeof chosen.sku === "string" ? chosen.sku : null);
    const all = new Set(ld().map((o) => o.price!));
    const stated = own.offer?.price ?? (variants.length === 1 || all.size === 1 ? [...all].find((x) => price != null && differs(x, price)) : undefined);
    if (n.extractionMethod === SHOPIFY_METHOD && (own.conflict || n.offers[0]?.source !== "shopify" || (price != null && stated != null && differs(stated, price)))) return none("the page's JSON-LD price disagrees with the confirmed variant");
  }
  if (sizeProblem) return none(`size unproven: ${sizeProblem}`);
  const priced = n.offers.filter((o) => typeof o.price === "number" && Number.isFinite(o.price) && o.price > 0);
  if (!priced.length) return none("the page states no price in its structured data");
  if (new Set(priced.map((o) => `${o.price}|${o.currency ?? ""}`)).size > 1 || priced.some((o) => o.highPrice != null && o.highPrice - o.price! > 0.005)) return none("variant ambiguity: the page states several prices");
  const o = priced[0];
  const currency = (o.currency ?? "").trim().toUpperCase();
  const expected = (t.brand.currency || "USD").toUpperCase();
  if (currency !== expected) return none(`price currency "${currency || "not stated"}" is not ${expected}`);
  if (o.priceValidUntil && Date.parse(o.priceValidUntil) + (o.priceValidUntil.length === 10 ? 86_400_000 : 0) < now.getTime()) return none("the page's price has passed its stated end date");
  return { ok: true, basis, record: n, price: { price: o.price!, listPrice: o.listPrice != null && o.listPrice > o.price! ? o.listPrice : null, currency, availability: o.availability ?? null }, priceReason: null };
}
