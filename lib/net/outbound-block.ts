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

/**
 * Hard guarantee for the free reviewed-price check: inside freeFetchOnly() safeFetch reaches only
 * URLs `permitted` accepts (every redirect hop included) and every paid-API call is refused.
 */
const free = new AsyncLocalStorage<(url: URL) => boolean>();

export const freeFetchOnly = <T>(permitted: (url: URL) => boolean, fn: () => Promise<T>): Promise<T> => free.run(permitted, fn);
export const paidCallsBlocked = (): boolean => free.getStore() !== undefined;
export const hostPermitted = (url: URL): boolean => free.getStore()?.(url) ?? true;
