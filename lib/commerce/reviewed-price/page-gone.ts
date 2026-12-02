import { db } from "@/lib/db";
import { log } from "@/lib/log";

/**
 * What the weekly reviewed-price check last learned about a product's official page: recorded only
 * when the page is GONE (HTTP 404 or 410, or its host no longer resolves), one AutomationSetting row
 * per product (no schema change), cleared by the next read that works. A 403, a robots.txt block or
 * a passing outage is not "gone": a visitor can still open the page, so the public link stays.
 */

export const GONE_PREFIX = "reviewed-price-gone:";
export const GONE_CODES = /^(HTTP_404|HTTP_410|DNS_FAILURE)$/;

export type GoneRecord = { url: string; code: string; at: string };
export const isGoneRecord = (v: Record<string, unknown>): v is GoneRecord => typeof v.url === "string" && typeof v.code === "string" && GONE_CODES.test(v.code);

/** Never fails the check. `code` is the check row's reason code; a success (no code) clears the record. */
export async function recordPageOutcome(productEntityId: string, url: string, code: string | null, at: Date): Promise<void> {
  const key = GONE_PREFIX + productEntityId;
  try {
    if (code && GONE_CODES.test(code)) {
      const value = JSON.stringify({ url, code, at: at.toISOString() } satisfies GoneRecord);
      await db.automationSetting.upsert({ where: { key }, create: { key, value, updatedBy: "reviewed-price-check" }, update: { value } });
    } else if (!code) {
      await db.automationSetting.deleteMany({ where: { key } });
    }
  } catch (error) {
    log.warn("reviewed-price page outcome not recorded", { stage: "COMMERCE", productEntityId, error: String(error).slice(0, 200) });
  }
}
