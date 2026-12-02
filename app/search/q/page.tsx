import type { Metadata } from "next";
import { headers } from "next/headers";
import { liveSearchDecision, pageSearchAllowed } from "@/lib/price-search/guard";
import { rawParam, searchQueryText } from "@/lib/public/listing-routes";
import { SearchView, searchMetadata, searchType } from "../search-view";

/** Search results (`/search?q=…&type=…`, rewritten here by proxy.ts): rendered per request. */
export const dynamic = "force-dynamic";
export const maxDuration = 30; // a new price query takes the engine ~4-6 s
export const metadata: Metadata = searchMetadata;

export default async function SearchResultsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const q = searchQueryText(sp);
  // The paid live search runs only for a visitor's own search: not for crawlers, prefetches or scripts, and within the per-IP limit.
  let live = false;
  if (q.length >= 2) {
    const h = await headers();
    live = liveSearchDecision(h).live && pageSearchAllowed(h);
  }
  return <SearchView q={q} type={searchType(rawParam(sp, "type"))} live={live} />;
}
