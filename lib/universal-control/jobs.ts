import { revalidatePath } from "next/cache";
import type { JobHandler } from "./client";

/** The only action the panel can trigger: safe to repeat; it sends no mail, publishes nothing, deletes nothing. */
export const controlJobs: Record<string, JobHandler> = {
  "refresh-cache": async () => {
    revalidatePath("/", "layout");
    return { ok: true, message: "Cached pages marked for refresh." };
  },
};
