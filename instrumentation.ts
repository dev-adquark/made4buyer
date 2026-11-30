import type { Instrumentation } from "next";
import { reportError } from "@/lib/universal-control/client";

/** Server errors go to the Universal Control panel (no-op until configured). Only the route pattern is sent, never the visitor's URL or headers. */
export const onRequestError: Instrumentation.onRequestError = async (error, _request, context) => {
  await reportError(error, context.routePath);
};
