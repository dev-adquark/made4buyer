import { afterEach, describe, expect, it, vi } from "vitest";
import { config } from "@/lib/config";
import { apifyRunQuery } from "@/lib/ops/api-guard";
import { productFeedReservation, reserveDailySpend } from "@/lib/ops/daily-ledger";
import { withEnv } from "../support/env";

// No database in this file: every ledger read and write fails.
vi.mock("@/lib/db", () => {
  const down = async () => {
    throw new Error("database down");
  };
  return { db: { $queryRaw: down, $executeRaw: down, priceSearchUsage: { findUnique: down } } };
});

let restore: (() => void) | undefined;
afterEach(() => restore?.());

describe("paid API limits", () => {
  it("the daily limit is $5 and can only be lowered; live search can only be equal or lower", () => {
    restore = withEnv({ TOTAL_PAID_DAILY_CAP_USD: undefined, PRICE_SEARCH_DAILY_CAP_USD: undefined });
    expect(config.paid.totalDailyCapUsd()).toBe(5);
    restore();
    restore = withEnv({ TOTAL_PAID_DAILY_CAP_USD: "50", PRICE_SEARCH_DAILY_CAP_USD: "40" });
    expect([config.paid.totalDailyCapUsd(), config.priceSearch.dailyCapUsd()]).toEqual([5, 5]);
    restore();
    restore = withEnv({ TOTAL_PAID_DAILY_CAP_USD: "2", PRICE_SEARCH_DAILY_CAP_USD: "4" });
    expect(config.priceSearch.dailyCapUsd()).toBe(2);
  });

  it("cost estimates cannot be set to zero or below the known price", () => {
    restore = withEnv({ PRICE_SEARCH_COST_PER_RESULT_USD: "0", PRODUCT_FEED_COST_PER_RESULT_USD: "0", KEYWORD_TO_BLOG_CALL_COST_USD: "0", REWRITE_CALL_COST_USD: "0" });
    expect([config.priceSearch.costPerResultUsd(), config.productFeed.costPerResultUsd(), config.paid.keywordToBlogCallUsd(), config.paid.rewriteCallUsd()]).toEqual([0.0035, 0.0035, 0.5, 0.15]);
  });

  it("the product feed page is sized so a full answer costs no more than its reservation", () => {
    expect(productFeedReservation()).toMatchObject({ limit: 500, usd: 1.75 });
    restore = withEnv({ PRODUCT_FEED_COST_PER_RESULT_USD: "0.01" });
    const r = productFeedReservation();
    expect(r.limit).toBe(175);
    expect(r.usd).toBeLessThanOrEqual(1.75);
  });

  it("an Apify run gets a fixed maximum charge and a timeout whose compute that maximum pays for", () => {
    restore = withEnv({ APIFY_MEMORY_MB: undefined, APIFY_USD_PER_COMPUTE_UNIT: undefined });
    for (const [max, asked] of [[0.25, 1800], [0.5, 1800], [1, 7200]] as const) {
      const q = apifyRunQuery(max, asked);
      expect(q.get("maxTotalChargeUsd")).toBe(String(max));
      expect((Number(q.get("timeout")) / 3600) * 2 * 0.4).toBeLessThanOrEqual(max);
    }
    expect(apifyRunQuery(0.25, 1800).get("timeout")).toBe("900");
  });

  it("fails closed: with an unreadable ledger a paid call is refused", async () => {
    expect(await reserveDailySpend({ usd: 0.01, api: "rewrite" })).toMatchObject({ ok: false, code: "BUDGET_UNVERIFIED" });
  });
});
