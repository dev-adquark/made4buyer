import { searchSaved } from "../discover-search";
import { URL_TYPES, allUrls, type UrlType } from "../discover-urls";
import { ApiError, type RouteDef } from "../types";
import { paging, textParam } from "../util";

export const discoverRoutes: RouteDef[] = [
  {
    path: "/search",
    description: "Search answered ONLY from saved data (published content, products, categories, brands, stored feed products, saved price answers, saved deals). Never starts a live price search.",
    query: ["q"],
    handler: async ({ query }) => {
      const q = textParam(query.get("q"));
      if (!q) throw new ApiError(400, "bad_parameter", "q is required (2 to 100 characters)");
      return { data: await searchSaved(q), meta: { liveSearch: false } };
    },
  },
  {
    path: "/urls",
    description: "Every public page URL of the site (static pages, categories, brands, product hubs, published content) with lastModified, paginated.",
    query: ["type=page|category|brand|product|content", "page", "pageSize (max 1000)"],
    handler: async ({ query }) => {
      const type = query.get("type");
      if (type && !(URL_TYPES as readonly string[]).includes(type)) throw new ApiError(400, "bad_parameter", `type must be one of ${URL_TYPES.join(", ")}`);
      const { page, pageSize, skip } = paging(query, { pageSize: 100, max: 1000 });
      const all = (await allUrls()).filter((u) => !type || u.type === (type as UrlType));
      return { data: all.slice(skip, skip + pageSize), meta: { page, pageSize, total: all.length } };
    },
  },
];
