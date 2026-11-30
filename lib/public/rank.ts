/**
 * Search relevance (pure; no I/O). A query is normalised and singularised, resolved to a product
 * type from the taxonomy's category and subcategory names ("laptop bag" is a bag, not a laptop),
 * and every term must match each result on its own.
 *
 * Order: exact product name or model, then (when the query names a type) products filed under that
 * type, brand + model (a typed query: only within that type), verified attributes, title,
 * description. Within one level, name matches come before attribute and description matches.
 * When the query names a type, an item of another type that matches only in its summary is not a
 * result: it is returned separately as `related`, for a labelled group shown when nothing else exists.
 */
import { CATEGORIES, COMPUTER_CATEGORIES, notAComputer } from "@/lib/taxonomy/definitions";

const MAX_TERMS = 6;
const STOP_WORDS = new Set(["for", "with", "and", "the", "an"]);
const IRREGULAR: Record<string, string> = { mice: "mouse", lens: "lens", lenses: "lens", series: "series", macos: "macos", chromeos: "chromeos", movies: "movie", cookies: "cookie", canvas: "canvas" };

export function singularise(word: string): string {
  if (Object.hasOwn(IRREGULAR, word)) return IRREGULAR[word];
  if (word.length <= 3) return word;
  if (word.endsWith("ies")) return `${word.slice(0, -3)}y`;
  if (/(ss|x|ch|sh|zz)es$/.test(word)) return word.slice(0, -2);
  if (/(ss|us|is)$/.test(word) || !word.endsWith("s")) return word;
  return word.slice(0, -1);
}

/** Lower-cased, accent-free, singular words. */
export function tokens(text: string | null | undefined): string[] {
  return (text ?? "")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .map(singularise);
}

export const normaliseText = (text: string | null | undefined) => tokens(text).join(" ");

/** The spellings a stored text may use for a singular term (a substring search misses "batteries" for "battery"). */
export function termVariants(term: string): string[] {
  if (term === "mouse") return [term, "mice"];
  return term.length > 2 && term.endsWith("y") ? [term, `${term.slice(0, -1)}ies`] : [term];
}

/** A category, optionally limited to subcategories (`null` = filed under no subcategory). */
export type TypeTarget = { category: string; subs?: ReadonlyArray<string | null> };
export type ProductType = { phrase: string; terms: string[]; targets: TypeTarget[] };

/** Words in category names that do not name a kind of product. */
const GENERIC = new Set(
  ["sleep", "travel", "gaming", "security", "privacy", "business", "creative", "design", "productivity", "office", "outdoor", "garden", "kitchen", "fitness", "sport", "home", "mobile", "kid", "tool", "diy", "action", "cloud", "feeding", "frame", "protection", "weight", "strength", "recovery", "switch", "power", "cooling", "memory", "display", "screen", "component", "saas", "mount", "stand"].map(normaliseText),
);

const BAG_SUBS = ["backpacks", "travel-bags", "messenger-sling", "pouches"];
const luggage = (...subs: string[]): TypeTarget[] => [{ category: "luggage-travel", subs }];
const sub = (category: string, ...subs: Array<string | null>): TypeTarget => ({ category, subs });

/** Everyday names the taxonomy's own names do not cover, or cover too broadly. These win. */
const CURATED: Array<[string, TypeTarget[]]> = [
  ["bag", luggage(...BAG_SUBS)],
  ["backpack", luggage("backpacks")],
  ["sleeve", luggage("pouches")],
  // "Luggage" is what you pack in, not every item filed under Luggage & Travel.
  ["luggage", luggage("suitcases", "travel-bags")],
  ["luggage tag", luggage("travel-accessories")],
  ["case", [sub("accessories", "cases-protection"), ...luggage("pouches")]],
  ["pc case", [sub("pc-components", "cases-cooling")]],
  ["stand", [sub("accessories", "stands-mounts")]],
  ["mount", [sub("accessories", "stands-mounts"), sub("automotive-tech", "car-accessories")]],
  ["cooling pad", [{ category: "accessories" }]],
  // Things made for a laptop: never the laptop itself.
  ...["laptop battery", "screen protector", "docking station", "laptop skin", "laptop table", "laptop cooler", "laptop holder", "laptop riser"].map((p): [string, TypeTarget[]] => [p, [{ category: "accessories" }]]),
  ...["thinkpad", "macbook", "chromebook", "ultrabook", "zenbook", "vivobook"].map((p): [string, TypeTarget[]] => [p, [{ category: "laptops" }]]),
  ["mattress", [sub("mattresses", "foam-mattresses", "hybrid-mattresses", null)]],
  ["topper", [sub("mattresses", "toppers")]],
  ["mattress protector", [sub("mattresses", "bedding")]],
  ["headset", [sub("audio", "headphones")]],
  ["watch", [sub("wearables", "smartwatches")]],
  ["vacuum", [sub("home-appliances", "vacuums"), sub("smart-home", "robot-vacuums")]],
  ["coffee machine", [sub("kitchen-appliances", "coffee-machines")]],
  ["coffee maker", [sub("kitchen-appliances", "coffee-machines")]],
  ["espresso machine", [sub("kitchen-appliances", "coffee-machines")]],
];

/** "Suitcases & carry-ons" names two things: "suitcase" and "carry on". */
const namesIn = (name: string) => name.replace(/\([^)]*\)/g, "").split(/&|,| and /).map(normaliseText).filter(Boolean);

const LEXICON: Map<string, TypeTarget[]> = (() => {
  const subs = new Map<string, TypeTarget[]>();
  const cats = new Map<string, TypeTarget[]>();
  const add = (map: Map<string, TypeTarget[]>, phrase: string, target: TypeTarget) => {
    if (!phrase || phrase.length < 2 || GENERIC.has(phrase)) return;
    const list = map.get(phrase) ?? [];
    if (!list.some((t) => t.category === target.category && t.subs?.join() === target.subs?.join())) list.push(target);
    map.set(phrase, list);
  };
  for (const c of CATEGORIES) {
    for (const n of [c.name, c.deviceType, ...c.aliases].flatMap(namesIn)) add(cats, n, { category: c.slug });
    for (const s of c.subcategories) if (!s.legacy) for (const n of namesIn(s.name)) add(subs, n, sub(c.slug, s.slug));
  }
  // A subcategory's name beats a category alias ("headphones"); curated names beat both.
  return new Map([...cats, ...subs, ...CURATED.map(([p, t]) => [normaliseText(p), t] as [string, TypeTarget[]])]);
})();

const LONGEST_PHRASE = Math.max(...[...LEXICON.keys()].map((k) => k.split(" ").length));

/**
 * Words that, right after a product word, make the name a thing for that product ("Laptop Tray",
 * "Backpack Rain Cover", "Pillow Protector"), not the product itself. Per family, singular.
 */
const set = (words: string) => new Set(words.split(" "));
const FOR_A_COMPUTER = set("tray cushion fan filter kit memory ram ssd battery screen sticker decal skin cover lamp box slipcase journal charger adapter lock desk table stand mount holder riser dock hub speaker mouse keyboard webcam extender replacement hinge cord cable cooler cooling brief satchel rucksack power organizer organiser pad protector");
const FOR_A_BAG = set("cover hook strap pad insert blower vacuum sprayer cooler chair keychain organizer organiser scale cart rack lock stove");
const FOR_BEDDING = set("protector topper cover bag encasement pad sheet foundation frame pump lifter disposal spray vacuum kit case strap block bearing");
const FAMILY: Record<string, Set<string>> = { laptops: FOR_A_COMPUTER, desktops: FOR_A_COMPUTER, tablets: FOR_A_COMPUTER, phones: FOR_A_COMPUTER, "luggage-travel": FOR_A_BAG, mattresses: FOR_BEDDING };
/** Where the words that belong to the product word end. */
const BREAK = set("with and in for plus");
const STATIONERY = set("paper spiral ruled dotted composition hardcover");
const ADD_ON: ItemType[] = [{ category: "add-on", sub: null }];

/**
 * The product type a text names. Longest phrases are claimed first; of the claimed phrases the last
 * one is the thing itself ("gaming laptop backpack" is a backpack).
 */
function claimType(words: string[]): { type: ProductType; start: number; end: number } | null {
  const claimed: Array<{ start: number; end: number }> = [];
  for (let size = Math.min(LONGEST_PHRASE, words.length); size >= 1; size--)
    for (let start = words.length - size; start >= 0; start--) {
      const end = start + size;
      if (claimed.some((c) => start < c.end && end > c.start)) continue;
      if (LEXICON.has(words.slice(start, end).join(" "))) claimed.push({ start, end });
    }
  if (!claimed.length) return null;
  const head = claimed.sort((a, b) => b.end - a.end)[0];
  const terms = words.slice(head.start, head.end);
  const phrase = terms.join(" ");
  return { type: { phrase, terms, targets: LEXICON.get(phrase)! }, ...head };
}

const phraseType = (words: string[]) => claimType(words)?.type ?? null;

/** Whether these words name something made for a product (an accessory, a part), not the product. */
function isAddOn(words: string[]): boolean {
  if (words.some((w) => w === "pillowcase")) return true;
  const claim = claimType(words);
  if (!claim) return false;
  const family = claim.type.targets.map((t) => FAMILY[t.category]).find(Boolean);
  if (!family) return false;
  if (claim.type.terms.includes("notebook") && STATIONERY.has(words[claim.start - 1])) return true;
  // The two words after it, up to a size or a "with …" clause.
  for (const w of words.slice(claim.end, claim.end + 2)) {
    if (BREAK.has(w) || /\d/.test(w)) return false;
    if (family.has(w)) return true;
  }
  return false;
}

/** The part of a name before "for …", "with …" or a separator: what the thing is. */
const headSegment = (text: string) => text.split(/\s(?:for|with)\s|[,|(]|\s[-–—]\s/i)[0];

/** Every name the lexicon knows for this type ("laptop": "macbook", "notebook", "thinkpad" …). */
export function typeNames(type: ProductType): string[] {
  const within = (t: TypeTarget) => type.targets.some((x) => x.category === t.category && (!x.subs || Boolean(t.subs?.every((s) => x.subs!.includes(s)))));
  return [...LEXICON].filter(([, targets]) => targets.every(within)).map(([name]) => name);
}

export function resolveType(text: string): ProductType | null {
  return phraseType(tokens(headSegment(text))) ?? phraseType(tokens(text));
}

export type ParsedQuery = { normalized: string; terms: string[]; type: ProductType | null };

export function parseQuery(q: string): ParsedQuery {
  const words = tokens(q);
  const terms = [...new Set(words.filter((w) => w.length >= 2 && !STOP_WORDS.has(w)))].slice(0, MAX_TERMS);
  // "pillow cover" asks for the cover: no product type, so nothing is ranked down for being one.
  return { normalized: words.join(" "), terms, type: terms.length && !isAddOn(words) ? resolveType(q) : null };
}

export type ItemType = { category: string | null | undefined; sub?: string | null };

/**
 * The type of an item that carries no taxonomy filing (a feed product, a price drop): what its name
 * says it is, else the category its source states.
 */
export function inferTypes(rawName: string, categorySlug?: string | null, categoryText?: string | null, brand?: string | null): ItemType[] {
  const name = withoutBundle(rawName);
  const types = namedTypes(name, categorySlug, categoryText);
  // A bag or pouch is no computer, whatever its name mentions ("Laptop Caddy") or its source filed it under.
  return types.some((t) => t.category && COMPUTER_CATEGORIES.has(t.category)) && notAComputer(name, brand) ? [{ category: "carried-goods", sub: null }] : types;
}

/** An extra a device is sold with ("… Carry Bag Included", "Includes Sleeve"). */
const BUNDLED = /\b(?:includes?|including|comes with|bundled with|free)\s+(?:an?\s+)?(?:[\w-]+\s+){0,2}?(?:bag|sleeve|case|backpack|pouch)\b|\b(?:(?:free|carry(?:ing)?|laptop|padded|protective|travel)\s+)*(?:bag|sleeve|case|backpack|pouch)\s+included\b/gi;
const DEVICE = /\b(?:laptop|notebook|macbook|chromebook|thinkpad|ultrabook|tablet|ipad|iphone|smartphone|phone)\b/i;
/** The name without a bundled extra, when what is left still names the device. */
function withoutBundle(name: string): string {
  const rest = name.replace(BUNDLED, " ");
  return DEVICE.test(rest) ? rest : name;
}

/** A spec sheet names a laptop's own features last ("… Laptop 16GB 512GB SSD Webcam"): they are not what it is. */
const withoutFeatures = (name: string) => (/\b(?:laptop|notebook|vivobook|macbook)\b/i.test(name) && /\d\s?[gt]b\b/i.test(name) ? name.replace(/\b(?:backlit keyboard|webcam|fingerprint reader)\b.*$/i, "") : name);

function namedTypes(name: string, categorySlug?: string | null, categoryText?: string | null): ItemType[] {
  const head = headSegment(withoutFeatures(name)).replace(/\btouch ?screen\b/gi, " ");
  const words = tokens(head);
  if (isAddOn(words)) return ADD_ON;
  const named = phraseType(words);
  // "Cover for Backpack", "Stove for Backpacking": no product word of its own, only what it is for.
  if (!named && tokens(/\sfor\s(.*)$/i.exec(name)?.[1]).slice(0, 3).some((w) => LEXICON.has(w) || LEXICON.has(w.replace(/ing$/, "")))) return ADD_ON;
  const found = named ?? (categorySlug ? null : categoryText ? resolveType(categoryText) : null);
  if (found) return found.targets.flatMap((t) => (t.subs ? t.subs.map((s) => ({ category: t.category, sub: s })) : [{ category: t.category }]));
  // Only the category is known: it is not enough to call something a mattress (that target accepts "no subcategory").
  return categorySlug ? [{ category: categorySlug, sub: categorySlug === "mattresses" ? "" : null }] : [];
}

export type RankItem = {
  name: string;
  brand?: string | null;
  model?: string | null;
  title?: string | null;
  aliases?: string[];
  /** Further identifying text (a seller). */
  extra?: Array<string | null | undefined>;
  /** Verified attribute values only. */
  attributes?: string[];
  description?: string | null;
  types?: ItemType[];
};

/** `depth`: the weakest field a term needed (0 name, 1 verified attribute, 2 description). */
export type Match = { tier: 1 | 2 | 3 | 4 | 5 | 6; depth: 0 | 1 | 2; nameHits: number; related: boolean };

type TypeState = "match" | "other" | "unknown";

function typeState(type: ProductType, types: ItemType[]): TypeState {
  let other = false;
  for (const it of types) {
    if (!it.category) continue;
    const same = type.targets.filter((t) => t.category === it.category);
    if (same.some((t) => !t.subs || t.subs.includes(it.sub ?? null))) return "match";
    // A different category, or a different stated subcategory. No subcategory: unknown, not "other".
    if (!same.length || it.sub != null) other = true;
    else return "unknown";
  }
  return other ? "other" : "unknown";
}

const field = (parts: Array<string | null | undefined>) => parts.map(normaliseText).filter(Boolean);
/** Anywhere in a name, also across its spaces ("nordvpn" in "Nord VPN"). */
const inNames = (parts: string[], term: string) => parts.some((p) => p.includes(term) || (term.length >= 4 && p.replaceAll(" ", "").includes(term)));
/** At the start of a word: running text is not searched inside words. */
const inText = (parts: string[], term: string) => parts.some((p) => ` ${p}`.includes(` ${term}`));

/** How an item matches a query; null when some term matches nowhere. */
export function matchItem(q: ParsedQuery, item: RankItem): Match | null {
  if (!q.terms.length) return null;
  const product = field([item.name, ...(item.aliases ?? [])]);
  const brand = field([item.brand]);
  const names = [...product, ...brand, ...field([item.model, item.title, ...(item.extra ?? [])])];
  const attributes = field(item.attributes ?? []);
  const description = field([item.description]);
  const state = q.type ? typeState(q.type, item.types ?? []) : null;
  const exact = product.includes(q.normalized) || field([item.model]).includes(q.normalized);
  let needsDescription = false;
  let needsAttribute = false;
  let nameHits = 0;
  for (const t of q.terms) {
    const named = inNames(names, t);
    if (named) nameHits++;
    if (named || (state === "match" && q.type!.terms.includes(t))) continue;
    if (inText(attributes, t)) needsAttribute = true;
    else if (inText(description, t)) needsDescription = true;
    else if (!exact) return null;
  }
  const other = state === "other";
  const model = [...product, ...field([item.model])];
  // A query naming a type asks for that type first: brand and model words alone never outrank it.
  const brandAndModel =
    (!q.type || state === "match") &&
    q.terms.some((t) => inNames(brand, t)) &&
    q.terms.some((t) => !inNames(brand, t) && inNames(model, t)) &&
    q.terms.every((t) => inNames(brand, t) || inNames(model, t));
  const tier = exact ? 1 : brandAndModel ? 2 : state === "match" ? 3 : needsDescription ? 6 : needsAttribute && !other ? 4 : 5;
  return { tier, depth: needsDescription ? 2 : needsAttribute ? 1 : 0, nameHits, related: !exact && other && needsDescription };
}

/** Matching items, best first; equal matches keep the order they were given in. */
export function rankItems<T>(query: string | ParsedQuery, items: readonly T[], toItem: (t: T) => RankItem): { main: T[]; related: T[] } {
  const q = typeof query === "string" ? parseQuery(query) : query;
  const hits = items.flatMap((value) => {
    const m = matchItem(q, toItem(value));
    return m ? [{ value, m }] : [];
  });
  hits.sort((a, b) => a.m.tier - b.m.tier || a.m.depth - b.m.depth || b.m.nameHits - a.m.nameHits);
  return { main: hits.filter((h) => !h.m.related).map((h) => h.value), related: hits.filter((h) => h.m.related).map((h) => h.value) };
}

/** The first item of each key (call on ranked items, so the best one stays). */
export function dedupeBy<T>(items: readonly T[], key: (t: T) => string): T[] {
  const seen = new Set<string>();
  return items.filter((i) => {
    const k = key(i);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** The same product from the same seller, however it is spelled. */
export const nameSellerKey = (name: string, seller: string | null | undefined) => `${normaliseText(name)}|${(seller ?? "").trim().toLowerCase()}`;

/**
 * Price results (the price engine's and the site's own) in relevance order. Nothing is dropped except
 * repeats: the engine may answer a query with a product whose name does not repeat its words. When
 * the query names a product type, products of that type come first, then ones of unstated type, then
 * those that only carry the word ("Laptop Stand"), then other things.
 */
export function rankPriceHits<T extends { name: string; brand: string | null; seller: string; category: string | null }>(query: string, hits: readonly T[]): T[] {
  const q = parseQuery(query);
  const toItem = (h: T): RankItem => ({ name: h.name, brand: h.brand, extra: [h.seller], types: inferTypes(h.name, null, h.category, h.brand) });
  const ranked = rankItems(q, hits, toItem).main;
  const matched = new Set(ranked);
  const rest = hits.filter((h) => !matched.has(h));
  const ordered = [...ranked, ...rest];
  if (q.type) {
    const group = (h: T) => {
      const item = toItem(h);
      const state = typeState(q.type!, item.types ?? []);
      if (matched.has(h) && (state === "match" || matchItem(q, item)!.tier <= 2)) return 0;
      if (state === "unknown") return 1;
      return matched.has(h) ? 2 : 3;
    };
    ordered.sort((a, b) => group(a) - group(b));
  }
  return dedupeBy(ordered, (h) => nameSellerKey(h.name, h.seller));
}
