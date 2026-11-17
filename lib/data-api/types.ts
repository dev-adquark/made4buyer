/**
 * Data API contract. Every handler is a read of data ALREADY SAVED in the database: it must never
 * call a paid or external API, never write, and never return anything that is not public on the site
 * (published content only, no source names or links, no admin, analytics, audit or raw scrape data).
 */
export type ApiCtx = {
  req: Request;
  url: URL;
  /** Query string parameters. */
  query: URLSearchParams;
  /** Path parameters of the matched route, e.g. { slug: "x" }. */
  params: Record<string, string>;
  key: { id: string; name: string };
};

export type ApiResult = {
  /** Default 200. */
  status?: number;
  data: unknown;
  /** Merged into the response's `meta` (pagination: page, pageSize, total). */
  meta?: Record<string, unknown>;
};

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export type RouteDef = {
  /** Path after /api/data/v1, with :params, e.g. "/content/:slug". */
  path: string;
  description: string;
  /** Query parameters this route accepts, for the docs. */
  query?: string[];
  handler: (ctx: ApiCtx) => Promise<ApiResult>;
};
