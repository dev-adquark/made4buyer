import { createHash, timingSafeEqual } from "node:crypto";
import { readConfig, runCycle } from "@/lib/universal-control/client";
import { controlJobs } from "@/lib/universal-control/jobs";

export const maxDuration = 60;
const noStore = { "Cache-Control": "no-store" };
const digest = (v: string) => createHash("sha256").update(v).digest();

/** Every minute: tell the Universal Control panel this website is alive and run the actions it queued. */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return Response.json({ error: "cron not configured" }, { status: 503, headers: noStore });
  if (!timingSafeEqual(digest(req.headers.get("authorization") ?? ""), digest(`Bearer ${secret}`))) return Response.json({ error: "unauthorized" }, { status: 401, headers: noStore });
  const cfg = readConfig();
  if (!cfg) return Response.json({ state: "skipped", reason: "Universal Control is not configured" }, { headers: noStore });
  const result = await runCycle(cfg, { jobs: controlJobs });
  return Response.json({ state: "done", ...result }, { status: result.heartbeat >= 200 && result.heartbeat < 300 ? 200 : 502, headers: noStore });
}
