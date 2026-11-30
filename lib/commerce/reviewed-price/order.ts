import { db } from "@/lib/db";
import { log } from "@/lib/log";

/**
 * Whose turn it is in reviewed-price-check. A run is time-limited, so each page that was read (stored,
 * rejected or failed alike) is marked, one AutomationSetting row per product (no schema change), and
 * the longest unchecked go first next time, never-checked before all.
 */

const PREFIX = "reviewed-price-checked:";

export type Turn = { identity: { id: string }; photoOnly?: boolean; lastChecked: number };

/** Least recently checked first (0 = never); on a tie, pages that can state a price before photo-only ones. */
export const turnOrder = (a: Turn, b: Turn) => a.lastChecked - b.lastChecked || Number(Boolean(a.photoOnly)) - Number(Boolean(b.photoOnly)) || a.identity.id.localeCompare(b.identity.id);

/** When each product's page was last read; a product never marked is absent. */
export async function lastCheckedTimes(): Promise<Map<string, number>> {
  const rows = await db.automationSetting.findMany({ where: { key: { startsWith: PREFIX } }, select: { key: true, value: true } });
  return new Map(rows.map((r) => [r.key.slice(PREFIX.length), Date.parse(r.value) || 0]));
}

/** Never fails the check: an unwritten mark only means the product gets another early turn. */
export async function markChecked(productEntityId: string, at: Date): Promise<void> {
  const key = PREFIX + productEntityId;
  const value = at.toISOString();
  try {
    await db.automationSetting.upsert({ where: { key }, create: { key, value, updatedBy: "reviewed-price-check" }, update: { value } });
  } catch (error) {
    log.warn("reviewed-price-check mark failed", { stage: "COMMERCE", productEntityId, error: String(error).slice(0, 200) });
  }
}
