import type { Metadata } from "next";
import { prerenderNeedsDatabase } from "@/lib/public/isr";
import { MatchView, matchMetadataFor } from "./match-view";

/** Find my match, first question: static and cached (ISR, 1 hour, purged on publish). Answers are rewritten by proxy.ts to v/[state]. */
export const revalidate = 3600;
export const maxDuration = 30; // database reads only: no price API call
export const metadata: Metadata = matchMetadataFor({});

export default async function MatchPage() {
  await prerenderNeedsDatabase();
  return <MatchView picks={{}} />;
}
