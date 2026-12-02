import { prerender } from "react-dom/static";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The page runs outside Next here: the data cache is a pass-through and there is no router.
vi.mock("next/cache", () => ({ unstable_cache: <T>(fn: T) => fn, revalidatePath: () => undefined, revalidateTag: () => undefined }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  usePathname: () => "/search",
  useRouter: () => ({ push: () => undefined, replace: () => undefined, prefetch: () => undefined }),
  useSearchParams: () => new URLSearchParams(),
}));

import { seedTaxonomy } from "@/lib/taxonomy/persist";
import { resetDb } from "../support/db";
import { withEnv } from "../support/env";
import { miniStub, type StubReply } from "../support/mini-stub";

const { SearchView } = await import("@/app/search/search-view");

let reply: () => StubReply = () => ({ body: { results: [] } });
let stub: Awaited<ReturnType<typeof miniStub>>;
let restore: () => void;

beforeAll(async () => {
  await seedTaxonomy();
  stub = await miniStub(() => reply());
  restore = withEnv({ UNSAFE_ALLOW_LOOPBACK_FOR_TESTS: "true", PRICE_SEARCH_API_URL: `${stub.base}/search`, PRICE_SEARCH_API_KEY: "price-secret-value-123", PRICE_SEARCH_CACHE_SECONDS: "0" });
});
afterAll(async () => {
  restore();
  await stub.close();
});
beforeEach(() => resetDb());

async function html(q: string, type: "DEALS" | null = null) {
  const { prelude } = await prerender(await SearchView({ q, type, live: true }));
  const reader = prelude.getReader();
  let out = "";
  const decoder = new TextDecoder();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    out += decoder.decode(value, { stream: true });
  }
  return out;
}

describe("/search shows the price engine's results", () => {
  it("a request that is not a visitor's own search (live false: crawler, prefetch) never calls the engine", async () => {
    reply = () => ({ body: { results: [{ name: "Framework Laptop 13", price: 1049, currency: "USD", url: "https://frame.work/products/laptop13", seller: "Framework", image: "https://frame.work/img/laptop13.jpg" }] } });
    stub.requests.length = 0;
    const { prelude } = await prerender(await SearchView({ q: "framework laptop", type: null }));
    await prelude.getReader().read();
    expect(stub.requests).toHaveLength(0);
  });

  it("renders a Prices group with the product, price, seller link, and no key", async () => {
    reply = () => ({ body: { results: [{ name: "Framework Laptop 13", price: 1049, list_price: 1199, currency: "USD", url: "https://frame.work/products/laptop13", seller: "Framework", availability: "In stock", image: "https://frame.work/img/laptop13.jpg", rating: 4.5, reviews: 1203, category: "Laptops" }] } });
    const text = await html("framework laptop");
    expect(text).toContain("Prices");
    expect(text).toContain("Framework Laptop 13");
    expect(text).toContain("$1,049.00");
    expect(text).toContain("$1,199.00");
    expect(text).toMatch(/href="https:\/\/frame\.work\/products\/laptop13"[^>]*rel="nofollow noopener"/);
    expect(text).toContain("View at Framework");
    expect(text).not.toContain("price-secret-value-123");
    expect(text).not.toContain("Nothing published or verified matches");
  });

  it("shows the Deals filter results too, and nothing when the engine has no result", async () => {
    reply = () => ({ body: { results: [] } });
    const text = await html("zzzz nothing here", "DEALS");
    expect(text).not.toContain('id="p-title"');
    expect(text).toContain("Nothing published or verified matches");
  });

  it("an unreachable engine never breaks the page", async () => {
    reply = () => ({ status: 500, body: {} });
    const text = await html("framework laptop");
    expect(text).not.toContain('id="p-title"');
    expect(text).toContain("Results for");
  });
});
