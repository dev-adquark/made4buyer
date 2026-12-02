import { db } from "@/lib/db";
import { CATEGORY_BY_SLUG, misfiled } from "@/lib/taxonomy/definitions";
import { feedRow, type FeedRow } from "./products";

/**
 * Mirrors the Apify commerce engine's products into feed_products (database only; no price API call).
 */

/** Apify data is refreshed every two weeks, so its products stay shown for a bit longer than that. */
export const APIFY_MAX_AGE_DAYS = 16;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => Boolean(v) && typeof v === "object" && !Array.isArray(v);

function firstImage(data: unknown): string | null {
  if (!isObj(data)) return null;
  for (const list of [data.productImages, data.images]) {
    for (const i of Array.isArray(list) ? list : []) if (isObj(i) && typeof i.src === "string" && i.src.startsWith("https://")) return i.src;
  }
  return null;
}

/**
 * Mirrors the products the Apify commerce engine scraped (fresh offers on official brand pages)
 * into feed_products. Same rules as the API feed: a product photo, a positive price in a real
 * currency and a public https link are required, and the time shown is the engine's own check time.
 * A product whose site category cannot be told (no matched product, no category of its own, a
 * brand that sells in several categories) is skipped, never guessed.
 */
export async function mirrorApifyProducts(now = Date.now()): Promise<{ considered: number; mirrored: number; skipped: number }> {
  const since = new Date(now - APIFY_MAX_AGE_DAYS * 86_400_000);
  const offers = await db.commerceOffer.findMany({
    where: { status: { in: ["FRESH", "STALE"] }, observedAt: { gte: since }, price: { not: null }, currency: { not: null }, linkStatus: { notIn: ["BROKEN", "OFF_SITE", "UNREACHABLE"] }, product: { brand: { enabled: true } } },
    include: { product: { include: { brand: true } } },
    orderBy: { observedAt: "desc" },
    take: 1500,
  });
  const entityIds = [...new Set(offers.flatMap((o) => (o.product.productEntityId ? [o.product.productEntityId] : [])))];
  const entities = new Map((await db.productEntity.findMany({ where: { id: { in: entityIds } }, select: { id: true, categorySlug: true } })).map((e) => [e.id, e.categorySlug]));
  const rows: FeedRow[] = [];
  const seen = new Set<string>();
  for (const o of offers) {
    const p = o.product;
    const slugOf = (v: string | null | undefined) => (v && CATEGORY_BY_SLUG.has(v) ? v : null);
    const slug = slugOf(p.productEntityId ? entities.get(p.productEntityId) : null) ?? slugOf(p.category?.toLowerCase().replace(/[^a-z0-9]+/g, "-")) ?? (p.brand && p.brand.categories.length === 1 ? slugOf(p.brand.categories[0]) : null);
    // A brand's only category never files its bag as a computer.
    if (!slug || misfiled(slug, p.name, p.brand?.name)) continue;
    const raw = { id: p.id, store: p.brand?.name ?? o.seller, market: p.brand?.market ?? "US", title: p.name, brand: p.brand?.name ?? null, price: o.price, listPrice: o.listPrice, currency: o.currency, url: o.destinationUrl, image: firstImage(p.data), availability: o.availability };
    const row = feedRow(raw, now, APIFY_MAX_AGE_DAYS * 86_400_000, { lastSeen: o.observedAt.toISOString(), categorySlug: slug });
    if (!row) continue;
    const key = `apify:${row.externalKey}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push({ ...row, externalKey: key });
  }
  for (let i = 0; i < rows.length; i += 100) {
    await db.$transaction(rows.slice(i, i + 100).map((r) => db.feedProduct.upsert({ where: { externalKey: r.externalKey }, create: { ...r, source: "APIFY" }, update: { ...r, source: "APIFY", externalKey: undefined } })));
  }
  return { considered: offers.length, mirrored: rows.length, skipped: offers.length - rows.length };
}
