import { handleDataApi } from "@/lib/data-api/handler";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

type Ctx = { params: Promise<{ path?: string[] }> };
const run = async (req: Request, ctx: Ctx) => handleDataApi(req, ((await ctx.params).path ?? []).map((s) => s.toLowerCase()));

export const GET = run;
export const HEAD = run;
export const POST = run;
export const PUT = run;
export const PATCH = run;
export const DELETE = run;
