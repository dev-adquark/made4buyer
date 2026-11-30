/** Small HTML readers and the bot's user agent, shared by the free direct fetchers (re-exported by lib/commerce/brand-logos.ts). */

const SITE = () => (process.env.NEXT_PUBLIC_SITE_URL || "https://made4buyers.com").replace(/\/+$/, "");
export const LOGO_USER_AGENT = () => `Made4BuyersBot/1.0 (+${SITE()})`;

export function decodeEntities(s: string): string {
  return s
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#x2F;/gi, "/")
    .replace(/&amp;/g, "&");
}

/** JSON-LD blocks of a page (invalid blocks skipped). */
export function jsonLdBlocks(html: string): unknown[] {
  const out: unknown[] = [];
  const re = /<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi;
  for (const m of html.matchAll(re)) {
    const text = m[1].replace(/^\s*<!--/, "").replace(/-->\s*$/, "").replace(/^\s*\/\/<!\[CDATA\[/, "").replace(/\/\/\]\]>\s*$/, "").trim();
    if (!text) continue;
    try {
      out.push(JSON.parse(text));
    } catch {
      try {
        out.push(JSON.parse(decodeEntities(text)));
      } catch {
        /* not JSON */
      }
    }
  }
  return out;
}
