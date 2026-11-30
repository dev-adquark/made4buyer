import { isTechCategory } from "@/lib/content/calendar";
import { classify } from "@/lib/taxonomy/classify";
import { CATEGORIES, CATEGORY_BY_SLUG, COMPUTER_CATEGORIES, INTENTS, PLATFORMS, USAGE_INTENTS, USE_CASE_MIN_STRENGTH, affirmedUse, carriedByText, notAComputer, platformText, stripPlatformNoise, usageAllowed, wrongSystem, type CategoryDef } from "@/lib/taxonomy/definitions";
import { canonicalBrand, familyBrand, findBrand } from "./brands";
import { parsePrice, type ValidatedContent } from "./validate";
import type { NormalizedCandidate } from "./normalize";

/**
 * Stage ENTITY_EXTRACTION. Deterministic rules over Content API fields first, then text.
 * Each entity carries its own confidence so QA can see exactly what is uncertain.
 */

export type EntityField = "productName" | "brand" | "deviceType" | "useCase" | "platform" | "price" | "modelNumber" | "source" | "publishDate";

export type ExtractedEntitySet = {
  productName: string;
  brand?: string;
  deviceType?: string;
  useCase?: string;
  platform?: string;
  price?: number;
  currency?: string;
  modelNumber?: string;
  source: string;
  publishDate?: Date;
  rating?: number;
  ratingScale?: number;
  confidences: Record<EntityField, number>;
  /** The category the headline, source fields and text point to (gates platform and device type). */
  categoryHint?: string;
  lowConfidenceFields: EntityField[];
  overallConfidence: number;
};

const CORE_WEIGHTS: Partial<Record<EntityField, number>> = { productName: 0.45, brand: 0.3, deviceType: 0.25 };

const escapeRe = (p: string) => p.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
const wordRe = (words: string[]) => new RegExp(`(?<![a-z0-9])(?:${words.map((w) => escapeRe(w.trim())).join("|")})(?![a-z0-9])`, "i");

const DEVICE_TYPES = CATEGORIES.flatMap((def) => {
  const words = def.signals.filter(([, w]) => w >= 3).map(([p]) => p);
  if (!words.length) return [];
  const alt = words.map((w) => escapeRe(w.trim())).join("|");
  // Phrases that name the device only as something the product is made for or fits.
  const compat = [
    new RegExp(`(?<![a-z0-9])(?:fits?|for|holds?|compatible with|works with)\\s+(?:(?:a|an|the|your|most|any|all|up to)\\s+)*(?:\\d+(?:\\.\\d+)?\\s*(?:-?\\s*inch(?:es)?|-?in\\b|"|″)?\\s*)?(?:${alt})(?:e?s)?(?![a-z0-9])`, "gi"),
    new RegExp(`(?<![a-z0-9])(?:${alt})s?[\\s-]+(?:sleeve|compartment|pocket|backpack|bag|case|stand|dock|mount|holder|charger|protector|tray)s?(?![a-z0-9])`, "gi"),
    ...(def.negativeSignals ?? []).map(([p]) => new RegExp(wordRe([p]).source + "|" + wordRe([`${p}s`]).source, "gi")),
  ];
  return [{ def, re: wordRe(words), compat }];
});

/** Software, tech hardware and everything else never borrow each other's device types. */
const sameClass = (a: CategoryDef, b: CategoryDef) => Boolean(a.software) === Boolean(b.software) && isTechCategory(a) === isTechCategory(b);

/** A device type is stated by the headline or the source's own category fields, never counted from body text. */
function extractDeviceType(headline: string, sourceFields: string[], hint: CategoryDef | undefined, carried: boolean): { value?: string; confidence: number } {
  const allowed = DEVICE_TYPES.filter((d) => (!hint || sameClass(d.def, hint)) && !(carried && COMPUTER_CATEGORIES.has(d.def.slug))).sort((a, b) => Number(b.def === hint) - Number(a.def === hint));
  const hit = allowed.find((d) => d.re.test(d.compat.reduce((t, re) => t.replace(re, " "), headline)));
  if (hit) return { value: hit.def.deviceType, confidence: 0.9 };
  const values = sourceFields.map((v) => v.trim().toLowerCase()).filter(Boolean);
  const source = allowed.find((d) => values.some((v) => v === d.def.slug || v === d.def.name.toLowerCase() || d.def.aliases.includes(v)));
  return source ? { value: source.def.deviceType, confidence: 0.85 } : { confidence: 0 };
}

/** True when an empty device type is expected (not a tech product), so it is not a gap to review. */
export function deviceTypeNotApplicable(deviceType: unknown, categorySlug: string | null | undefined): boolean {
  const def = categorySlug ? CATEGORY_BY_SLUG.get(categorySlug) : undefined;
  return !deviceType && Boolean(def && !isTechCategory(def));
}

const MODEL_PATTERNS = [
  /\b([A-Z]{1,4}-?\d{3,5}[A-Z0-9]{0,4}(?:-[A-Z0-9]{1,4})?)\b/, // WH-1000XM5, SM-S928, G502
  /\b(\d{2}[A-Z]{1,3}\d{3,4}[A-Z]{0,2})\b/, // 14Q8235, 32UN880
];
const MODEL_STOPWORDS = /^(USB|HDMI|DDR\d|LPDDR\d|RTX|GTX|WIFI|WI-FI|\d{4}|4K|8K|5G|4G|LTE)$/i;

function round(n: number) {
  return Math.round(n * 100) / 100;
}

function firstMatch(patterns: Array<{ slug: string; name: string; signals: Array<[string, number]> }>, text: string): { name: string; strength: number } | undefined {
  const lower = text.toLowerCase();
  let best: { name: string; strength: number } | undefined;
  for (const p of patterns) {
    let strength = 0;
    for (const [pattern, weight] of p.signals) {
      if (pattern.trim() && wordRe([pattern]).test(lower)) strength += weight;
    }
    if (strength > 0 && (!best || strength > best.strength)) best = { name: p.name, strength };
  }
  return best;
}

export function extractModelNumber(text: string): string | undefined {
  for (const re of MODEL_PATTERNS) {
    const m = text.match(re);
    if (m && !MODEL_STOPWORDS.test(m[1])) return m[1];
  }
  return undefined;
}

export function extractEntities(v: ValidatedContent, n: NormalizedCandidate): ExtractedEntitySet {
  const confidences = {} as Record<EntityField, number>;
  const headline = `${n.productIdentity} ${v.title}`;
  const text = `${v.title}\n${v.summary ?? ""}\n${v.body}`;

  // productName
  const productName = n.productIdentity;
  confidences.productName = v.productName ? 0.95 : n.productIdentityFromTitle && productName !== v.title.slice(0, 80) ? 0.7 : 0.35;

  // brand
  let brand: string | undefined;
  if (v.brand) {
    brand = canonicalBrand(v.brand) ?? v.brand;
    confidences.brand = canonicalBrand(v.brand) || headline.toLowerCase().includes(v.brand.toLowerCase()) ? 0.95 : 0.85;
  } else if ((brand = findBrand(productName))) {
    confidences.brand = 0.9;
  } else if ((brand = familyBrand(productName))) {
    confidences.brand = 0.8;
  } else if ((brand = findBrand(v.title))) {
    confidences.brand = 0.75;
  } else if ((brand = familyBrand(v.title))) {
    confidences.brand = 0.65;
  } else {
    confidences.brand = 0;
  }

  const categoryHint = classify({ title: v.title, productName, brand, summary: v.summary ?? "", body: v.body, sourceCategory: v.category, sourceTags: [v.subcategory ?? "", ...v.tags].filter(Boolean), price: v.price }).category?.slug;

  // deviceType
  const device = extractDeviceType(headline, [v.category ?? "", v.subcategory ?? "", ...v.tags], categoryHint ? CATEGORY_BY_SLUG.get(categoryHint) : undefined, notAComputer(productName, brand) || carriedByText(v.title, v.summary));
  const deviceType = device.value;
  confidences.deviceType = device.confidence;

  // useCase (intent-derived)
  const intent = firstMatch(INTENTS.filter((i) => USAGE_INTENTS.has(i.slug)), affirmedUse(`${v.title}\n${v.summary ?? ""}`.toLowerCase()));
  const useCase = intent && intent.strength >= USE_CASE_MIN_STRENGTH && usageAllowed(categoryHint) ? intent.name : undefined;
  confidences.useCase = useCase ? round(Math.min(0.85, 0.4 + intent!.strength / 20)) : 0;

  // platform: the source's own field, else the headline; only where the category carries one.
  let platform: string | undefined;
  confidences.platform = 0;
  if (v.platform) {
    const stated = PLATFORMS.find((p) => [p.slug, p.name.toLowerCase()].includes(v.platform!.trim().toLowerCase()));
    platform = stated && wrongSystem(categoryHint, stated.slug, productName) ? undefined : (platformText(categoryHint, v.platform) ?? undefined);
    if (platform) confidences.platform = 0.95;
  } else {
    const allowed = PLATFORMS.filter((p) => platformText(categoryHint, p.name) && !wrongSystem(categoryHint, p.slug, productName));
    const p = firstMatch(allowed, stripPlatformNoise(headline));
    platform = p && p.strength >= 3 ? p.name : undefined;
    if (platform) confidences.platform = 0.8;
  }

  // price
  let price = v.price;
  let currency = v.currency;
  if (price !== undefined) confidences.price = 0.95;
  else {
    const m = text.match(/(?:\$|USD\s?|€|EUR\s?|£|GBP\s?)\s?\d{1,3}(?:,\d{3})*(?:\.\d{2})?/);
    if (m) {
      const parsed = parsePrice(m[0]);
      price = parsed.price;
      currency = parsed.currency;
      confidences.price = price !== undefined ? 0.55 : 0;
    } else confidences.price = 0;
  }

  // modelNumber
  let modelNumber = v.modelNumber;
  if (modelNumber) confidences.modelNumber = 0.95;
  else {
    modelNumber = extractModelNumber(`${productName} ${v.title}`);
    confidences.modelNumber = modelNumber ? 0.5 : 0;
  }

  confidences.source = 1;
  confidences.publishDate = v.publishedAt ? 0.95 : 0;

  let weighted = 0;
  let weightTotal = 0;
  for (const [field, weight] of Object.entries(CORE_WEIGHTS) as Array<[EntityField, number]>) {
    if (field === "deviceType" && deviceTypeNotApplicable(deviceType, categoryHint)) continue;
    weighted += confidences[field] * weight;
    weightTotal += weight;
  }
  const overallConfidence = round(weighted / weightTotal);

  return {
    productName,
    brand,
    deviceType,
    useCase,
    platform,
    price,
    currency: price !== undefined ? currency ?? "USD" : undefined,
    modelNumber,
    source: v.publisher ?? n.source,
    publishDate: v.publishedAt,
    rating: v.rating,
    ratingScale: v.rating !== undefined ? v.ratingScale ?? (v.rating <= 5 ? 5 : v.rating <= 10 ? 10 : 100) : undefined,
    confidences,
    categoryHint,
    lowConfidenceFields: [] as EntityField[],
    overallConfidence,
  };
}

export function lowConfidenceFields(e: Pick<ExtractedEntitySet, "confidences">, threshold: number): EntityField[] {
  return (["productName", "brand", "deviceType"] as EntityField[]).filter((f) => (e.confidences[f] ?? 0) < threshold);
}
