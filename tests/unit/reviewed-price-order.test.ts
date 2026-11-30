import { beforeEach, describe, expect, it, vi } from "vitest";
import { runReviewedPriceCheck } from "@/lib/commerce/reviewed-price/check";
import { turnOrder } from "@/lib/commerce/reviewed-price/order";

/** Every mapped product gets its turn in a time-limited run: never-checked first, then longest unchecked. */

const h = vi.hoisted(() => ({ marks: new Map<string, string>(), read: [] as string[], hang: new Set<string>(), delay: new Map<string, number>() }));
const ids = ["a-priced", "b-photo", "c-priced"];

vi.mock("@/lib/db", () => ({
  db: {
    automationSetting: {
      findMany: async () => [...h.marks].map(([key, value]) => ({ key, value })),
      upsert: async ({ where, create }: { where: { key: string }; create: { value: string } }) => h.marks.set(where.key, create.value),
    },
    commerceProduct: { findMany: async () => [] },
    commerceOffer: { findMany: async () => [] },
  },
}));
vi.mock("@/lib/commerce/reviewed-identity", () => ({ REVIEWED_LINK: {}, reviewedProducts: async () => ids.map((id) => ({ id, name: id, brand: "Acme" })) }));
vi.mock("@/lib/commerce/reviewed-price/brands", () => ({ reviewedPriceBrands: async () => [{ id: "acme", name: "Acme", officialDomain: "acme.example" }] }));
vi.mock("@/lib/commerce/reviewed-price/mapping", () => ({
  CONFIRMED_REASON: "confirmed",
  checkOfficialUrl: (url: string) => ({ ok: true, url, variant: null }),
  listMappings: async () => ids.map((id) => ({ productEntityId: id, url: `https://acme.example/${id}`, variant: null, photoOnly: id === "b-photo" })),
  pageDomains: (domain: string) => [domain],
  sharesPage: async () => false,
}));
vi.mock("@/lib/commerce/direct-crawl", () => ({
  fetchDirectPage: (url: string) => {
    const id = url.split("/").pop()!;
    h.read.push(id);
    const failed = { ok: false, code: "HTTP", reason: "status 500" };
    return h.hang.has(id) ? new Promise(() => {}) : new Promise((r) => setTimeout(() => r(failed), h.delay.get(id) ?? 0));
  },
}));

const run = async (day: number, opts: { dryRun?: boolean; budgetMs?: number } = {}) => {
  h.read.length = 0;
  await runReviewedPriceCheck("cron", { now: new Date(Date.UTC(2026, 0, day)), ...opts });
  return [...h.read];
};

beforeEach(() => {
  h.marks.clear();
  h.hang.clear();
  h.delay.clear();
});

describe("reviewed-price turn order", () => {
  it("puts the never-checked first, then the longest unchecked, whatever the page can state", () => {
    const t = (id: string, lastChecked: number, photoOnly = false) => ({ identity: { id }, lastChecked, photoOnly });
    expect([t("new-price", 9), t("old-price", 5), t("never-photo", 0, true), t("never-price", 0)].sort(turnOrder).map((x) => x.identity.id)).toEqual(["never-price", "never-photo", "old-price", "new-price"]);
  });

  it("moves a page that was read, even a failed one, behind those not reached", async () => {
    h.delay.set("a-priced", 120);
    h.hang.add("c-priced");
    // One site, one request at a time: "c" starts late and is cut off, "b" is never reached.
    expect(await run(1, { budgetMs: 200 })).toEqual(["a-priced", "c-priced"]);
    expect([...h.marks.keys()]).toEqual(["reviewed-price-checked:a-priced"]);
    h.hang.clear();
    h.delay.clear();
    expect(await run(8)).toEqual(["c-priced", "b-photo", "a-priced"]);
  });

  it("moves back a page that outlasts a whole run, so it cannot hold the head of the queue", async () => {
    h.hang.add("a-priced");
    expect(await run(1, { budgetMs: 100 })).toEqual(["a-priced"]);
    h.hang.clear();
    expect((await run(8))[2]).toBe("a-priced");
  });

  it("marks nothing in a dry run", async () => {
    await run(1, { dryRun: true });
    expect(h.marks.size).toBe(0);
  });
});
