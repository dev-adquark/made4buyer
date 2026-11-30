import { CATEGORIES, COMPUTER_CATEGORIES, INTENTS, PLATFORMS, PRICE_TIERS, addOnHeadline, misfiled, platformAllowed, stripPlatformNoise, affirmedUse, carriedByText, withoutExtras, type CategoryDef, type Signal, USAGE_INTENTS, usageAllowed, wrongSystem } from "./definitions";

/**
 * Deterministic taxonomy classifier. Same input → same output, no randomness, no network.
 * Each field is weighted; confidence combines absolute evidence strength with the margin
 * over the runner-up so ambiguous items fall below the auto-accept threshold and go to QA.
 */

export type ClassificationInput = {
  title: string;
  productName: string;
  brand?: string | null;
  summary: string;
  body: string;
  sourceCategory?: string | null;
  sourceTags?: string[];
  /** The platform the source itself stated, if any. */
  sourcePlatform?: string | null;
  deviceType?: string | null;
  price?: number | null;
  /** The category already stored: kept when nothing here is evidence for or against it. */
  currentCategory?: string | null;
};

export type TagDecision = {
  slug: string;
  confidence: number;
  reason: string;
  source: "RULES" | "SOURCE_FIELD";
};

export type Classification = {
  category?: TagDecision & { runnerUp?: { slug: string; score: number } };
  subcategory?: TagDecision;
  intents: TagDecision[];
  platforms: TagDecision[];
  priceTier?: TagDecision;
  scores: Record<string, number>;
  /** No category was found, and the stored one stands. */
  kept?: string;
};

const FIELD_WEIGHTS = { productName: 4, title: 3, deviceType: 3, sourceCategory: 3, summary: 1.5, body: 0.5 } as const;
type Field = keyof typeof FIELD_WEIGHTS;
const BODY_OCCURRENCE_CAP = 3;
const SOURCE_ALIAS_BONUS = 8;

const regexCache = new Map<string, RegExp>();
/** Signal words whose plural form is a different word or a different thing, so only the exact form counts. */
const NO_PLURAL = new Set(["anc", "aws", "canva", "claude", "cooler", "cursor", "deco", "echo", "envy x360", "gan", "legion", "matter", "notion", "odyssey", "pixel", "prompt", "ring", "slack", "spectre", "xps", "zed"]);

function patternRegex(pattern: string, plural = false): RegExp {
  const suffix = !plural || NO_PLURAL.has(pattern) || !/[a-z]$/.test(pattern) || /[^s]s$/.test(pattern) ? "" : /(?:s|x|ch|sh)$/.test(pattern) ? "(?:es)?" : "s?";
  const key = `${pattern}|${suffix}`;
  let re = regexCache.get(key);
  if (!re) {
    const escaped = pattern.toLowerCase().replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
    const start = /^[a-z0-9]/.test(pattern) ? "(?<![a-z0-9])" : "";
    const end = /[a-z0-9]$/.test(pattern) ? "(?![a-z0-9])" : "";
    re = new RegExp(start + escaped + suffix + end, "g");
    regexCache.set(key, re);
  }
  re.lastIndex = 0;
  return re;
}

function occurrences(text: string, pattern: string, plural: boolean): number {
  if (!text) return 0;
  return text.match(patternRegex(pattern, plural))?.length ?? 0;
}

type Contribution = { field: Field; pattern: string; points: number };

/** `plural`: a category's words also match in the plural ("Laptops", "Pillows"). */
function scoreSignals(signals: Signal[], fields: Partial<Record<Field, string>>, fieldSet: Field[], plural = false): { score: number; contributions: Contribution[] } {
  let score = 0;
  const contributions: Contribution[] = [];
  for (const [pattern, weight] of signals) {
    // A list naming both forms ("headphone", "headphones") never counts one word twice.
    const both = signals.some(([other]) => other === `${pattern}s` || other === `${pattern}es`);
    for (const field of fieldSet) {
      const text = fields[field];
      if (!text) continue;
      const count = occurrences(text, pattern, plural && !both);
      if (!count) continue;
      const hits = field === "body" ? Math.min(count, BODY_OCCURRENCE_CAP) : 1;
      const points = weight * FIELD_WEIGHTS[field] * hits;
      score += points;
      contributions.push({ field, pattern, points });
    }
  }
  return { score, contributions };
}

/**
 * The subcategory a product's own name (else headline) states, by the rules above: one clear
 * winner or null. For rows stored without one, until reclassify files them.
 */
export function headlineSubcategory(category: string, productName: string, title: string): string | null {
  const def = CATEGORIES.find((c) => c.slug === category);
  for (const text of [productName, title]) {
    const [best, next] = (def?.subcategories ?? [])
      .map((s) => ({ slug: s.slug, score: scoreSignals(s.signals, { productName: text.toLowerCase() }, ["productName"], true).score }))
      .filter((s) => s.score > 0)
      .sort((a, b) => b.score - a.score);
    if (best) return next && next.score === best.score ? null : best.slug;
  }
  return null;
}

function describe(contributions: Contribution[], limit = 4): string {
  return [...contributions]
    .sort((a, b) => b.points - a.points || a.pattern.localeCompare(b.pattern))
    .slice(0, limit)
    .map((c) => `${c.field}:"${c.pattern}"(+${round(c.points)})`)
    .join(", ");
}

function round(n: number, digits = 2): number {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

export function confidenceFromScores(top: number, second: number, strengthDivisor: number): number {
  if (top <= 0) return 0;
  const strength = Math.min(1, top / strengthDivisor);
  const margin = second > 0 ? Math.max(0, (top - second) / top) : 1;
  return round(Math.min(0.99, Math.max(0, 0.2 + 0.45 * strength + 0.35 * margin)));
}

function lowerFields(input: ClassificationInput): Partial<Record<Field, string>> {
  const tags = (input.sourceTags ?? []).join(" ");
  return {
    productName: input.productName.toLowerCase(),
    title: input.title.toLowerCase(),
    deviceType: (input.deviceType ?? "").toLowerCase(),
    sourceCategory: [input.sourceCategory ?? "", tags].join(" ").toLowerCase(),
    summary: input.summary.toLowerCase(),
    body: input.body.toLowerCase(),
  };
}

function aliasMatch(def: CategoryDef, input: ClassificationInput): string | undefined {
  const values = [input.sourceCategory ?? "", ...(input.sourceTags ?? [])].map((v) => v.trim().toLowerCase()).filter(Boolean);
  return values.find((v) => v === def.slug || v === def.name.toLowerCase() || def.aliases.includes(v));
}

/** Positive evidence that a stored category is wrong: carried goods or an add-on filed as a device. */
function contradicted(slug: string, input: ClassificationInput): boolean {
  if (!COMPUTER_CATEGORIES.has(slug)) return false;
  if (misfiled(slug, input.productName, input.brand) || carriedByText(input.title, input.summary) || addOnHeadline(`${input.productName}\n${input.title}`)) return true;
  const negative = CATEGORIES.find((c) => c.slug === slug)?.negativeSignals ?? [];
  return scoreSignals(negative, namingFields(lowerFields(input)), ["productName", "title"], true).score > 0;
}

/** Name and headline as the negative signals read them: a bundled extra says nothing about the item. */
const namingFields = (fields: Partial<Record<Field, string>>) => ({ productName: withoutExtras(fields.productName ?? ""), title: withoutExtras(fields.title ?? "") });

export function classify(input: ClassificationInput): Classification {
  const fields = lowerFields(input);
  const allFields: Field[] = ["productName", "title", "deviceType", "sourceCategory", "summary", "body"];
  const scores: Record<string, number> = {};
  const detail = new Map<string, { contributions: Contribution[]; alias?: string }>();

  for (const def of CATEGORIES) {
    const { score, contributions } = scoreSignals(def.signals, fields, allFields, true);
    // A physical product's category comes from what names it (headline, source fields), or a summary
    // naming two different things of that category (a roundup). Body words alone never decide it
    // ("fits a laptop" does not make a bag one). Software needs at least its headline or summary.
    const summarised = new Set(contributions.filter((c) => c.field === "summary").map((c) => c.pattern)).size >= 2;
    const named = contributions.some((c) => c.field !== "body" && (def.software || c.field !== "summary"));
    let total = named || summarised || aliasMatch(def, input) ? score : 0;
    // A bag, pouch or tumbler is never a computer or phone, whatever a source filed it under.
    // Neither is an add-on for one ("a thermal camera attachment for smartphones").
    const ruledOut = misfiled(def.slug, input.productName, input.brand) || (COMPUTER_CATEGORIES.has(def.slug) && (addOnHeadline(`${input.productName}\n${input.title}`) || carriedByText(input.title, input.summary)));
    if (ruledOut) total = 0;
    const negative = def.negativeSignals ? scoreSignals(def.negativeSignals, namingFields(fields), ["productName", "title"], true) : undefined;
    if (negative?.score) total -= negative.score;
    const alias = aliasMatch(def, input);
    if (alias && !ruledOut) total += SOURCE_ALIAS_BONUS * FIELD_WEIGHTS.sourceCategory;
    scores[def.slug] = round(Math.max(0, total));
    detail.set(def.slug, { contributions, alias });
  }

  const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const [topSlug, topScore] = ranked[0];
  const [secondSlug, secondScore] = ranked[1] ?? ["", 0];
  const result: Classification = { intents: [], platforms: [], scores };

  if (topScore > 0) {
    const d = detail.get(topSlug)!;
    const confidence = confidenceFromScores(topScore, secondScore, 40);
    const reasonParts = [d.alias ? `source category "${d.alias}"` : "", describe(d.contributions)].filter(Boolean);
    result.category = {
      slug: topSlug,
      confidence,
      reason: `score ${topScore}${secondScore ? ` vs ${secondSlug} ${secondScore}` : ""}; ${reasonParts.join("; ")}`,
      source: d.alias ? "SOURCE_FIELD" : "RULES",
      runnerUp: secondScore > 0 ? { slug: secondSlug, score: secondScore } : undefined,
    };

    const def = CATEGORIES.find((c) => c.slug === topSlug)!;
    const subFields: Field[] = ["productName", "title", "summary", "body"];
    const subRanked = def.subcategories
      .map((s) => ({ s, ...scoreSignals(s.signals, fields, subFields, true) }))
      // What the name or headline says wins over words elsewhere ("detachable pouch").
      .map((x) => ({ ...x, named: x.contributions.reduce((n, c) => n + (c.field === "productName" || c.field === "title" ? c.points : 0), 0) }))
      .sort((a, b) => b.named - a.named || b.score - a.score || a.s.slug.localeCompare(b.s.slug));
    const bestSub = subRanked[0];
    if (bestSub && bestSub.score >= 10) {
      result.subcategory = {
        slug: bestSub.s.slug,
        confidence: confidenceFromScores(bestSub.score, subRanked[1]?.score ?? 0, 30),
        reason: `score ${round(bestSub.score)}; ${describe(bestSub.contributions)}`,
        source: "RULES",
      };
    }

    const priceTier = decidePriceTier(def, input.price ?? null, fields);
    if (priceTier) result.priceTier = priceTier;
  }

  const multiFields: Field[] = ["productName", "title", "summary", "body"];
  if (!result.category && input.currentCategory && !contradicted(input.currentCategory, input)) result.kept = input.currentCategory;
  const filedAs = result.category?.slug ?? result.kept;
  const affirmed = Object.fromEntries(multiFields.map((f) => [f, affirmedUse(fields[f] ?? "")]));
  for (const intent of INTENTS) {
    const usage = USAGE_INTENTS.has(intent.slug);
    const { score, contributions } = scoreSignals(intent.signals, usage ? affirmed : fields, multiFields);
    // A use ("Gaming") is what the headline or summary says the item is for; a passing body mention is not.
    if (score >= 6 && (!usage || (filedAs && usageAllowed(filedAs) && contributions.some((c) => c.field !== "body")))) {
      result.intents.push({ slug: intent.slug, confidence: round(Math.min(0.95, 0.4 + score / 40)), reason: describe(contributions, 3), source: "RULES" });
    }
  }
  // Platforms come from the headline and the source's own fields only (never summary or body
  // wording), and only where the category can carry one.
  const platformFields: Partial<Record<Field, string>> = {
    productName: stripPlatformNoise(fields.productName ?? ""),
    title: stripPlatformNoise(fields.title ?? ""),
    sourceCategory: stripPlatformNoise(`${fields.sourceCategory ?? ""} ${(input.sourcePlatform ?? "").toLowerCase()}`),
  };
  for (const platform of PLATFORMS) {
    if (!platformAllowed(filedAs, platform.slug) || wrongSystem(filedAs, platform.slug, input.productName)) continue;
    const { score, contributions } = scoreSignals(platform.signals, platformFields, ["productName", "title", "sourceCategory"]);
    if (score >= 6) {
      result.platforms.push({ slug: platform.slug, confidence: round(Math.min(0.95, 0.4 + score / 40)), reason: describe(contributions, 3), source: "RULES" });
    }
  }
  result.intents.sort((a, b) => b.confidence - a.confidence || a.slug.localeCompare(b.slug));
  result.platforms.sort((a, b) => b.confidence - a.confidence || a.slug.localeCompare(b.slug));
  return result;
}

function decidePriceTier(def: CategoryDef, price: number | null, fields: Partial<Record<Field, string>>): TagDecision | undefined {
  if (price !== null && Number.isFinite(price) && price >= 0) {
    if (def.software) {
      if (price === 0) return { slug: "free", confidence: 0.9, reason: "extracted price is 0", source: "RULES" };
    } else if (def.priceBands) {
      const [budgetMax, midMax] = def.priceBands;
      const slug = price <= budgetMax ? "budget" : price <= midMax ? "mid-range" : "premium";
      return { slug, confidence: 0.9, reason: `extracted price ${price} vs ${def.slug} bands ≤${budgetMax} / ≤${midMax}`, source: "RULES" };
    }
  }
  const candidates = PRICE_TIERS.filter((t) => (def.software ? true : t.slug !== "free" && t.slug !== "subscription"))
    .map((t) => ({ t, ...scoreSignals(t.signals, fields, ["productName", "title", "summary"]) }))
    .filter((c) => c.score >= 6)
    .sort((a, b) => b.score - a.score || a.t.slug.localeCompare(b.t.slug));
  if (!candidates.length) return undefined;
  return { slug: candidates[0].t.slug, confidence: 0.6, reason: `keyword evidence: ${describe(candidates[0].contributions, 2)}`, source: "RULES" };
}
