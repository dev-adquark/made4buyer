import type { ContentKind, Prisma } from "@prisma/client";
import { cache } from "react";
import { db } from "@/lib/db";

/**
 * The one public classification of published content. A round-up ("9 Best Carry-On Luggage …")
 * stored as a REVIEW is an article (guide) on every public surface. Nothing stored changes: rows are
 * read through `asShown`, and database filters by kind go through `kindsWhere`, so lists, counts and
 * labels always agree.
 */

const COUNT = "(?:\\d{1,3}|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty)";
/** "9 Best …", "The 7 best …", "Our 10 Best …": a counted list, whatever else the headline says. */
const COUNTED_BEST = new RegExp(`^(?:(?:the|our)\\s+)?${COUNT}\\s+(?:of\\s+the\\s+)?(?:very\\s+)?best\\b`, "i");
/** "Top 10 …". */
const COUNTED_TOP = new RegExp(`^(?:the\\s+)?top\\s+${COUNT}\\s`, "i");
/** "Best …" / "The best …" without a number; "Best Buy", "Best Made" and "Best Choice Products" are names. */
const OPENS_WITH_BEST = /^(?:(?:the|our)\s+)?best\s+(?!buy\b|made\b|choice products\b)\S/i;
/** An uncounted "Best …" headline is one product's review when it says so ("… review", "Best Pixel yet"). */
const ONE_PRODUCT = /\breview\b|\byet\b/i;

const TESTED = "(?:tested|reviewed|compared|tried|ranked)";
const BY_US = `^(?:we|i)(?:['’]ve|\\s+have)?\\s+${TESTED}\\s+`;
const ROUNDUPS = [
  // "We tested 12 carry-on backpacks" (not "… tested 12 days").
  new RegExp(`${BY_US}(?:(?:over|more than)\\s+)?${COUNT}\\s+(?!(?:minutes?|hours?|days?|nights?|weeks?|months?|years?|times|miles)\\b)`, "i"),
  // "I tested the best-selling suitcases".
  new RegExp(`${BY_US}(?:all\\s+)?(?:the\\s+)?(?:best|top)\\b[^:]*[a-rt-z]s$`, "i"),
  // "12 carry-on backpacks, tested and ranked".
  new RegExp(`^${COUNT}\\s+[^:]*?(?:,\\s*(?:all\\s+)?${TESTED}\\b|\\b(?:tested and ranked|ranked and tested)\\b)`, "i"),
  // "Our favorite travel backpacks of 2026": several, so a plural.
  new RegExp(`^(?:our|my)\\s+(?:${COUNT}\\s+)?favou?rite\\s+[^:,]*?[a-rt-z]s(?=$|\\s+(?:of|for|in|under)\\b|\\s*[:,(])`, "i"),
];

export function isListicleTitle(title: string): boolean {
  const t = title.trim();
  return COUNTED_BEST.test(t) || COUNTED_TOP.test(t) || (!ONE_PRODUCT.test(t) && (OPENS_WITH_BEST.test(t) || ROUNDUPS.some((re) => re.test(t))));
}

type Kinded = { kind: string; canonicalTitle: string };

/** The kind a stored row is publicly. */
export function shownKind<K extends string>(row: { kind: K; canonicalTitle: string }): K | "BUYING_GUIDE" {
  return row.kind === "REVIEW" && isListicleTitle(row.canonicalTitle) ? "BUYING_GUIDE" : row.kind;
}

/** A stored row as the public reads it. */
export function asShown<T extends Kinded>(row: T): T {
  const kind = shownKind(row);
  return kind === row.kind ? row : { ...row, kind };
}

/** Published rows stored as REVIEW that are publicly guides. */
const listicleIds = cache(async (): Promise<string[]> => {
  const rows = await db.normalizedReview.findMany({
    // A superset of what isListicleTitle accepts; the function decides.
    where: { status: "PUBLISHED", kind: "REVIEW", OR: ["best", "top", "tested", "reviewed", "compared", "tried", "ranked", "favorite", "favourite"].map((word) => ({ canonicalTitle: { contains: word, mode: "insensitive" as const } })) },
    select: { id: true, canonicalTitle: true },
  });
  return rows.filter((r) => isListicleTitle(r.canonicalTitle)).map((r) => r.id);
});

/**
 * Published rows whose public kind is one of `kinds`. Combine it through `AND: [...]`, never by
 * spreading: it may use `AND` or `OR` itself.
 */
export async function kindsWhere(kinds: readonly ContentKind[]): Promise<Prisma.NormalizedReviewWhereInput> {
  const stored: Prisma.NormalizedReviewWhereInput = { kind: { in: [...kinds] } };
  const reviews = kinds.includes("REVIEW");
  // Both or neither: a listicle is in or out under its stored kind and its public one alike.
  if (reviews === kinds.includes("BUYING_GUIDE")) return stored;
  const ids = await listicleIds();
  if (!ids.length) return stored;
  return reviews ? { AND: [stored, { id: { notIn: ids } }] } : { OR: [stored, { id: { in: ids } }] };
}
