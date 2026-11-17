import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Hard guarantee for the Data API: while a request is answered inside blockOutbound(), every
 * outside call made through the site's own HTTP client (safeFetch) and every paid-API call made
 * through guardedApiCall is refused, whatever code path a handler might reach. Reading the database
 * is the only thing such a request can do.
 */
const store = new AsyncLocalStorage<true>();

export const blockOutbound = <T>(fn: () => Promise<T>): Promise<T> => store.run(true, fn);
export const outboundBlocked = (): boolean => store.getStore() === true;
