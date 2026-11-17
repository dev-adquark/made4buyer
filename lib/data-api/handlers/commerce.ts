import type { Prisma } from "@prisma/client";
import { config } from "@/lib/config";
import { db } from "@/lib/db";
import { freshOfferCountsByBrand, savedDeals } from "../commerce-deals";
import { ApiError, type RouteDef } from "../types";
import { iso, paging, slugParam, textParam } from "../util";

const DAY_MS = 86_400_000;
/** Stored products mirrored from the second feed stay visible for this many days (same window as the site). */
const MIRRORED_MAX_AGE_DAYS = 16;

const words = (q: string | undefined) => (q ?? "").toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 2).slice(0, 6);
const meta = (page: number, pageSize: number, total: number) => ({ page, pageSize, total });

/** Same visibility window the site uses for stored feed products. */
function feedVisibleWhere(now = Date.now()): Prisma.FeedProductWhereInput {
  const since = (d: number) => new Date(now - d * DAY_MS);
  return { OR: [{ source: "API", lastSeenAt: { gte: since(config.productFeed.maxAgeDays()) } }, { source: "APIFY", lastSeenAt: { gte: since(MIRRORED_MAX_AGE_DAYS) } }] };
}

const str = (v: unknown, max = 500): string | null => (typeof v === "string" && v.trim() ? v.slice(0, max) : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const httpsUrl = (v: unknown): string | null => {
  const s = str(v, 2000);
  if (!s) return null;
  try {
    const u = new URL(s);
    return u.protocol === "https:" && !u.username && !u.password ? u.toString() : null;
  } catch {
    return null;
  }
};

/** One saved search hit, reduced to its public fields; anything malformed is dropped. */
function cleanHit(raw: unknown) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const h = raw as Record<string, unknown>;
  const name = str(h.name, 300);
  const price = num(h.price);
  const url = httpsUrl(h.url);
  if (!name || price === null || !url) return null;
  return {
    name,
    brand: str(h.brand, 120),
    seller: str(h.seller, 120),
    price,
    priceText: str(h.priceText, 40),
    currency: str(h.currency, 8),
    listPrice: num(h.listPrice),
    availability: str(h.availability, 60),
    url,
    image: httpsUrl(h.image),
    category: str(h.category, 120),
    checkedAt: str(h.checkedAt, 40),
  };
}

export const commerceRoutes: RouteDef[] = [
  {
    path: "/feed-products",
    description: "Stored products with a photo, as listed on the site's Products page (newest check first). Prices as saved.",
    query: ["category (category slug)", "q (every word must be in the title or brand)", "page", "pageSize (max 100)"],
    handler: async ({ query }) => {
      const category = slugParam(query.get("category"), "category");
      const q = textParam(query.get("q"));
      const { page, pageSize, skip, take } = paging(query);
      const where: Prisma.FeedProductWhereInput = {
        AND: [
          feedVisibleWhere(),
          { image: { not: null } },
          ...(category ? [{ categorySlug: category }] : []),
          ...words(q).map((w) => ({ OR: [{ title: { contains: w, mode: "insensitive" as const } }, { brand: { contains: w, mode: "insensitive" as const } }] })),
        ],
      };
      const [total, rows] = await Promise.all([
        db.feedProduct.count({ where }),
        db.feedProduct.findMany({
          where,
          orderBy: [{ lastSeenAt: "desc" }, { id: "asc" }],
          skip,
          take,
          select: { title: true, brand: true, store: true, price: true, listPrice: true, currency: true, rating: true, reviews: true, image: true, category: true, categorySlug: true, inStock: true, url: true, lastSeenAt: true, firstSeenAt: true },
        }),
      ]);
      return { data: rows.map((r) => ({ ...r, lastSeenAt: iso(r.lastSeenAt), firstSeenAt: iso(r.firstSeenAt) })), meta: meta(page, pageSize, total) };
    },
  },
  {
    path: "/deals",
    description: "Verified price drops and recently verified current prices, exactly as the /deals page shows them (prices read within the last 48 hours only).",
    query: ["kind (drops|prices)", "category (category slug)", "brand (brand slug)", "page", "pageSize (max 100)"],
    handler: async ({ query }) => {
      const kind = query.get("kind");
      if (kind && kind !== "drops" && kind !== "prices") throw new ApiError(400, "bad_parameter", "kind must be drops or prices");
      const category = slugParam(query.get("category"), "category");
      const brand = slugParam(query.get("brand"), "brand");
      const { page, pageSize, skip, take } = paging(query);
      const rows = (await savedDeals()).filter((d) => (!kind || d.kind === (kind === "drops" ? "drop" : "price")) && (!category || d.categories.includes(category)) && (!brand || d.brandSlug === brand));
      return { data: rows.slice(skip, skip + take), meta: meta(page, pageSize, rows.length) };
    },
  },
  {
    path: "/deals/brands",
    description: "Brands with saved deals, with the number of price drops and current prices for each.",
    query: ["category (category slug)", "page", "pageSize (max 100)"],
    handler: async ({ query }) => {
      const category = slugParam(query.get("category"), "category");
      const { page, pageSize, skip, take } = paging(query, { pageSize: 50, max: 100 });
      const map = new Map<string, { brandSlug: string; brandName: string | null; drops: number; prices: number }>();
      for (const d of await savedDeals()) {
        if (!d.brandSlug || (category && !d.categories.includes(category))) continue;
        const e = map.get(d.brandSlug) ?? { brandSlug: d.brandSlug, brandName: d.brandName, drops: 0, prices: 0 };
        if (d.kind === "drop") e.drops++;
        else e.prices++;
        map.set(d.brandSlug, e);
      }
      const rows = [...map.values()].map((e) => ({ ...e, total: e.drops + e.prices })).sort((a, b) => b.total - a.total || a.brandSlug.localeCompare(b.brandSlug));
      return { data: rows.slice(skip, skip + take), meta: meta(page, pageSize, rows.length) };
    },
  },
  {
    path: "/deals/categories",
    description: "Categories with saved deals, with the number of price drops and current prices for each (a deal counts in its brand's categories).",
    query: ["page", "pageSize (max 100)"],
    handler: async ({ query }) => {
      const { page, pageSize, skip, take } = paging(query, { pageSize: 50, max: 100 });
      const map = new Map<string, { categorySlug: string; drops: number; prices: number }>();
      for (const d of await savedDeals()) {
        for (const c of new Set(d.categories)) {
          const e = map.get(c) ?? { categorySlug: c, drops: 0, prices: 0 };
          if (d.kind === "drop") e.drops++;
          else e.prices++;
          map.set(c, e);
        }
      }
      const rows = [...map.values()].map((e) => ({ ...e, total: e.drops + e.prices })).sort((a, b) => b.total - a.total || a.categorySlug.localeCompare(b.categorySlug));
      return { data: rows.slice(skip, skip + take), meta: meta(page, pageSize, rows.length) };
    },
  },
  {
    path: "/price-answers",
    description: "Answers of the live price search that were saved earlier (newest first). Never triggers a new search.",
    query: ["q (text contained in the saved search)", "page", "pageSize (max 50)"],
    handler: async ({ query }) => {
      const q = textParam(query.get("q"));
      const { page, pageSize, skip, take } = paging(query, { pageSize: 10, max: 50 });
      const where: Prisma.PriceSearchAnswerWhereInput = q ? { query: { contains: q, mode: "insensitive" } } : {};
      const [total, rows] = await Promise.all([db.priceSearchAnswer.count({ where }), db.priceSearchAnswer.findMany({ where, orderBy: [{ savedAt: "desc" }, { queryKey: "asc" }], skip, take, select: { query: true, hits: true, savedAt: true } })]);
      const data = rows.map((r) => {
        const hits = (Array.isArray(r.hits) ? r.hits : []).flatMap((h) => cleanHit(h) ?? []);
        return { query: r.query, savedAt: iso(r.savedAt), hitCount: hits.length, hits };
      });
      return { data, meta: meta(page, pageSize, total) };
    },
  },
  {
    path: "/commerce-brands",
    description: "Brands we follow, with the number of saved fresh offers (price read within 48 hours, link not known broken) for each.",
    query: ["category (category slug)", "page", "pageSize (max 100)"],
    handler: async ({ query }) => {
      const category = slugParam(query.get("category"), "category");
      const { page, pageSize, skip, take } = paging(query, { pageSize: 50, max: 100 });
      const where: Prisma.CommerceBrandWhereInput = { enabled: true, ...(category ? { categories: { has: category } } : {}) };
      const [total, rows, counts] = await Promise.all([
        db.commerceBrand.count({ where }),
        db.commerceBrand.findMany({ where, orderBy: [{ priority: "asc" }, { slug: "asc" }], skip, take, select: { name: true, slug: true, market: true, categories: true } }),
        freshOfferCountsByBrand(),
      ]);
      return { data: rows.map((b) => ({ ...b, freshOffers: counts.get(b.slug) ?? 0 })), meta: meta(page, pageSize, total) };
    },
  },
];
