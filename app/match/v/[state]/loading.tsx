import { PageSkeleton } from "@/components/skeletons";

/** Shown while this page is built (components/skeletons.tsx). */
export default function Loading() {
  return <PageSkeleton label="Finding matches" variant="steps" />;
}
