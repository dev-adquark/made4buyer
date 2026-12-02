import { memoryRateLimit } from "@/lib/security/rate-limit";

/**
 * Live search (the paid price engine) runs only for a visitor's own, submitted search. A request is
 * refused the live call (stored products are still shown) when it looks like:
 *  - a link prefetch (Next's router, browsers: Next-Router-Prefetch / Purpose / Sec-Purpose headers),
 *  - a crawler, preview fetcher, monitor or script (user agent), or a client with no browser user agent,
 *  - for the JSON API: any request that is not a same-origin browser fetch from this site.
 * No new service is used: header checks only. The per-IP rate limit stays on top of this.
 */

const BOT_UA = /bot|crawl|spider|slurp|archiv|scrap|fetch|preview|monitor|uptime|lighthouse|headless|phantom|puppeteer|playwright|selenium|curl|wget|python|java\/|go-http|okhttp|axios|httpclient|libwww|postman|insomnia|facebookexternalhit|whatsapp|telegram|discord|slack|embedly|pingdom|gtmetrix|vercel|ahrefs|semrush|mj12|dotbot|yandex|baidu|bingpreview|google|duckduck|applebot|gpt|claude|perplexity|anthropic|ccbot|bytespider|amazonbot/i;

export type LiveDecision = { live: true } | { live: false; reason: string };

export function liveSearchDecision(h: Pick<Headers, "get">): LiveDecision {
  if (h.get("next-router-prefetch") || h.get("x-middleware-prefetch") || /prefetch|prerender/i.test(`${h.get("purpose") ?? ""} ${h.get("sec-purpose") ?? ""} ${h.get("x-purpose") ?? ""}`)) return { live: false, reason: "prefetch" };
  const ua = h.get("user-agent") ?? "";
  if (!ua.startsWith("Mozilla/")) return { live: false, reason: "not a browser" };
  if (BOT_UA.test(ua)) return { live: false, reason: "crawler or automated client" };
  return { live: true };
}

export function headerIp(h: Pick<Headers, "get">): string {
  return h.get("x-forwarded-for")?.split(",")[0].trim() || h.get("x-real-ip") || "unknown";
}

/** Per-IP, per-minute limit for the live call made by a search page (the API route has its own). */
export function pageSearchAllowed(h: Pick<Headers, "get">, limit = 20): boolean {
  return memoryRateLimit(`price-search-page:${headerIp(h)}`, limit, 60_000);
}
