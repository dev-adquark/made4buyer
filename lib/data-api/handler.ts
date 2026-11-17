import { authenticate, ipHashOf, recordRequest } from "./auth";
import { blockOutbound } from "@/lib/net/outbound-block";
import { dataApiEnabled } from "./switch";
import { ROUTES } from "./routes";
import { ApiError, type ApiCtx, type RouteDef } from "./types";

/** Matches "/content/:slug" style patterns against path segments; returns the params or null. */
export function matchRoute(pattern: string, segments: string[]): Record<string, string> | null {
  const parts = pattern.split("/").filter(Boolean);
  if (parts.length !== segments.length) return null;
  const params: Record<string, string> = {};
  for (const [i, part] of parts.entries()) {
    if (part.startsWith(":")) params[part.slice(1)] = segments[i];
    else if (part !== segments[i]) return null;
  }
  return params;
}

export function findRoute(segments: string[]): { route: RouteDef; params: Record<string, string> } | null {
  for (const route of ROUTES) {
    const params = matchRoute(route.path, segments);
    if (params) return { route, params };
  }
  return null;
}

/** A key must never reach the log, even when a client puts it in the URL: key-like values and credential parameter names are removed. */
export function redact(text: string): string {
  return text.replace(/m4b_[A-Za-z0-9_-]+/g, "[redacted]").replace(/((?:^|&)(?:key|api_?key|token|access_?token|authorization)=)[^&]*/gi, "$1[redacted]");
}

const HEADERS = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "private, no-store", "X-Data-Source": "saved-data", "X-Content-Type-Options": "nosniff" };
const json = (status: number, body: unknown, extra: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { ...HEADERS, ...extra } });

/**
 * One Data API request. Read-only: GET and HEAD only. Every route reads data already saved in the
 * database and never calls a paid or external API (see lib/data-api/types.ts). Every request, allowed
 * or refused, is logged for Admin → Data API.
 */
export async function handleDataApi(req: Request, segments: string[]): Promise<Response> {
  const started = Date.now();
  const url = new URL(req.url);
  const path = `/${segments.join("/")}`;
  const ipHash = ipHashOf(req);
  let keyId: string | null = null;
  let status = 200;
  let code: string | null = null;
  let response: Response;
  try {
    // The master switch comes first: a switched-off API answers 503 to everything.
    if (!(await dataApiEnabled())) throw new ApiError(503, "api_disabled", "The data API is switched off.");
    if (req.method !== "GET" && req.method !== "HEAD") throw new ApiError(405, "method_not_allowed", "The data API is read-only: use GET.");
    const found = findRoute(segments);
    if (!found) throw new ApiError(404, "not_found", "No such route. GET /api/data/v1 lists the routes.");
    const { key, remaining } = await authenticate(req, path);
    keyId = key.id;
    const ctx: ApiCtx = { req, url, query: url.searchParams, params: found.params, key: { id: key.id, name: key.name } };
    // Whatever a handler reaches, no outside or paid call can be made while it runs (lib/net/outbound-block.ts).
    const result = await blockOutbound(() => found.route.handler(ctx));
    status = result.status ?? 200;
    const body = { data: result.data, meta: { source: "saved-data", generatedAt: new Date().toISOString(), ...result.meta } };
    response = req.method === "HEAD" ? new Response(null, { status, headers: { ...HEADERS, "X-RateLimit-Remaining": String(remaining) } }) : json(status, body, { "X-RateLimit-Remaining": String(remaining) });
  } catch (error) {
    if (error instanceof ApiError) {
      status = error.status;
      code = error.code;
      response = json(status, { error: { code: error.code, message: error.message } }, status === 429 ? { "Retry-After": "60" } : status === 405 ? { Allow: "GET, HEAD" } : {});
    } else {
      status = 500;
      code = "internal_error";
      response = json(500, { error: { code: "internal_error", message: "Something went wrong." } });
    }
  }
  // Unknown routes, wrong methods, a switched-off API and throttled guessers are answered but not stored: anyone could fill the log.
  const unlogged = status === 404 || status === 405 || status === 503 || (keyId === null && status === 429);
  if (!unlogged) await recordRequest({ keyId, method: req.method, path: redact(path).slice(0, 200), query: url.search ? redact(url.search.slice(1)).slice(0, 300) : null, status, code, durationMs: Date.now() - started, ipHash });
  return response;
}
