import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { liveSearchDecision } from "@/lib/price-search/guard";

const h = (o: Record<string, string>) => ({ get: (k: string) => o[k.toLowerCase()] ?? null });
const BROWSER = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";

describe("liveSearchDecision", () => {
  it("allows an ordinary browser", () => {
    expect(liveSearchDecision(h({ "user-agent": BROWSER }))).toEqual({ live: true });
    expect(liveSearchDecision(h({ "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36" })).live).toBe(true);
  });
  it.each([
    "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
    "Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)",
    "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.0; +https://openai.com/gptbot)",
    "Mozilla/5.0 (compatible; AhrefsBot/7.0)",
    "Mozilla/5.0 (X11; Linux x86_64) HeadlessChrome/120.0",
    "Mozilla/5.0 (compatible; Slackbot-LinkExpanding 1.0)",
    "curl/8.4.0",
    "python-requests/2.31",
    "",
  ])("refuses %j", (ua) => {
    expect(liveSearchDecision(h({ "user-agent": ua })).live).toBe(false);
  });
  it("refuses link prefetches, whatever the user agent", () => {
    for (const hdr of ([{ "next-router-prefetch": "1" }, { purpose: "prefetch" }, { "sec-purpose": "prefetch;prerender" }, { "x-middleware-prefetch": "1" }] as Array<Record<string, string>>)) expect(liveSearchDecision(h({ "user-agent": BROWSER, ...hdr })).live).toBe(false);
  });
});

/** Where the paid price-search key may be read: the visitor-search client (and its probe), the guarded go-live probe and config itself. */
const KEY_USERS = new Set(["lib/price-search/client.ts", "lib/ops/live-check.ts", "lib/config.ts"]);
const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? (n === "node_modules" || n === ".next" ? [] : walk(join(dir, n))) : /\.(ts|tsx)$/.test(n) ? [join(dir, n)] : []));
const root = process.cwd();
const source = [...walk(join(root, "lib")), ...walk(join(root, "app")), ...walk(join(root, "components")), ...walk(join(root, "scripts"))].map((f) => ({ file: f.slice(root.length + 1), text: readFileSync(f, "utf8") }));

describe("no scheduled or background path can use the price key", () => {
  it("vercel.json schedules nothing that mentions the product feed or price search", () => {
    const crons = (JSON.parse(readFileSync(join(root, "vercel.json"), "utf8")).crons as Array<{ path: string }>).map((c) => c.path);
    expect(crons.filter((p) => /daily-products|price-search|product-feed/.test(p))).toEqual([]);
  });
  it("no job is registered that runs the product feed or the price API", () => {
    const registry = readFileSync(join(root, "lib/jobs/registry.ts"), "utf8");
    expect(registry).not.toMatch(/daily-products|product-feed|runProductFeed|price-search|PRICE_SEARCH/);
  });
  it("nothing reads RIGHTPRICE_* or the price key, or imports the price-search client, outside the visitor-search code", () => {
    expect(source.filter((s) => /RIGHTPRICE/.test(s.text)).map((s) => s.file)).toEqual([]);
    expect(source.filter((s) => /priceSearch\.key\(\)|PRICE_SEARCH_API_KEY/.test(s.text) && !KEY_USERS.has(s.file)).map((s) => s.file)).toEqual([]);
    const importers = source.filter((s) => /from "@\/lib\/price-search\/client"/.test(s.text)).map((s) => s.file).sort();
    expect(importers).toEqual(["app/api/price-search/route.ts", "app/search/search-view.tsx", "lib/ops/live-check.ts"]);
  });
});
