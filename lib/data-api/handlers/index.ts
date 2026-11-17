import { ROUTES } from "../routes";
import type { RouteDef } from "../types";

/** GET /api/data/v1: the routes of this API (for people holding a key). */
export const indexRoutes: RouteDef[] = [
  {
    path: "/",
    description: "Lists every route with its description and query parameters.",
    handler: async () => ({ data: ROUTES.map((r) => ({ path: `/api/data/v1${r.path === "/" ? "" : r.path}`, description: r.description, query: r.query ?? [] })) }),
  },
];
