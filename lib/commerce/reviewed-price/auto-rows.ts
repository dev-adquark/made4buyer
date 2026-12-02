import { db } from "@/lib/db";
import { log } from "@/lib/log";
import type { CheckRow } from "./check";

/** Storage and weekly re-verification of the automatically found official pages (see ./auto-discovery.ts). */

export const AUTO_PREFIX = "reviewed-price-auto:";
/** Marks a CommerceProduct whose identity was decided by an automatically found page. */
export const AUTO_REASON = "auto-discovered official page (reviewed-price-check)";
export const AUTO_ACTOR = "reviewed-price-auto";
const DROP_AFTER_FAILURES = 3;
/** A page that is gone (or that robots.txt now forbids) is dropped at once; other failures may be passing. */
const GONE = /^(HTTP_404|HTTP_410|ROBOTS_DISALLOWED)$/;

export type AutoRow = { productEntityId: string; url: string; source: string; foundAt: string; verifiedAt: string; failures: number };

export async function listAutoRows(): Promise<AutoRow[]> {
  const rows = await db.automationSetting.findMany({ where: { key: { startsWith: AUTO_PREFIX } }, orderBy: { key: "asc" } });
  return rows.flatMap((r) => {
    try {
      const v = JSON.parse(r.value) as Partial<AutoRow>;
      if (typeof v.url !== "string") return [];
      return [{ productEntityId: r.key.slice(AUTO_PREFIX.length), url: v.url, source: String(v.source ?? ""), foundAt: String(v.foundAt ?? r.updatedAt.toISOString()), verifiedAt: String(v.verifiedAt ?? r.updatedAt.toISOString()), failures: Number(v.failures) || 0 }];
    } catch {
      return [];
    }
  });
}

export const saveAuto = (row: AutoRow) => {
  const { productEntityId, ...value } = row;
  const data = JSON.stringify(value);
  return db.automationSetting.upsert({ where: { key: AUTO_PREFIX + productEntityId }, create: { key: AUTO_PREFIX + productEntityId, value: data, updatedBy: AUTO_ACTOR }, update: { value: data, updatedBy: AUTO_ACTOR } });
};

/** Removes an auto row and the product link its page made (a hand-confirmed link is never touched). */
export async function dropAutoRow(productEntityId: string, url: string): Promise<boolean> {
  const { count } = await db.automationSetting.deleteMany({ where: { key: AUTO_PREFIX + productEntityId } });
  const p = await db.commerceProduct.findFirst({ where: { productEntityId, canonicalUrl: url }, select: { id: true, identityReason: true } });
  if (p?.identityReason?.startsWith(AUTO_REASON)) await db.commerceProduct.update({ where: { id: p.id }, data: { productEntityId: null, identityStatus: "UNMATCHED", identityReason: "the automatically found page stopped passing the checks" } });
  return count > 0;
}

/**
 * After the weekly check read an auto row's page: a page that still passes is re-marked verified; one
 * that no longer does (rejected, gone, forbidden by robots.txt, or unreadable three weeks running) is
 * dropped and logged, never silently kept. Returns the note added to the row's report, if any.
 */
export async function recordAutoOutcome(productEntityId: string, row: Pick<CheckRow, "status" | "reason" | "url" | "product">, now: Date): Promise<string | null> {
  const stored = (await listAutoRows()).find((r) => r.productEntityId === productEntityId);
  if (!stored) return null;
  if (row.status === "PRICE" || row.status === "NO_PRICE") {
    await saveAuto({ ...stored, verifiedAt: now.toISOString(), failures: 0 });
    return null;
  }
  if (row.status !== "REJECTED" && row.status !== "FETCH_FAILED") return null;
  const code = String(row.reason ?? "").split(":")[0];
  const failures = stored.failures + 1;
  if (row.status === "FETCH_FAILED" && !GONE.test(code) && failures < DROP_AFTER_FAILURES) {
    await saveAuto({ ...stored, failures });
    return `auto page unreadable (${failures}/${DROP_AFTER_FAILURES}), kept for now`;
  }
  await dropAutoRow(productEntityId, stored.url);
  log.warn("auto-discovered official page dropped", { stage: "COMMERCE", product: row.product, url: stored.url, reason: String(row.reason).slice(0, 200) });
  return "auto page no longer passes the checks: dropped";
}

