import { adminAction, field } from "@/lib/admin/route";
import { db } from "@/lib/db";
import { cleanPaths, createKey, revokeKey, updateKey, type KeyUpdate } from "@/lib/data-api/keys";
import { setDataApiEnabled } from "@/lib/data-api/switch";
import { audit } from "@/lib/security/audit";

export const dynamic = "force-dynamic";

const PAGE = "/admin/data-api";

function intField(form: FormData, name: string, min: number, max: number, fallback?: number): number | { error: string } {
  const raw = field(form, name);
  if (raw === "") return fallback ?? { error: `${name} is required` };
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) return { error: `${name} must be a whole number between ${min} and ${max}` };
  return n;
}

/** Empty = no expiry. A date (YYYY-MM-DD) expires at the end of that UTC day. */
function expiryField(form: FormData): Date | null | { error: string } {
  const raw = field(form, "expiresAt");
  if (!raw) return null;
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(raw) ? `${raw}T23:59:59.999Z` : raw);
  if (Number.isNaN(d.getTime())) return { error: "Expiry date is not valid" };
  return d;
}

function pathsField(form: FormData): string[] | { error: string } {
  const parts = field(form, "allowedPaths").split(/[,\s]+/).filter(Boolean);
  const clean = cleanPaths(parts);
  if (clean.length !== new Set(parts.map((p) => p.toLowerCase())).size) return { error: "Allowed prefixes must look like /content or /deals (letters, digits, dashes)" };
  return clean;
}

const isErr = (v: unknown): v is { error: string } => typeof v === "object" && v !== null && !(v instanceof Date) && !Array.isArray(v) && "error" in v;

/** Never include the key hash in an audit record. */
const snapshot = (k: { name: string; prefix: string; enabled: boolean; ratePerMinute: number; dailyQuota: number; allowedPaths: string[]; expiresAt: Date | null; revokedAt: Date | null }) => ({
  name: k.name, prefix: k.prefix, enabled: k.enabled, ratePerMinute: k.ratePerMinute, dailyQuota: k.dailyQuota, allowedPaths: k.allowedPaths, expiresAt: k.expiresAt, revokedAt: k.revokedAt,
});

export const POST = adminAction(PAGE, async ({ form, ctx, admin }) => {
  const action = field(form, "action");

  if (action === "toggle-switch") {
    await setDataApiEnabled(field(form, "enabled") === "true", ctx);
    return { ok: field(form, "enabled") === "true" ? "Data API enabled" : "Data API switched off: every request now gets 503" };
  }

  if (action === "create-key") {
    const name = field(form, "name");
    if (!name || name.length > 80) return { error: "Name is required (max 80 characters)" };
    const rate = intField(form, "ratePerMinute", 1, 6000, 60);
    const quota = intField(form, "dailyQuota", 0, 10_000_000, 5000);
    const paths = pathsField(form);
    const expiresAt = expiryField(form);
    for (const v of [rate, quota, paths, expiresAt]) if (isErr(v)) return { error: v.error };
    if (expiresAt instanceof Date && expiresAt.getTime() <= Date.now()) return { error: "Expiry must be in the future" };
    const { key, row } = await createKey({ name, createdBy: admin.email, ratePerMinute: rate as number, dailyQuota: quota as number, allowedPaths: paths as string[], expiresAt: expiresAt as Date | null });
    await audit(ctx, { action: "data_api.key.create", entityType: "DataApiKey", entityId: row.id, after: snapshot(row) });
    return { json: { ok: true, key, id: row.id, prefix: row.prefix } };
  }

  const id = field(form, "id");
  const before = id ? await db.dataApiKey.findUnique({ where: { id } }) : null;
  if (!before) return { error: "Key not found" };

  if (action === "revoke-key") {
    if (before.revokedAt) return { error: "Key is already revoked" };
    const after = await revokeKey(id);
    await audit(ctx, { action: "data_api.key.revoke", entityType: "DataApiKey", entityId: id, before: snapshot(before), after: snapshot(after) });
    return { ok: `Key “${after.name}” revoked permanently` };
  }

  if (before.revokedAt) return { error: "Revoked keys cannot be changed" };

  if (action === "pause" || action === "resume") {
    const after = await updateKey(id, { enabled: action === "resume" });
    await audit(ctx, { action: action === "resume" ? "data_api.key.resume" : "data_api.key.pause", entityType: "DataApiKey", entityId: id, before: { enabled: before.enabled }, after: { enabled: after.enabled } });
    return { ok: action === "resume" ? "Key resumed" : "Key paused" };
  }

  if (action === "update-key") {
    const name = field(form, "name");
    if (!name || name.length > 80) return { error: "Name is required (max 80 characters)" };
    const rate = intField(form, "ratePerMinute", 1, 6000);
    const quota = intField(form, "dailyQuota", 0, 10_000_000);
    const paths = pathsField(form);
    const expiresAt = expiryField(form);
    for (const v of [rate, quota, paths, expiresAt]) if (isErr(v)) return { error: v.error };
    const patch: KeyUpdate = { name, ratePerMinute: rate as number, dailyQuota: quota as number, allowedPaths: paths as string[], expiresAt: expiresAt as Date | null };
    const after = await updateKey(id, patch);
    await audit(ctx, { action: "data_api.key.update", entityType: "DataApiKey", entityId: id, before: snapshot(before), after: snapshot(after) });
    return { ok: "Key updated" };
  }

  return { error: "Unknown action" };
});
