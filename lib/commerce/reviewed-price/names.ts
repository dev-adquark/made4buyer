import { brandKey } from "@/lib/products/page-extract";

/**
 * Pure name and size comparison for an admin-confirmed official page. The brand prefix is optional;
 * sizes are compared separately; edition words are never ignored.
 */

const UNITS: Record<string, string> = { l: "l", liter: "l", liters: "l", litre: "l", litres: "l", ml: "ml", oz: "oz", "fl oz": "oz", ounce: "oz", ounces: "oz", gb: "gb", tb: "tb", mah: "mah", qt: "qt", quart: "qt", quarts: "qt", mm: "mm", cm: "cm", inch: "inch", inches: "inch", w: "w" };
const SIZE = /(?<![a-z0-9.])(\d+(?:\.\d+)?)\s*-?\s*(fl\.? ?oz|ounces?|oz|ml|liters?|litres?|l|gb|tb|mah|quarts?|qt|mm|cm|inches|inch|w)(?![a-z0-9])/g;
/** Units that state how much a product holds: a different one of these is another size. */
const CAPACITY = new Set(["l", "ml", "oz", "gb", "tb", "mah", "qt"]);

export type Size = { value: number; unit: string };

export function sizesIn(text: string): Size[] {
  return [...text.toLowerCase().matchAll(SIZE)].map((m) => ({ value: Number(m[1]), unit: UNITS[m[2].replace(".", "").replace("floz", "fl oz")] ?? m[2] }));
}

const same = (a: Size, b: Size) => a.unit === b.unit && a.value === b.value;
/** A size among `found` that contradicts `wanted` (same unit, another value). */
export const sizeConflict = (wanted: Size[], found: Size[]) => found.find((f) => wanted.some((w) => w.unit === f.unit) && !wanted.some((w) => same(w, f)));
export const statesSizes = (wanted: Size[], found: Size[]) => wanted.every((w) => found.some((f) => same(w, f)));
export const otherCapacity = (wanted: Size[], found: Size[]) => found.find((f) => CAPACITY.has(f.unit) && !wanted.some((w) => same(w, f)));

/** Words and numbers of a name without its leading brand and (optionally) its sizes. */
export function nameTokens(name: string, brand: string, opts: { dropSizes?: boolean } = {}): string[] {
  let text = name.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "");
  if (opts.dropSizes) text = text.replace(SIZE, " ");
  const tokens = text.replace(/\+/g, " plus ").split(/[^a-z0-9]+/).filter(Boolean);
  const key = brandKey(brand);
  for (let i = 1; i <= tokens.length; i++) {
    if (tokens.slice(0, i).join("") === key) return tokens.slice(i);
  }
  return tokens;
}

/** Tokens joined; adjacent numbers stay apart ("1.3" is not "13"). */
export const joinTokens = (tokens: string[]) => tokens.reduce((out, t) => out + (/\d$/.test(out) && /^\d/.test(t) ? "|" : "") + t, "");
export const exactNameKey = (name: string, brand: string) => joinTokens(nameTokens(name, brand));

const EDITION = new Set(["max", "pro", "plus", "se", "fe", "xl", "xxl", "xs", "ultra", "lite", "mini", "nano", "neo", "air", "gen", "mk", "edition", "bundle", "kit", "set", "pack", "combo", "refurbished", "renewed", "used"]);
export const isEditionWord = (word: string) => EDITION.has(word);
/** "… Mini Flashlight": here "mini" describes the category, not an edition (accepted only with a confirmed SKU). */
const MINI_CATEGORY = new Set(["flashlight", "torch"]);

/**
 * True when `page` is exactly `review` followed only by category wording: no edition word, and no
 * number before a "|" tagline. The caller must also hold an admin-confirmed SKU found on the page.
 */
export function onlyCategoryWordsAdded(review: string, page: string, brand: string): boolean {
  const want = nameTokens(review, brand);
  const [head, ...tagline] = page.split("|");
  const first = nameTokens(head, brand);
  if (!want.length || joinTokens(first.slice(0, want.length)) !== joinTokens(want)) return false;
  const suffix = first.slice(want.length);
  if (suffix.some((t) => /\d/.test(t))) return false;
  const words = [...suffix, ...nameTokens(tagline.join(" "), brand)];
  return !words.some((w, i) => EDITION.has(w) && !(w === "mini" && MINI_CATEGORY.has(words[i + 1] ?? "")));
}

/** Whether a file name is a logo, badge, award, bundle or other graphic that is not the product's photo. */
export const NOT_A_PHOTO = /award|badge|recommended|winner|editors?[-_. ]?choice|as[-_ ]?seen|logo|banner|bundle|favicon|sprite|placeholder|(?<![a-z])icon/i;
export const looksLikeGraphic = (src: string) => NOT_A_PHOTO.test(new URL(src).pathname.split("/").pop() ?? "");

/** True when the page's source names exactly this image URL (also protocol-relative, escaped or site-relative). */
export function pageNamesImage(html: string, image: string, pageUrl: string): boolean {
  const source = html.replace(/\\u002f/gi, "/").replace(/\\u0026/gi, "&").replace(/\\\//g, "/").replace(/&#x2f;/gi, "/").replace(/&amp;/g, "&");
  const u = new URL(image);
  const needles = [`//${u.host}${u.pathname}${u.search}`];
  if (u.host === new URL(pageUrl).host) needles.push(`"${u.pathname}${u.search}`);
  return needles.some((n) => {
    for (let i = source.indexOf(n); i >= 0; i = source.indexOf(n, i + 1)) {
      // The match must end the URL (or its path): "/1.jpg" is not "/1.jpg-large".
      if (!/[a-z0-9_%./-]/i.test(source[i + n.length] ?? "")) return true;
    }
    return false;
  });
}
