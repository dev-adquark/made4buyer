/**
 * Generates /public/placeholders/<category>.svg for every category (plus general.svg).
 * Placeholders are one neutral "Image unavailable" panel (with the category name), centred so it
 * survives square and landscape crops, and can never be mistaken for a product photograph.
 * Run: npx tsx scripts/generate-placeholders.ts
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { CATEGORIES } from "../lib/taxonomy/definitions";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function placeholderSvg(name: string | null): string {
  const font = "font-family=\"'Helvetica Neue', Arial, sans-serif\" text-anchor=\"middle\"";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="675" viewBox="0 0 1200 675" role="img" aria-label="${esc(name ? `${name}: image unavailable` : "Image unavailable")}">
<rect width="1200" height="675" fill="#ECEBE7"/>
<g fill="none" stroke="#8A8984" stroke-width="10" stroke-linecap="round" stroke-linejoin="round"><rect x="500" y="180" width="200" height="160" rx="14"/><path d="M515 318l55-62 42 42 30-30 43 46"/><circle cx="648" cy="224" r="15"/><path d="M486 354L714 166"/></g>
<text x="600" y="452" ${font} font-size="52" font-weight="700" fill="#4A4944">Image unavailable</text>${name ? `
<text x="600" y="508" ${font} font-size="28" fill="#6B6A65">${esc(name)}</text>` : ""}
</svg>
`;
}

const dir = path.join(process.cwd(), "public", "placeholders");
mkdirSync(dir, { recursive: true });
CATEGORIES.forEach((c) => writeFileSync(path.join(dir, `${c.slug}.svg`), placeholderSvg(c.name)));
writeFileSync(path.join(dir, "general.svg"), placeholderSvg(null));
console.log(`wrote ${CATEGORIES.length + 1} placeholders to ${dir}`);
