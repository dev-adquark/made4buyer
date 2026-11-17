import type { DataApiKey } from "@prisma/client";
import { db } from "@/lib/db";
import { dbRateLimit } from "@/lib/security/rate-limit";
import { clientIp } from "@/lib/security/request";
import { sha256 } from "@/lib/util/text";
import { findKey, keyState } from "./keys";
import { dataApiEnabled } from "./switch";
import { ApiError } from "./types";

/**
 * Authentication and limits for one Data API request, all enforced server-side and in this order:
 * master switch → key (Authorization: Bearer … or x-api-key; never a URL parameter, which would
 * leak into logs) → revoked / paused / expired → route allow-list of the key → per-minute limit →
 * daily quota. Failed authentication is itself rate limited per client address.
 */

export function tokenOf(req: Request): string | null {
  const auth = req.headers.get("authorization") ?? "";
  const m = /^Bearer\s+(\S+)$/i.exec(auth);
  return m ? m[1] : (req.headers.get("x-api-key")?.trim() || null);
}

export const ipHashOf = (req: Request): string | null => {
  const ip = clientIp(req);
  return ip ? sha256(`${process.env.ADMIN_SESSION_SECRET ?? "data-api"}|${ip}`).slice(0, 24) : null;
};

/** Does the key's allow-list (route prefixes) cover this path? An empty list allows every route. */
export function pathAllowed(allowed: string[], path: string): boolean {
  if (!allowed.length) return true;
  return allowed.some((p) => path === p || path.startsWith(`${p}/`));
}

export async function authenticate(req: Request, path: string): Promise<{ key: DataApiKey; remaining: number }> {
  if (!(await dataApiEnabled())) throw new ApiError(503, "api_disabled", "The data API is switched off.");
  const token = tokenOf(req);
  const key = token ? await findKey(token).catch(() => null) : null;
  if (!key || keyState(key) !== "active") {
    // Guessing keys is throttled per client address.
    const bucket = await dbRateLimit(`data-api-bad:${ipHashOf(req) ?? "unknown"}`, 20, 60_000).catch(() => ({ allowed: false, remaining: 0 }));
    if (!bucket.allowed) throw new ApiError(429, "rate_limited", "Too many failed attempts. Try again in a minute.");
    if (!token) throw new ApiError(401, "missing_key", "Send your key as 'Authorization: Bearer <key>'.");
    throw new ApiError(401, "invalid_key", key ? `This key is ${keyState(key)}.` : "Unknown key.");
  }
  if (!pathAllowed(key.allowedPaths, path)) throw new ApiError(403, "path_not_allowed", "This key may not read this route.");
  const minute = await dbRateLimit(`data-api:${key.id}`, key.ratePerMinute, 60_000).catch(() => ({ allowed: false, remaining: 0 }));
  if (!minute.allowed) throw new ApiError(429, "rate_limited", `Limit of ${key.ratePerMinute} requests per minute reached.`);
  if (key.dailyQuota > 0) {
    const day = await dbRateLimit(`data-api-day:${key.id}`, key.dailyQuota, 86_400_000).catch(() => ({ allowed: false, remaining: 0 }));
    if (!day.allowed) throw new ApiError(429, "daily_quota", `Daily quota of ${key.dailyQuota} requests reached (resets at 00:00 UTC).`);
  }
  return { key, remaining: minute.remaining };
}

/** Best-effort bookkeeping after a request; never throws and never delays the answer's correctness. */
export async function recordRequest(entry: { keyId: string | null; method: string; path: string; query: string | null; status: number; code: string | null; durationMs: number; ipHash: string | null }) {
  try {
    await db.dataApiRequest.create({ data: { ...entry, query: entry.query ? entry.query.slice(0, 300) : null } });
    if (entry.keyId && entry.status < 400) await db.dataApiKey.update({ where: { id: entry.keyId }, data: { lastUsedAt: new Date(), requestCount: { increment: 1 } } });
  } catch {
    /* logging must never break an answer */
  }
}
