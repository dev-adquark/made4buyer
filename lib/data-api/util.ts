import { ApiError } from "./types";

/** page / pageSize from the query, bounded. */
export function paging(query: URLSearchParams, defaults = { pageSize: 24, max: 100 }) {
  const page = Math.min(1000, Math.max(1, Math.floor(Number(query.get("page"))) || 1));
  const pageSize = Math.min(defaults.max, Math.max(1, Math.floor(Number(query.get("pageSize"))) || defaults.pageSize));
  return { page, pageSize, skip: (page - 1) * pageSize, take: pageSize };
}

/** A slug-like parameter, or undefined; anything else is a 400 (never passed to the database). */
export function slugParam(value: string | null | undefined, name = "slug"): string | undefined {
  if (value === null || value === undefined || value === "") return undefined;
  if (!/^[a-z0-9][a-z0-9-]{0,119}$/.test(value)) throw new ApiError(400, "bad_parameter", `${name} must be a lowercase slug`);
  return value;
}

/** Free-text query: trimmed, collapsed, at most 100 characters; undefined when empty. */
export function textParam(value: string | null | undefined): string | undefined {
  const q = (value ?? "").replace(/\s+/g, " ").trim().slice(0, 100);
  return q.length >= 2 ? q : undefined;
}

export const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
