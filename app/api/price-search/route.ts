import { NextResponse } from "next/server";
import { cleanQuery, MIN_QUERY_LENGTH, searchPrices } from "@/lib/price-search/client";
import { liveSearchDecision } from "@/lib/price-search/guard";
import { memoryRateLimit } from "@/lib/security/rate-limit";
import { clientIp, isSameOrigin } from "@/lib/security/request";

export const maxDuration = 30;
export const dynamic = "force-dynamic";

/** Per-IP requests per minute (per instance; good answers are also cached per query). */
const LIMIT_PER_MINUTE = 30;

/**
 * GET /api/price-search?q=… — public, read-only: the prices the price engine returns for a query,
 * after the site's own checks (name, positive price in a real currency, https link, price window).
 * Always 200 with `hits` (empty when nothing matches or the engine is unavailable); `status` says which.
 */
export async function GET(req: Request) {
  if (!memoryRateLimit(`price-search:${clientIp(req) ?? "unknown"}`, LIMIT_PER_MINUTE, 60_000)) {
    return NextResponse.json({ error: "rate_limited" }, { status: 429, headers: { "Cache-Control": "no-store", "Retry-After": "60" } });
  }
  const q = cleanQuery(new URL(req.url).searchParams.get("q") ?? "");
  if (q.length < MIN_QUERY_LENGTH) return NextResponse.json({ status: "BAD_QUERY", query: q, hits: [] }, { headers: { "Cache-Control": "no-store" } });
  // Only this site's own pages (a browser fetch from the same origin) may spend the paid key; anything else gets no live call.
  const live = isSameOrigin(req) && liveSearchDecision(req.headers).live;
  const result = await searchPrices(q, { live });
  return NextResponse.json({ status: result.status, query: result.query, hits: result.hits }, { headers: { "Cache-Control": result.status === "OK" ? "public, s-maxage=300, stale-while-revalidate=60" : "no-store" } });
}
