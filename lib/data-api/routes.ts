import { commerceRoutes } from "./handlers/commerce";
import { contentRoutes } from "./handlers/content";
import { discoverRoutes } from "./handlers/discover";
import { indexRoutes } from "./handlers/index";
import type { RouteDef } from "./types";

/** Every Data API route. All handlers read saved data only (see types.ts). */
export const ROUTES: RouteDef[] = [...indexRoutes, ...contentRoutes, ...commerceRoutes, ...discoverRoutes];
