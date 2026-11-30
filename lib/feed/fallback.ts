import { runCommerceDiscover } from "@/lib/commerce/pipeline";
import { db } from "@/lib/db";
import { log } from "@/lib/log";
import { CATEGORY_BY_SLUG, misfiled } from "@/lib/taxonomy/definitions";
import { feedRow, type FeedRow } from "./products";

/**
 * Product feed fallback. The price API is the primary source of feed products. After
 * FAILURES_BEFORE_SWITCH daily runs in a row that bring no valid product, the feed switches to
 * Apify mode: the API is no longer called, one Apify commerce run is started (the existing engine,
 * its monthly budget and switches apply unchanged), and the products that engine scrapes (its
 * biweekly runs, untouched) are mirrored into feed_products every day. There is NO automatic way
 * back: Admin → Jobs → "product-feed-use-api" puts the feed back on the API.
 */

export const FAILURES_BEFORE_SWITCH = 3;
/** The feed runs weekly: a scheduled run less than this long after the last one is skipped (an Admin "Run now" is never blocked). */
export const MIN_DAYS_BETWEEN_RUNS = 6;
/** Apify data is refreshed every two weeks, so its products stay shown for a bit longer than that. */
export const APIFY_MAX_AGE_DAYS = 16;
const KEY = "product_feed_health";

export type FeedHealth = { mode: "API" | "APIFY"; lastRunAt: string | null; consecutiveFailures: number; lastError: string | null; lastSuccessAt: string | null; switchedAt: string | null };
const FRESH_HEALTH: FeedHealth = { mode: "API", lastRunAt: null, consecutiveFailures: 0, lastError: null, lastSuccessAt: null, switchedAt: null };

export async function getFeedHealth(): Promise<FeedHealth> {
  try {
    const row = await db.automationSetting.findUnique({ where: { key: KEY } });
    return row ? { ...FRESH_HEALTH, ...(JSON.parse(row.value) as Partial<FeedHealth>) } : { ...FRESH_HEALTH };
  } catch {
    return { ...FRESH_HEALTH };
  }
}

async function saveHealth(h: FeedHealth, by: string) {
  await db.automationSetting.upsert({ where: { key: KEY }, create: { key: KEY, value: JSON.stringify(h), updatedBy: by }, update: { value: JSON.stringify(h), updatedBy: by } });
}

/** Back on the API (the only way out of Apify mode). */
export async function switchFeedBackToApi(trigger: string) {
  await saveHealth({ ...FRESH_HEALTH, lastSuccessAt: (await getFeedHealth()).lastSuccessAt }, trigger);
  return { status: "OK", mode: "API" as const };
}

/** Records one API run. Returns true when this failure is the one that switches the feed to Apify mode. */
export async function recordApiRun(ok: boolean, error: string | null, trigger: string): Promise<{ switched: boolean; failures: number }> {
  const h = { ...(await getFeedHealth()), lastRunAt: new Date().toISOString() };
  if (ok) {
    await saveHealth({ ...h, consecutiveFailures: 0, lastError: null, lastSuccessAt: new Date().toISOString() }, trigger);
    return { switched: false, failures: 0 };
  }
  const failures = h.consecutiveFailures + 1;
  const switched = failures >= FAILURES_BEFORE_SWITCH;
  await saveHealth({ ...h, consecutiveFailures: failures, lastError: error?.slice(0, 300) ?? null, ...(switched ? { mode: "APIFY", switchedAt: new Date().toISOString() } : {}) }, trigger);
  if (switched) log.warn("product feed switched to Apify mode", { failures, error });
  return { switched, failures };
}

/** The one Apify run on switching, through the existing commerce engine (its budget and switches apply). Never throws. */
export async function startApifyFallback(trigger: string): Promise<{ status: string; reason?: string; started?: number }> {
  try {
    const r = await runCommerceDiscover(`feed-fallback:${trigger}`);
    return { status: r.status, reason: r.reason, started: r.started };
  } catch (error) {
    return { status: "FAILED", reason: String(error).slice(0, 200) };
  }
}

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
