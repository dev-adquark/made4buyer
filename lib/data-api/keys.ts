import { randomBytes } from "node:crypto";
import type { DataApiKey } from "@prisma/client";
import { db } from "@/lib/db";
import { sha256 } from "@/lib/util/text";

/** Keys of the Data API. Only the SHA-256 of a key is stored; the key itself is shown once, at creation. */

export const KEY_PREFIX = "m4b_";
export const hashKey = (key: string) => sha256(key);

export type NewKeyInput = { name: string; createdBy: string; ratePerMinute?: number; dailyQuota?: number; allowedPaths?: string[]; expiresAt?: Date | null };

const clampInt = (n: unknown, min: number, max: number, fallback: number) => {
  const v = Math.floor(Number(n));
  return Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
};

/** Route prefixes like "/content" or "/deals"; anything else is dropped. */
export function cleanPaths(paths: string[] | undefined): string[] {
  return [...new Set((paths ?? []).map((p) => p.trim().toLowerCase()).filter((p) => /^\/[a-z0-9-]+(\/[a-z0-9-]+)*$/.test(p)))].slice(0, 30);
}

export async function createKey(input: NewKeyInput): Promise<{ key: string; row: DataApiKey }> {
  const key = `${KEY_PREFIX}${randomBytes(32).toString("base64url")}`;
  const row = await db.dataApiKey.create({
    data: {
      name: input.name.trim().slice(0, 80) || "Unnamed key",
      prefix: key.slice(0, 12),
      keyHash: hashKey(key),
      createdBy: input.createdBy,
      ratePerMinute: clampInt(input.ratePerMinute, 1, 6000, 60),
      dailyQuota: clampInt(input.dailyQuota, 0, 10_000_000, 5000),
      allowedPaths: cleanPaths(input.allowedPaths),
      expiresAt: input.expiresAt ?? null,
    },
  });
  return { key, row };
}

export type KeyUpdate = { name?: string; enabled?: boolean; ratePerMinute?: number; dailyQuota?: number; allowedPaths?: string[]; expiresAt?: Date | null };

export async function updateKey(id: string, patch: KeyUpdate): Promise<DataApiKey> {
  return db.dataApiKey.update({
    where: { id },
    data: {
      ...(patch.name !== undefined ? { name: patch.name.trim().slice(0, 80) || "Unnamed key" } : {}),
      ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
      ...(patch.ratePerMinute !== undefined ? { ratePerMinute: clampInt(patch.ratePerMinute, 1, 6000, 60) } : {}),
      ...(patch.dailyQuota !== undefined ? { dailyQuota: clampInt(patch.dailyQuota, 0, 10_000_000, 5000) } : {}),
      ...(patch.allowedPaths !== undefined ? { allowedPaths: cleanPaths(patch.allowedPaths) } : {}),
      ...(patch.expiresAt !== undefined ? { expiresAt: patch.expiresAt } : {}),
    },
  });
}

/** Revocation is permanent: a revoked key never works again (create a new one). */
export async function revokeKey(id: string): Promise<DataApiKey> {
  return db.dataApiKey.update({ where: { id }, data: { revokedAt: new Date(), enabled: false } });
}

export async function findKey(plain: string): Promise<DataApiKey | null> {
  if (!plain.startsWith(KEY_PREFIX) || plain.length > 200) return null;
  return db.dataApiKey.findUnique({ where: { keyHash: hashKey(plain) } });
}

export type KeyState = "active" | "paused" | "expired" | "revoked";
export function keyState(k: Pick<DataApiKey, "enabled" | "revokedAt" | "expiresAt">, now = Date.now()): KeyState {
  if (k.revokedAt) return "revoked";
  if (k.expiresAt && k.expiresAt.getTime() <= now) return "expired";
  return k.enabled ? "active" : "paused";
}
