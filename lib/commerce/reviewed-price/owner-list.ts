import { readFileSync } from "node:fs";
import path from "node:path";
import { db } from "@/lib/db";
import { log } from "@/lib/log";
import { brandKey } from "@/lib/products/page-extract";
import { slugify } from "@/lib/util/text";
import { audit, type AuditContext } from "@/lib/security/audit";
import { markReviewedPriceOnly } from "./brands";
import { missingProductBrands } from "./product-brand";
import { importMappings, listMappings, parseSeedList, reviewedEntity, type PlannedBrand } from "./mapping";

/**
 * Admin → Reviewed prices → "Owner list": the repository's checked list
 * (data/commerce/reviewed-product-urls.csv) in one step: creates the registry brands it names that do
 * not exist yet, sets a row's brand on a reviewed product that has none (./product-brand.ts), then
 * imports its mappings. Dry run unless `apply`; running it again changes nothing.
 * Database only: nothing is fetched. An existing brand (registry or product) is never changed, and a created one is excluded
 * from every paid crawl (./brands.ts).
 */

export const ownerListText = () => readFileSync(path.join(process.cwd(), "data/commerce/reviewed-product-urls.csv"), "utf8");

const DOMAIN = /^(?=.{4,100}$)([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/;
const slugOf = (name: string) => name.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);

export async function runOwnerList(ctx: AuditContext, opts: { apply?: boolean; text?: string } = {}) {
  const text = opts.text ?? ownerListText();
  const registry = await db.commerceBrand.findMany({ select: { name: true, slug: true } });
  const known = new Set(registry.map((b) => brandKey(b.name)));
  const planned: Array<PlannedBrand & { slug: string; categories: string[] }> = [];
  const problems: string[] = [];
  const rows = parseSeedList(text);
  const fills = await missingProductBrands(rows);
  for (const row of rows) {
    if (!row.brand || !row.domain || known.has(brandKey(row.brand))) continue;
    // Only for a brand a published review here really names.
    const entity = await reviewedEntity(row.ref);
    if (!entity || brandKey(entity.brand?.trim() || fills.get(entity.id)?.brand) !== brandKey(row.brand)) continue;
    known.add(brandKey(row.brand));
    const category = (await db.productEntity.findUnique({ where: { id: entity.id }, select: { categorySlug: true } }))?.categorySlug;
    const name = row.brand.slice(0, 80);
    const slug = slugOf(name);
    const officialDomain = row.domain.toLowerCase();
    if (!DOMAIN.test(officialDomain)) problems.push(`brand ${name}: "${row.domain}" is not a domain name`);
    else if (slug.length < 2 || registry.some((b) => b.slug === slug)) problems.push(`brand ${name}: slug "${slug}" is already used or too short`);
    else planned.push({ name, officialDomain, slug, categories: category ? [category] : [] });
  }
  // Which rows are acceptable once those brands exist: only their products get a brand. Writes nothing.
  const productBrands = new Map([...fills].map(([id, f]) => [id, f.brand]));
  const check = await importMappings(text, ctx, { plannedBrands: planned, productBrands });
  const accepted = new Set(check.rows.flatMap((r) => (r.ok ? [r.productEntityId] : [])));
  const setting = [...fills].filter(([id]) => accepted.has(id));
  if (opts.apply) {
    for (const [id, f] of setting) {
      // The condition makes "only when it has none" hold even against a change made meanwhile.
      const data = { brand: f.brand, brandSlug: slugify(f.brand, 60) };
      const { count } = await db.productEntity.updateMany({ where: { id, OR: [{ brand: null }, { brand: "" }] }, data });
      if (count) await audit(ctx, { action: "reviewed_price.product_brand_set", entityType: "product_entity", entityId: id, before: { brand: null }, after: data, metadata: { source: "reviewed-price owner list", evidence: f.evidence } });
    }
    for (const p of planned) {
      // Disabled: no paid path ever selects it until an admin enables it (./brands.ts).
      const created = await db.commerceBrand.create({ data: { ...p, enabled: false, priority: 0, notes: "Added by the reviewed-prices owner list for the free price check only. Enable it to allow (paid) crawling." } });
      await markReviewedPriceOnly(created.id, ctx.actor);
      await audit(ctx, { action: "commerce_brand.create", entityType: "commerce_brand", entityId: created.id, after: created, metadata: { source: "reviewed-price owner list" } });
    }
  }
  const imported = opts.apply ? await importMappings(text, ctx, { apply: true }) : check;
  const result = { ...imported, brands: planned.map((p) => `${p.name} (${p.officialDomain})`), productBrands: setting.map(([, f]) => `${f.product}: ${f.brand}`), problems };
  if (opts.apply) await audit(ctx, { action: "reviewed_price.owner_list", entityType: "automation_setting", entityId: "reviewed-price-url", metadata: { brands: result.brands, productBrands: result.productBrands, valid: result.valid, rejected: result.rejected, changed: result.rows.filter((r) => r.ok && r.change !== "UNCHANGED").length } });
  return result;
}

/** The actor of the weekly run: only mappings it saved itself are ever updated by it. */
export const WEEKLY_OWNER_LIST_ACTOR = "owner-list:weekly";

/**
 * The same Owner list, applied by the weekly run before the price check. A person's decisions win: a
 * product whose URL an admin removed is not added again, and a mapping a person saved is not replaced.
 * Idempotent and database only (new brands are created excluded from every paid crawl).
 */
export async function runWeeklyOwnerList(opts: { text?: string } = {}) {
  const rows = (opts.text ?? ownerListText()).split(/\r?\n/);
  const mappings = new Map((await listMappings()).map((m) => [m.productEntityId, m]));
  const history = await db.auditLog.findMany({ where: { action: { in: ["reviewed_price.url_set", "reviewed_price.url_removed"] } }, select: { action: true, entityId: true }, orderBy: { createdAt: "asc" } });
  const last = new Map(history.map((h) => [h.entityId, h.action]));
  const kept: string[] = [];
  const skipped = { removed: 0, adminSet: 0 };
  for (const raw of rows) {
    const row = parseSeedList(raw)[0];
    if (!row) continue;
    const entity = await reviewedEntity(row.ref);
    const mapped = entity ? mappings.get(entity.id) : undefined;
    if (entity && !mapped && last.get(entity.id) === "reviewed_price.url_removed") skipped.removed++;
    else if (mapped && mapped.addedBy !== WEEKLY_OWNER_LIST_ACTOR) skipped.adminSet++;
    else kept.push(raw);
  }
  const r = await runOwnerList({ actor: WEEKLY_OWNER_LIST_ACTOR }, { apply: true, text: kept.join("\n") });
  // Why a row was not accepted, so the weekly run's log answers it without anyone opening Admin.
  const rejectedRows = r.rows.flatMap((x) => (x.ok ? [] : [x.error])).slice(0, 12);
  if (rejectedRows.length) log.warn("owner list rows rejected", { stage: "COMMERCE", rejected: r.rejected, rows: rejectedRows });
  return { rejectedRows, valid: r.valid, rejected: r.rejected, changed: r.rows.filter((x) => x.ok && x.change !== "UNCHANGED").length, brandsAdded: r.brands.length, productBrandsSet: r.productBrands.length, keptAdminRemoval: skipped.removed, keptAdminMapping: skipped.adminSet };
}
