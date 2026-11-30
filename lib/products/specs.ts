/**
 * Reads category specifications (capacity, weight, material, size …) that a source states for one
 * exact product: a spec table / labelled spec section of its official page, the page's embedded spec
 * data, an explicit sentence naming the product, stored structured specs, or the product's own name.
 * Nothing is derived or guessed: two different values for one field mean no value (reported as a
 * conflict). Pure; no I/O. Callers must have established the page is this exact product.
 */
import { CATEGORY_BY_SLUG } from "@/lib/taxonomy/definitions";
import { decodeEntities } from "./page-extract";

export const SPEC_FIELDS = [
  "capacity", "weight", "dimensions", "material", "size", "laptopFit", "waterResistance", "closure", "warranty",
  "fill", "firmness", "loft", "cover", "washability", "height", "construction", "trialPeriod",
  "processor", "memory", "storage", "display", "screenSize", "resolution", "refreshRate", "panel", "camera", "sensor", "video",
  "battery", "batteryLife", "power", "output", "ports", "connectivity", "wifiStandard", "interface", "noiseCancelling", "driver",
  "noise", "coverage", "cadr", "filter", "brightness", "runtime", "beamDistance", "insulation", "lid", "wheels",
  "loadCapacity", "adjustability", "graphics", "printType", "readSpeed", "speedClass", "ageRange", "petSize",
] as const;
export type SpecFieldName = (typeof SPEC_FIELDS)[number];

export type SpecMethod = "spec:table" | "spec:statement" | "spec:title";
export type FoundSpec = { field: SpecFieldName; value: string; method: SpecMethod };
export type SpecConflict = { field: SpecFieldName; values: string[] };
export type SpecResult = { specs: FoundSpec[]; conflicts: SpecConflict[] };

/** Exact labels a source may use (lower case, without a trailing colon). */
const LABELS: Record<string, SpecFieldName> = {};
const label = (field: SpecFieldName, ...names: string[]) => names.forEach((n) => (LABELS[n] = field));
label("capacity", "capacity", "volume", "bag volume");
label("weight", "weight", "product weight", "net weight", "item weight");
label("dimensions", "dimensions", "external dimensions", "product dimensions", "exterior dimensions", "overall dimensions", "measurements");
label("material", "material", "materials", "fabric", "shell material");
label("size", "size", "sizes available");
label("laptopFit", "laptop fit", "laptop carry", "laptop compartment", "laptop sleeve", "laptop size", "fits laptops");
label("waterResistance", "water resistance", "water-resistance", "water protection", "waterproof rating", "ip rating", "weather resistance");
label("closure", "closure", "closure type");
label("warranty", "warranty");
label("fill", "fill", "fill material", "filling");
label("firmness", "firmness", "firmness level");
label("loft", "loft");
label("cover", "cover", "cover material");
label("washability", "washability", "care", "care instructions", "washing instructions");
label("height", "height", "mattress height", "profile height", "thickness");
label("construction", "construction");
label("trialPeriod", "trial period", "sleep trial");
label("processor", "processor", "chipset", "cpu");
label("memory", "memory", "memory (ram)", "ram");
label("storage", "storage", "internal storage");
label("display", "display", "display size");
label("screenSize", "screen size");
label("resolution", "resolution", "display resolution");
label("refreshRate", "refresh rate");
label("panel", "panel type");
label("camera", "rear camera", "cameras", "rear cameras");
label("sensor", "sensor");
label("video", "video");
label("battery", "battery", "battery size", "battery capacity");
label("batteryLife", "battery life");
label("power", "power", "wattage", "power source");
label("output", "max output power", "power output");
label("ports", "ports");
label("connectivity", "connectivity");
label("wifiStandard", "wi-fi standard", "wifi standard");
label("interface", "interface");
label("noiseCancelling", "noise cancelling", "noise cancellation");
label("driver", "driver size");
label("noise", "noise level");
label("coverage", "coverage", "room coverage", "room size");
label("cadr", "cadr", "clean air delivery rate");
label("filter", "filter", "filter type");
label("brightness", "brightness", "max output", "max brightness", "lumens");
label("runtime", "runtime", "run time", "max runtime");
label("beamDistance", "beam distance", "max beam distance", "throw");
label("insulation", "insulation");
label("lid", "lid", "lid type");
label("wheels", "wheels");

const labelOf = (text: string): SpecFieldName | undefined => LABELS[text.replace(/[\u0001\u0002]/g, "").replace(/\s*:\s*$/, "").trim().toLowerCase()];

const LENGTH = /\d\s*(?:cm|mm|inches|inch|in\b|["”″])/i;
const GRAMMAR: Partial<Record<SpecFieldName, RegExp>> = {
  capacity: /\d\s*(?:l\b|liters?|litres?|ml\b|fl\.? ?oz|oz\b|ounces?|qt\b|quarts?|gal|mah\b|wh\b|gb\b|tb\b|cu\.? ?ft)/i,
  weight: /\d\s*(?:kg\b|g\b|grams?|lbs?\b|pounds?|oz\b|ounces?)/i,
  laptopFit: /\d\s*-?\s*(?:inches|inch|in\b|["”″])/i,
  waterResistance: /\bIP[X\d]\d|water|weather|\bATM\b|rain|splash/i,
  warranty: /lifetime|\d+\s*-?\s*(?:years?|months?|yr)/i,
  memory: /\d\s*(?:gb|tb|mb)\b/i,
  storage: /\d\s*(?:gb|tb|mb)\b/i,
  display: LENGTH,
  screenSize: LENGTH,
  height: LENGTH,
  loft: LENGTH,
  driver: LENGTH,
  battery: /\d\s*(?:mah|wh)\b/i,
  batteryLife: /\d\s*\+?\s*(?:hours?|hrs?|h\b|minutes?|min\b|days?)/i,
  runtime: /\d\s*\+?\s*(?:hours?|hrs?|h\b|minutes?|min\b|days?)/i,
  trialPeriod: /\d+\s*-?\s*(?:nights?|days?)/i,
  brightness: /\d\s*(?:lumens?|lm\b|nits|cd\/m)/i,
  beamDistance: /\d\s*(?:m\b|meters?|metres?|ft\b|feet|yards?)/i,
  noise: /\d\s*db/i,
  cadr: /\d\s*(?:cfm|m3\/h|m³\/h)/i,
  coverage: /\d\s*(?:sq\.? ?ft|ft²|m²|square)/i,
  refreshRate: /\d\s*hz/i,
  resolution: /\d\s*[x×]\s*\d|\d\s*mp\b|\b[48]k\b|\d{3,4}p\b/i,
  output: /\d\s*w\b/i,
  readSpeed: /\d\s*[mg]b\/s/i,
  connectivity: /wi-?fi|bluetooth|usb|nfc|\b[45]g\b|lte|wireless|wired|ethernet|hdmi|2\.4 ?ghz|3\.5 ?mm/i,
};
/** Shop talk (delivery notices, offers) that sits under a label on some pages is never a specification. */
const SHOP_TALK = /\b(we|you|your|our|delivery|shipping|order|offers?|buy|save|cart|returns?|click|learn more|see)\b/i;
/** Quantities where a section listing several figures is ambiguous. */
const SINGLE = new Set<SpecFieldName>(["capacity", "weight", "memory", "storage", "battery", "height", "loft"]);

function fits(field: SpecFieldName, v: string): boolean {
  if (!v || v.length > 200 || /https?:\/\/|www\.|#\[|\{|\}|\?$|[$€£]\s*\d/.test(v) || (field !== "warranty" && SHOP_TALK.test(v))) return false;
  if (field === "dimensions") return LENGTH.test(v) && (v.match(/\d+(?:\.\d+)?/g)?.length ?? 0) >= 2;
  if (field === "size") return /\d\s*(?:cm|mm|in\b|inch|["”″])|\b(?:twin|full|queen|king|standard)\b/i.test(v) && v.length <= 80;
  const g = GRAMMAR[field];
  // Free text: one short statement, never a paragraph of marketing.
  return g ? g.test(v) && v.length <= 140 : v.length <= 140 && !/[.!]\s+[A-Z]/.test(v);
}

const clean = (v: string) =>
  v
    .replace(/[\u0001\u0002]/g, " ")
    .replace(/\s+l\s+(?=\d)/g, " / ")
    .replace(/^[\s:•\-–]+|[\s;,•|]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();

function toText(html: string): string {
  return decodeEntities(
    decodeEntities(
      html
        .replace(/<sup\b[\s\S]*?<\/sup>/gi, "")
        .replace(/<(strong|b|dt|th)(\s[^>]*)?>/gi, "\u0001")
        .replace(/<\/(strong|b|dt|th)>/gi, "\u0002")
        .replace(/<\/?(p|div|li|ul|ol|br|tr|td|h[1-6]|dd|section|article|table)\b[^>]*>|<\/dt>|<\/th>/gi, "\n")
        .replace(/<[^>]*>/g, " "),
    ),
  ).replace(/[ \t \r\f\v]+/g, " ");
}

const visible = (html: string) => html.replace(/<!--[\s\S]*?-->/g, " ").replace(/<(script|style|svg|noscript|template|nav|footer|button|select|textarea)\b[\s\S]*?<\/\1\s*>/gi, " ");

type Candidate = { field: SpecFieldName; value: string; method: SpecMethod };

/** The value lines under one label, as one value or (ambiguous) several. */
function blockValues(field: SpecFieldName, lines: string[], variant: string): string[] {
  if (field === "dimensions") {
    const sides = lines.filter((l) => /^(?:length|width|height|depth|diameter)\b/i.test(l));
    if (sides.length > 1) return [sides.join(", ")];
  }
  // "Ballistic: 2 lb 9.6 oz" per material: only the confirmed variant's own line counts.
  const prefixed = lines.map((l) => ({ l, m: /^([^:\d]{2,40}):\s*(.+)$/.exec(l) }));
  if (variant && prefixed.every((p) => p.m) && lines.length > 1) {
    const words = new Set(variant.toLowerCase().split(/[^a-z0-9]+/));
    const own = prefixed.filter((p) => p.m![1].toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).every((w) => words.has(w)));
    if (own.length === 1) return [clean(own[0].m![2])];
  }
  return lines;
}

/**
 * Label/value pairs of one text: "<bold label> value", or a label line followed by its value lines.
 * Only sections that state at least two different specifications count: a lone "Storage" next to a
 * price is a shop control, not a spec sheet.
 */
function sectionPairs(text: string, variant: string): Candidate[] {
  const lines = text.split("\n").map((l) => l.trim()).filter((l) => l.replace(/[\u0001\u0002\s]/g, ""));
  const found: Array<{ at: number; field: SpecFieldName; values: string[] }> = [];
  for (let i = 0; i < lines.length; i++) {
    const inline = /^\u0001([^\u0002]{1,40})\u0002\s*:?\s*(.+)$/.exec(lines[i]);
    const inlineField = inline ? labelOf(inline[1]) : undefined;
    if (inline && inlineField) {
      const v = clean(inline[2]);
      if (fits(inlineField, v)) found.push({ at: i, field: inlineField, values: [v] });
      continue;
    }
    const field = labelOf(lines[i]);
    if (!field) continue;
    const block: string[] = [];
    const many = field === "dimensions" || SINGLE.has(field);
    for (let j = i + 1; j < lines.length && block.length < (many ? 6 : 1); j++) {
      if (labelOf(lines[j])) break;
      const v = clean(lines[j]);
      // A second, unit-less figure under the same label ("26.5 when full") still makes it ambiguous.
      const extraFigure = block.length > 0 && SINGLE.has(field) && /^\d+(?:\.\d+)?\s+(?:when|with|without|expanded|max)/i.test(v);
      const side = field === "dimensions" && /^(?:length|width|height|depth|diameter)\b.*\d/i.test(v);
      if (!fits(field, v) && !extraFigure && !side) break;
      block.push(v);
    }
    if (block.length) found.push({ at: i, field, values: blockValues(field, block, variant).filter((v) => fits(field, v) || SINGLE.has(field)) });
  }
  return found
    .filter((p) => found.some((q) => q.field !== p.field && Math.abs(q.at - p.at) <= 15))
    .flatMap((p) => p.values.map((value) => ({ field: p.field, value, method: "spec:table" as const })));
}

/** Two-cell table rows with a known label. */
function tableRows(html: string): Candidate[] {
  return [...html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].flatMap((m) => {
    const cells = [...m[1].matchAll(/<(t[hd])\b[^>]*>([\s\S]*?)<\/\1>/gi)].map((c) => clean(toText(c[2]).replace(/\n/g, " ")));
    const field = cells.length === 2 ? labelOf(cells[0]) : undefined;
    return field && fits(field, cells[1]) ? [{ field, value: cells[1], method: "spec:table" as const }] : [];
  });
}

/** The balanced JSON array starting at `from` ("["), or null. */
function arrayAt(s: string, from: number): unknown[] | null {
  let depth = 0;
  let quoted = false;
  for (let i = from; i < s.length && i - from < 200_000; i++) {
    const c = s[i];
    if (quoted) {
      if (c === "\\") i++;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === "[" || c === "{") depth++;
    else if ((c === "]" || c === "}") && --depth === 0) {
      try {
        const v: unknown = JSON.parse(s.slice(from, i + 1));
        return Array.isArray(v) ? v : null;
      } catch {
        return null;
      }
    }
  }
  return null;
}

type Rich = { value?: unknown; type?: unknown; children?: Rich[] };
const richText = (n: Rich): string => (typeof n.value === "string" ? n.value : "") + (Array.isArray(n.children) ? n.children.map(richText).join("") : "") + (n.type === "paragraph" || n.type === "list-item" || n.type === "heading" ? "\n" : "");

/**
 * Spec data a page embeds for its own scripts: `"specs":[{"headline","text"}]` arrays, and rich-text
 * blocks titled "Specs" / "Tech specs" / "Specifications" (one per size on some pages).
 */
function embeddedSections(html: string, variant: string): Candidate[][] {
  const out: Candidate[][] = [];
  const listed: Candidate[] = [];
  for (const m of html.matchAll(/"specs"\s*:\s*(?=\[)/g)) {
    for (const item of arrayAt(html, m.index! + m[0].length) ?? []) {
      const o = item as { headline?: unknown; text?: unknown };
      const field = typeof o?.headline === "string" ? labelOf(o.headline) : undefined;
      if (!field || typeof o.text !== "string") continue;
      const value = clean(toText(o.text).split("\n").map((x) => x.trim()).filter(Boolean).join("; "));
      if (fits(field, value)) listed.push({ field, value, method: "spec:table" });
    }
  }
  if (listed.length) out.push(listed);
  const seen = new Set<string>();
  for (const m of html.matchAll(/"title":\{"value":"(?:Specs|Tech [Ss]pecs|Specifications)"\},"textContent":\{"value":("(?:[^"\\]|\\.)*")/g)) {
    if (seen.has(m[1])) continue;
    seen.add(m[1]);
    try {
      const section = sectionPairs(richText(JSON.parse(JSON.parse(m[1]) as string) as Rich), variant);
      if (section.length) out.push(section);
    } catch {
      /* not rich text: ignored */
    }
  }
  return out;
}

const words = (s: string) => s.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "").split(/[^a-z0-9]+/).filter(Boolean);
const OTHER_PRODUCT = /\b(than|compared|versus|vs|previous|predecessor|older|original|unlike|both|bundle|replaces?)\b/i;
const OTHER_EDITION = /^(\d.*|pro|plus|max|mini|ultra|lite|se|fe|xl|nano|neo|air|case|pouch|charger|cover|accessory|accessories)$/;

/** True when the sentence names this product itself, not a longer-named sibling or its accessory. */
function namesProduct(sentence: string, name: string, brand: string): boolean {
  const brandWords = words(brand);
  let want = words(name);
  if (brandWords.length && brandWords.every((w, i) => want[i] === w)) want = want.slice(brandWords.length);
  if (want.length < 2) return false;
  const have = words(sentence);
  let hit = false;
  for (let i = 0; i + want.length <= have.length; i++) {
    if (!want.every((w, j) => have[i + j] === w)) continue;
    if (OTHER_EDITION.test(have[i + want.length] ?? "")) return false;
    hit = true;
  }
  return hit;
}

const STATEMENTS: Array<[SpecFieldName, RegExp]> = [
  ["weight", /\bweigh(?:s|ing|t of)\s+(?:just |only |about |approximately )?(\d+(?:\.\d+)?\s*(?:kg|grams?|g|ounces?|oz|lbs?|pounds?))\b/i],
  ["capacity", /\bcapacity of\s+(\d+(?:\.\d+)?\s*(?:liters?|litres?|l|ml|fl oz|oz|mah))\b/i],
  ["battery", /\b(\d{3,6}\s*mAh)\s+battery\b/i],
  ["dimensions", /\bdimensions of\s+(\d[^,;()]*?(?:inches|inch|cm|mm)\b(?:[^,;.()]|\.\d)*)/i],
];

/** Explicit statements in sentences that name this product, with unit and label. */
export function statedSpecs(text: string, name: string, brand: string): Candidate[] {
  return text
    .replace(/[\u0001\u0002]/g, " ")
    .split(/\n|(?<=[.!?])\s+(?=[A-Z])/)
    .filter((s) => s.length <= 500 && !OTHER_PRODUCT.test(s) && namesProduct(s, name, brand))
    .flatMap((s) => STATEMENTS.flatMap(([field, re]) => {
      const m = re.exec(s);
      return m && fits(field, clean(m[1])) ? [{ field, value: clean(m[1]), method: "spec:statement" as const }] : [];
    }));
}

const FIGURE = /(\d+(?:\.\d+)?)\s*(fl\.? ?oz|liters?|litres?|ml|l|oz|ounces?|mah|gb|tb|qt|quarts?|kg|grams?|g|lbs?|pounds?)(?![a-z])/i;
function figure(v: string): string | null {
  const m = FIGURE.exec(v);
  if (!m) return null;
  const unit = m[2].toLowerCase().replace(/^lit(er|re)s?$/, "l").replace(/^lbs$/, "lb").replace(/^grams?$/, "g").replace(/^ounces?$/, "oz");
  return `${Number(m[1])}${unit}`;
}
const GRAMS: Record<string, number> = { kg: 1000, g: 1, lb: 453.592, pound: 453.592, pounds: 453.592, oz: 28.3495, ounce: 28.3495, ounces: 28.3495 };
const grams = (v: string) => {
  const m = figure(v)?.match(/^([\d.]+)(.+)$/);
  return m && GRAMS[m[2]] ? Number(m[1]) * GRAMS[m[2]] : null;
};
const textKey = (field: SpecFieldName, v: string) => {
  if (field === "capacity" || field === "weight") return figure(v.replace(/(\d),(?=\d{3})/g, "$1")) ?? v.toLowerCase();
  // The metric figures identify a size however it is written.
  const metric = field === "dimensions" ? /(\d[\d.]*)\s*(?:cm)?\s*x\s*(\d[\d.]*)\s*(?:cm)?(?:\s*x\s*(\d[\d.]*))?\s*cm/i.exec(v) : null;
  return metric ? metric.slice(1).filter(Boolean).map(Number).sort((a, b) => a - b).join("x") : v.toLowerCase().replace(/[^a-z0-9]/g, "");
};
/** The same figure, allowing a source's own unit conversion ("700 grams", "1.54 lb"). */
function agrees(field: SpecFieldName, a: string, b: string): boolean {
  if (field === "weight") {
    const [x, y] = [grams(a), grams(b)];
    if (x && y) return Math.abs(x - y) / Math.max(x, y) <= 0.02;
  }
  return textKey(field, a) === textKey(field, b);
}
/** "15L" → "15 L"; "23.6 Liters" → "23.6 L"; anything else exactly as stated. */
function tidy(field: SpecFieldName, v: string): string {
  if (field !== "capacity") return v;
  const m = /^(\d+(?:\.\d+)?)\s*(liters?|litres?|l|ml|oz|fl oz|mah|gb|tb|qt)$/i.exec(v);
  if (!m) return v;
  const u = m[2].toLowerCase();
  return `${m[1]} ${/^l/.test(u) ? "L" : u === "ml" ? "mL" : u === "mah" ? "mAh" : /^[gt]b$/.test(u) ? u.toUpperCase() : u}`;
}

/** One value per field, or a conflict and no value. */
export function settle(candidates: Candidate[]): SpecResult {
  const by = new Map<SpecFieldName, Candidate[]>();
  for (const c of candidates) by.set(c.field, [...(by.get(c.field) ?? []), c]);
  const specs: FoundSpec[] = [];
  const conflicts: SpecConflict[] = [];
  for (const [field, list] of by) {
    const distinct = list.filter((c, i) => list.findIndex((o) => agrees(field, o.value, c.value)) === i);
    if (distinct.length === 1) specs.push({ ...distinct[0], value: tidy(field, distinct[0].value) });
    else conflicts.push({ field, values: distinct.map((c) => c.value).slice(0, 6) });
  }
  return { specs, conflicts };
}

/** Wording that makes a sentence about another product, size, part or state of the product. */
const NOT_OWN = /\b(than|versus|vs|compared|comparison|previous|predecessor|older|newer|original|standard|first|sibling|both|versions?|models?|sizes|larger|smaller|bigger|lighter|heavier|above|below|adds?|drops?|dropped|grows?|shrinks?|seven grams|same|unchanged|rivals?|optional|sold separately|lid|frame sheet|cube|laundry|charger|brick|rolled|unrolled|expands?|expanded|compressed|generation|last year|loaded|when (?:full|packed|filled)|fully packed|with (?:my|our) [a-z]+)\b/i;
const OTHER_BEFORE = /\b(rivals?|competitors?|alternatives?|predecessor|previous|first|sibling|also sells)\b/i;
const SELF = /^(?:it\b|at \d|the (?:high |[a-z-]+ )?(?:bag|pack|backpack|daypack|pouch|duffel|sling|phone|handset|tumbler|cup|mount|flashlight|watch|case|power bank|bank|shell)\b|(?:rated )?capacity\b|(?:listed )?dimensions\b|the [\d,]+ ?mah (?:cell|battery)\b|(?:a|the) (?:[a-z-]+,? )*sleeve\b)/i;

const N = "\\d+(?:,\\d{3})*(?:\\.\\d+)?";
const MASS = `${N}\\s?(?:kg|grams?|g|lbs?|pounds?(?:\\s${N}\\s?(?:ounces|oz))?|ounces?|oz)(?![a-z])(?:\\s\\(${N}\\s?(?:kg|g)\\))?`;
const VOLUME = `${N}\\s?-?(?:liters?|litres?|L|ml|oz|ounces|mAh)(?![a-z])`;
const SIDE = `${N}(?:\\s?(?:in|inches|cm|mm))?`;
const SIZE3 = `${SIDE}(?:\\s?x\\s?${SIDE}){1,2}\\s?(?:inches|in|cm|mm)\\b(?:\\s\\([^()]*(?:cm|mm|in|inches)\\))?`;
const re = (p: string) => new RegExp(p, "i");
/** [field, pattern, categories it is read for (all when absent)]. The first group is the value. */
const REVIEW: Array<[SpecFieldName, RegExp, string[]?]> = [
  ["weight", re(`\\b(?:weighs|weighing|weight(?: is)?)\\s+(${MASS})(?!\\s(?:more|less|lighter|heavier))`)],
  ["weight", re(`^at (${MASS}),? (?:the (?:bag|pack|phone|pouch|tumbler|mount)|it)\\b`)],
  ["weight", re(`\\bthe (${MASS}) weight\\b`)],
  ["capacity", re(`\\bcapacity(?: is| of)?\\s+(${VOLUME})`)],
  ["capacity", re(`^(?:it|the (?:bag|pack|backpack|pouch|tumbler)) (?:technically )?holds (${VOLUME})(?!,? (?:but|only))`)],
  ["capacity", re(`\\bis an? (${VOLUME}) (?:[a-z-]+ )?(?:daypack|backpack|battery pack|power bank|tumbler|bag|sling)\\b`)],
  ["capacity", re(`\\bpacks (${N}\\s?mAh)\\b`), ["accessories"]],
  ["output", re(`\\bpacks ${N}\\s?mAh, (${N}\\s?W) charging\\b`), ["accessories"]],
  ["dimensions", re(`\\b(?:measures|dimensions(?: are)?)\\s+(${SIZE3})`)],
  ["laptopFit", re(`\\b(?:houses|accepts|holds|fits) (?:most )?(?:laptops|machines) (up to ${N} ?-?inch(?:es)?)`), ["luggage-travel"]],
  ["laptopFit", re(`\\b(${N}-inch) laptop (?:sleeve|section|compartment)\\b`), ["luggage-travel"]],
  ["battery", re(`^the (${N} ?mAh) (?:cell|battery)\\b`), ["phones", "tablets"]],
  ["waterResistance", re(`^(?:water and dust resistance is (?:only )?|the case carries )((?:[0-9A-Z-]+(?:,? and |, )?)*IP[X\\d]\\d(?:(?:,? and |, )(?:\\d?ATM|IP[X\\d]\\d|MIL-STD-?\\s?\\d+[A-Z]?))*)`), ["phones", "wearables"]],
  ["brightness", re(`^it delivers (${N} lumens)\\b`)],
];

/** Whether a sentence brings in another named product ("Osprey also makes the Daylite"). */
function namesAnother(sentence: string, own: string[]): boolean {
  if (/\balso (?:makes|sells|offers)\b/i.test(sentence)) return true;
  return [...sentence.matchAll(/\b(?:[Tt]he|[Aa]n?|[Mm]y|[Tt]heir)\s+(?:old\s+|new\s+)?([A-Z][a-z][A-Za-z0-9]*)(?![A-Za-z0-9-]| version)/g)].some((m) => !own.includes(words(m[1])[0]));
}
/** A sentence whose subject is the writer or another object, so a following "It" is not the product. */
const ELSEWHERE = /^(?:(?:i|we|my|our)\b|(?:the|a|an|this|that)\s+(?:[a-z-]+\s+)?(?:camera|laptop|computer|macbook|tablet|tripod|drone|lens|rival)\b)/i;

/**
 * Specs a review of exactly this one product states about it: in a sentence naming it, or one whose
 * subject is plainly the product ("The bag measures …", or "It weighs …" after a sentence about it).
 * A sentence about another product, size, part or a comparison is never read.
 */
export function specsFromReview(text: string, product: { name: string; brand: string; categorySlug?: string | null }): SpecResult {
  const cat = product.categorySlug ? CATEGORY_BY_SLUG.get(product.categorySlug) : undefined;
  if (cat?.software) return { specs: [], conflicts: [] };
  const sizes = volumes(product.name);
  const out: Candidate[] = [];
  const own = words(`${product.name} ${product.brand}`);
  let previous = "";
  // What "it" would refer to (this product or something else), and whether the sentence before named another.
  let about = true;
  let another = false;
  for (const raw of text.split(/\n|(?<=[.!?])\s+(?=[A-Z$])/)) {
    const s = raw.trim();
    const before = previous;
    if (!s) continue;
    previous = s;
    const named = namesProduct(s, product.name, product.brand);
    const bySize = sizes.length === 1 && s.startsWith("The ") && volumes(s.split(" ").slice(0, 2).join(" "))[0] === sizes[0];
    const pronoun = /^it\b/i.test(s);
    const subject: boolean = named || bySize || (SELF.test(s) && (pronoun ? about : !another));
    another = !named && !bySize && namesAnother(s, own);
    if (another || (!named && !bySize && ELSEWHERE.test(s))) about = false;
    else if (!pronoun) about = true;
    if (s.length > 400 || !subject) continue;
    if (!named && pronoun && OTHER_BEFORE.test(before)) continue;
    // The product's own name may hold such a word ("… Max"): it is taken out before the check.
    const rest = product.name.split(/\s+/).reduce((t, w) => t.replace(new RegExp(`\\b${w.replace(/[^a-z0-9]/gi, ".")}(?![a-z0-9])`, "gi"), " "), s);
    // A trailing contrast ("…, but total output falls …") is not part of the statement before it.
    const head = (t: string) => t.split(/(?:,|;) (?:but|though|although|while|yet|only) /i)[0];
    if (NOT_OWN.test(head(rest))) continue;
    for (const [field, pattern, only] of REVIEW) {
      if (only && cat && !only.includes(cat.slug)) continue;
      const found = pattern.exec(s);
      // The statement itself must come before any contrast.
      const m = found && found.index + found[0].length <= head(s).length ? found : null;
      if (!m || (field === "capacity" && sizes.length === 1 && comparable(figure(m[1].replace(/,/g, "")) ?? "", sizes[0]) && figure(m[1]) !== sizes[0])) continue;
      out.push({ field, value: clean(m[1]), method: "spec:statement" });
    }
  }
  return settle(out);
}

/** Litres / millilitres / ounces a product name states: the one capacity a page must agree with. */
const NAME_VOLUME = /(?<![a-z0-9.])(\d+(?:\.\d+)?)\s*-?\s*(l|liters?|litres?|ml|fl\.? ?oz|oz|mah)(?![a-z0-9])/gi;
const volumes = (name: string) => [...new Set([...name.matchAll(NAME_VOLUME)].map((m) => figure(`${m[1]} ${m[2]}`)!))];
const comparable = (a: string, b: string) => a.replace(/[\d.]/g, "") === b.replace(/[\d.]/g, "");

/**
 * Specs of one official product page. `variant` is the confirmed variant's title. A section stating
 * another capacity than the product's name belongs to another size and is dropped whole.
 */
export function specsFromPage(html: string, product: { name: string; brand: string; variant?: string | null }, structured: Array<{ name: string; value: string }> = []): SpecResult {
  const variant = product.variant ?? "";
  const body = visible(html);
  const text = toText(body);
  const sections = [tableRows(body), sectionPairs(text, variant), ...embeddedSections(html, variant), namedCandidates(structured)];
  const named = volumes(product.name);
  const rejected: string[] = [];
  const kept = sections.flatMap((section) => {
    const caps = section.filter((c) => c.field === "capacity").map((c) => figure(c.value)).filter((x): x is string => Boolean(x));
    const wrong = named.length === 1 && caps.some((c) => comparable(c, named[0])) && !caps.includes(named[0]);
    if (wrong) rejected.push(...section.filter((c) => c.field === "capacity").map((c) => c.value));
    return wrong ? [] : section;
  });
  const result = settle([...kept, ...statedSpecs(text, product.name, product.brand)]);
  if (rejected.length && !result.specs.some((s) => s.field === "capacity") && !result.conflicts.some((c) => c.field === "capacity")) result.conflicts.push({ field: "capacity", values: [...new Set(rejected)] });
  return result;
}

function namedCandidates(pairs: Array<{ name: string; value: string }>): Candidate[] {
  return pairs.flatMap((p) => {
    const field = labelOf(p.name);
    const value = clean(toText(p.value).replace(/\n+/g, " "));
    return field && fits(field, value) ? [{ field, value, method: "spec:table" as const }] : [];
  });
}

/** Stored name/value specs a source stated for this product. */
export const specsFromPairs = (pairs: Array<{ name: string; value: string }>): SpecResult => settle(namedCandidates(pairs));

/** What the product's own name states: "City Backpack 15L" → capacity 15 L. */
export function specsFromName(name: string, categorySlug: string | null | undefined): SpecResult {
  const cat = categorySlug ? CATEGORY_BY_SLUG.get(categorySlug) : undefined;
  // Software and unknown things have no physical specs; several products in one name state none.
  if (!cat || cat.software || /\s(vs\.?|and|or|&)\s|[/,]/i.test(name)) return { specs: [], conflicts: [] };
  const out: Candidate[] = [];
  const add = (field: SpecFieldName, value: string) => out.push({ field, value, method: "spec:title" });
  const all = (re: RegExp) => [...name.matchAll(re)];
  for (const m of all(/(?<![a-z0-9.])(\d+(?:\.\d+)?)\s*-?\s*(l|liters?|litres?|ml|mah)(?![a-z0-9])/gi)) add("capacity", `${m[1]} ${m[2]}`);
  // Ounces are a capacity only for something that holds a drink.
  if (/\b(tumbler|bottle|mug|flask|cup|growler)\b/i.test(name)) for (const m of all(/(?<![a-z0-9.])(\d+(?:\.\d+)?)\s*-?\s*(?:fl\.? ?)?oz(?![a-z0-9])/gi)) add("capacity", `${m[1]} oz`);
  if (["phones", "tablets", "gaming"].includes(cat.slug) || cat.slug === "accessories") {
    for (const m of all(/(?<![a-z0-9.])(\d+)\s*(gb|tb)(?![a-z0-9/])(?!\s*ram)/gi)) add(cat.slug === "accessories" ? "capacity" : "storage", `${m[1]} ${m[2].toUpperCase()}`);
  }
  if (["monitors", "tv-home-entertainment", "laptops"].includes(cat.slug)) for (const m of all(/(?<![a-z0-9.])(\d{2}(?:\.\d)?)\s*(?:-\s*)?(?:inch\b|["”″])/gi)) add(cat.slug === "laptops" ? "display" : "screenSize", `${m[1]} in`);
  if (cat.slug === "mattresses") for (const m of all(/\b(twin xl|twin|queen|california king|king)\b/gi)) add("size", m[1]);
  return settle(out);
}
