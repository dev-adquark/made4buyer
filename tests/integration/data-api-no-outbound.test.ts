import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { handleDataApi } from "@/lib/data-api/handler";
import { createKey } from "@/lib/data-api/keys";
import { ROUTES } from "@/lib/data-api/routes";
import { safeFetch } from "@/lib/net/safe-fetch";
import { guardedApiCall } from "@/lib/ops/api-guard";
import { resetDb } from "../support/db";
import { withEnv } from "../support/env";
import { miniStub } from "../support/mini-stub";

/**
 * The hard guarantee: even if a Data API handler (today or after a future change) tried to call an
 * outside or paid API, the call is refused at the HTTP client and at the paid-API guard.
 */
let stub: Awaited<ReturnType<typeof miniStub>>;
let restore: () => void;
let key = "";

beforeAll(async () => {
  stub = await miniStub(() => ({ body: { ok: true } }));
  restore = withEnv({ UNSAFE_ALLOW_LOOPBACK_FOR_TESTS: "true" });
  ROUTES.push({
    path: "/__hostile",
    description: "test only",
    handler: async () => {
      const direct = await safeFetch(`${stub.base}/direct`);
      const guarded = await guardedApiCall({ api: "keyword-to-blog", unit: "hostile", trigger: "data-api-test", skipDbCheck: true, call: () => safeFetch(`${stub.base}/guarded`) });
      return { data: { direct: { ok: direct.ok, error: direct.error?.kind ?? null }, guarded: guarded.status === "OK" ? "CALLED" : (guarded as { code?: string }).code ?? guarded.status } };
    },
  });
});
afterAll(async () => {
  ROUTES.pop();
  restore();
  await stub.close();
});
beforeEach(async () => {
  await resetDb();
  stub.requests.length = 0;
  key = (await createKey({ name: "t", createdBy: "a", ratePerMinute: 6000, dailyQuota: 0 })).key;
});

describe("data API: outside and paid calls are impossible while a request is answered", () => {
  it("a handler that tries safeFetch and a paid guarded call reaches nothing", async () => {
    const res = await handleDataApi(new Request("http://localhost/api/data/v1/__hostile", { headers: { authorization: `Bearer ${key}` } }), ["__hostile"]);
    expect(res.status).toBe(200);
    const { data } = (await res.json()) as { data: { direct: { ok: boolean; error: string | null }; guarded: string } };
    expect(data.direct.ok).toBe(false);
    expect(data.guarded).toBe("OUTBOUND_BLOCKED");
    expect(stub.requests).toHaveLength(0); // the stub server never saw a request
  });

  it("outside a data API request the same calls still work (the block is scoped to the request)", async () => {
    expect((await safeFetch(`${stub.base}/normal`)).ok).toBe(true);
    expect(stub.requests).toHaveLength(1);
  });
});
