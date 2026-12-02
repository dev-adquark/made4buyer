import { readFileSync } from "node:fs";
import path from "node:path";
import { cache } from "react";
import brandsSeed from "@/data/commerce/brands.seed.json";
import { db } from "@/lib/db";
import { autoRows, AUTO_PREFIX, mergeComparisonRows, verifiedMakers } from "@/lib/images/comparison-auto";
import { COMPARISON_IMAGES_FILE, parseComparisonImages, stateFor, stateKey, STATE_PREFIX, type ComparisonImageRow, type VerifiedMakers } from "@/lib/images/comparison-images";
import { log } from "@/lib/log";
import { browserSafeUrl } from "@/lib/pipeline/images";
import { registrableDomain } from "@/lib/products/page-extract";

/** One compared tool as shown: its official image (null: a plain tile with its name) and who it is credited to. */
export type ComparisonTile = { name: string; brand: string; url: string | null };

export function comparisonImageRows(verified?: VerifiedMakers): ComparisonImageRow[] {
  let text: string;
  try {
    text = readFileSync(path.join(process.cwd(), COMPARISON_IMAGES_FILE), "utf8");
  } catch {
    return [];
  }
  const { rows, problems } = parseComparisonImages(text, verified);
  if (problems.length) log.warn("comparison image rows refused", { stage: "IMAGE_ENRICHMENT", problems: problems.slice(0, 12) });
  return rows;
}

const seedBrands: ReadonlyArray<{ name: string; officialDomain: string }> = brandsSeed;

/**
 * The brand credited for a row: the registry brand of the maker's domain when there is exactly one,
 * else the tool's own name. A file from a project's repository is the project's, not the code host's.
 */
export function creditBrand(row: Pick<ComparisonImageRow, "tool" | "domain" | "image">): string {
  if (row.image?.startsWith("https://raw.githubusercontent.com/")) return row.tool;
  const named = seedBrands.filter((b) => registrableDomain(b.officialDomain.toLowerCase()) === row.domain);
  return named.length === 1 ? named[0].name : row.tool;
}

/**
 * Tiles per comparison slug, from the file's rows and the weekly check's decisions. A comparison with
 * no verified image at all is absent: it keeps its stored image.
 */
export function comparisonTileSets(rows: ComparisonImageRow[], states: ReadonlyMap<string, string>): Map<string, ComparisonTile[]> {
  const sets = new Map<string, ComparisonTile[]>();
  for (const row of rows) {
    const state = stateFor(row, states.get(stateKey(row)));
    const url = state ? state.image : row.image;
    sets.set(row.slug, [...(sets.get(row.slug) ?? []), { name: row.tool, brand: creditBrand(row), url: url ? browserSafeUrl(url) : null }]);
  }
  for (const [slug, tiles] of sets) if (!tiles.some((t) => t.url)) sets.delete(slug);
  return sets;
}

/** The hand-made file's rows plus the automatic rows of every other comparison (hand rows win), from the stored settings. */
export function comparisonRowsFrom(stored: ReadonlyMap<string, string>): ComparisonImageRow[] {
  const auto = autoRows(stored);
  return mergeComparisonRows(comparisonImageRows(verifiedMakers(auto)), auto);
}

/** The stored settings rows the tiles and links read: one query per request. An unreadable store leaves the file's own rows. */
const storedValues = cache(async (): Promise<Map<string, string>> => {
  const stored = await db.automationSetting
    .findMany({ where: { OR: [{ key: { startsWith: STATE_PREFIX } }, { key: { startsWith: AUTO_PREFIX } }] }, select: { key: true, value: true } })
    .catch((error: unknown) => {
      log.warn("comparison image states unreadable", { stage: "IMAGE_ENRICHMENT", error: String(error).slice(0, 200) });
      return [];
    });
  return new Map(stored.map((s) => [s.key, s.value]));
});

/** The merged rows (hand-made file + automatic) of every comparison, with each tool's verified official page. */
export const comparisonRows = cache(async (): Promise<ComparisonImageRow[]> => comparisonRowsFrom(await storedValues()));

/** One file read and one query per request. An unreadable store leaves the file's own images. */
export const comparisonImages = cache(async (): Promise<Map<string, ComparisonTile[]>> => {
  const values = await storedValues();
  const rows = await comparisonRows();
  if (!rows.length) return new Map();
  return comparisonTileSets(rows, values);
});

/** "Image: A, B": the credit of the tiles that show an image. */
export const comparisonCredit = (tiles: ComparisonTile[]) => `Image: ${[...new Set(tiles.flatMap((t) => (t.url ? [t.brand] : [])))].join(", ")}`;
