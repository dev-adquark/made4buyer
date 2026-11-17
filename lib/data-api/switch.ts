import { db } from "@/lib/db";
import type { AuditContext } from "@/lib/security/audit";
import { audit } from "@/lib/security/audit";

/** The master switch of the Data API (Admin → Data API). Off: every request is refused with 503. On by default. */
const KEY = "data_api_enabled";

export async function dataApiEnabled(): Promise<boolean> {
  const row = await db.automationSetting.findUnique({ where: { key: KEY } }).catch(() => null);
  return row ? row.value !== "false" : true;
}

export async function setDataApiEnabled(on: boolean, ctx: AuditContext) {
  await db.automationSetting.upsert({ where: { key: KEY }, create: { key: KEY, value: String(on), updatedBy: ctx.actor }, update: { value: String(on), updatedBy: ctx.actor } });
  await audit(ctx, { action: on ? "data_api.enable" : "data_api.disable", entityType: "DataApi", entityId: "master-switch", after: { enabled: on } });
}
