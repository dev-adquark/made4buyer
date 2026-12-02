import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/** Guard: nothing the free reviewed-price check imports, directly or indirectly, can call a paid API. */

const root = path.resolve(__dirname, "../..");
const PAID = /^lib\/(pipeline\/|price-search\/|feed\/|ops\/api-guard|automation\/daily-article|commerce\/(pipeline|weekly-refresh|external-scraper)\.|public\/category-images)/;

function graph(entry: string): string[] {
  const seen = new Set<string>();
  const walk = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    if (!/\.tsx?$/.test(file)) return;
    const text = readFileSync(file, "utf8");
    // Type-only imports are erased and load nothing.
    for (const m of text.matchAll(/^(?:import|export)\s+(?!type\b)[^;'"]*?from\s+["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)|^import\s+["']([^"']+)["']/gm)) {
      const spec = m[1] ?? m[2] ?? m[3];
      const base = spec.startsWith("@/") ? path.join(root, spec.slice(2)) : spec.startsWith(".") ? path.resolve(path.dirname(file), spec) : null;
      const next = base && ["", ".ts", ".tsx", "/index.ts"].map((e) => base + e).find((f) => existsSync(f) && statSync(f).isFile());
      if (next) walk(next);
    }
  };
  walk(path.join(root, entry));
  return [...seen].map((f) => path.relative(root, f));
}

describe("reviewed-price check is free by construction", () => {
  it.each(["lib/commerce/reviewed-price/check.ts", "lib/commerce/reviewed-price/mapping.ts", "lib/commerce/reviewed-price/owner-list.ts", "lib/commerce/reviewed-price/auto-discovery.ts", "lib/commerce/reviewed-price/brand-domain.ts"])("%s imports no paid module", (entry) => {
    const files = graph(entry);
    expect(files).toContain("lib/net/safe-fetch.ts");
    expect(files.filter((f) => PAID.test(f))).toEqual([]);
  });

  it("the walker does see paid modules where they are imported", () => {
    expect(graph("lib/commerce/pipeline.ts").some((f) => PAID.test(f))).toBe(true);
  });
});
