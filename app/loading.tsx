import { PageSkeleton } from "@/components/skeletons";

/** Site-wide loading state: any page without its own loading.tsx shows this while it streams in. */
export default function Loading() {
  return <PageSkeleton />;
}
