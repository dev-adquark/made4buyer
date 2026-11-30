import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { runReviewedPriceCheck } from "@/lib/commerce/reviewed-price/check";
import { checkOfficialUrl, OFFICIAL_IMAGE_MODE, officialModeImage, pageDomains, parseSeedList } from "@/lib/commerce/reviewed-price/mapping";
import { dealImage } from "@/lib/images/deal-image";
import { ownerImageAllowed } from "@/lib/images/remote-patterns";

/**
 * "official-image": a hand-checked official image for a row whose page cannot pass the product-page
 * checks. The page is never requested; photo only; only the maker's own listed hosts or Icecat
 * (without a query); only while the image loads. Other rows keep every check.
 */

const PAGE = "https://clickup.com/";
const PHOTO = "https://clickup.com/assets/brand/clickup-meta.png";
const ICECAT = "https://images.icecat.biz/img/gallery/abfa.jpg";

type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({
  mapping: {} as Record<string, unknown>,
  photo: { status: 200, type: "image/png", finalUrl: "" },
  robots: true,
  pages: [] as string[],
  fetched: [] as string[],
  writes: [] as Array<{ table: string; op: string; data: Record<string, unknown> }>,
}));

vi.mock("@/lib/db", () => {
  const table = (name: string) => ({
    findMany: async () => [],
    findUnique: async () => null,
    create: async ({ data }: { data: Row }) => (h.writes.push({ table: name, op: "create", data }), { id: `${name}-1`, ...data }),
    update: async ({ data }: { data: Row }) => (h.writes.push({ table: name, op: "update", data }), { id: `${name}-1`, ...data }),
    upsert: async () => ({}),
    deleteMany: async () => ({}),
  });
  return { db: Object.fromEntries(["automationSetting", "commerceProduct", "commerceOffer", "commerceRun", "commerceRawRecord", "commerceMatchLog", "productFact"].map((n) => [n, table(n)])) };
});
vi.mock("@/lib/commerce/audit", () => ({ commerceAudit: async () => {} }));
vi.mock("@/lib/commerce/verification-events", () => ({ recordIdentityDecision: async () => {}, recordPriceChange: async () => {} }));
vi.mock("@/lib/commerce/reviewed-identity", () => ({ REVIEWED_LINK: {}, reviewedProducts: async () => [{ id: "cu", name: "ClickUp", brand: "ClickUp" }] }));
vi.mock("@/lib/commerce/reviewed-price/brands", () => ({ reviewedPriceBrands: async () => [{ id: "b", name: "ClickUp", officialDomain: "clickup.com", currency: "USD", market: "US" }] }));
vi.mock("@/lib/commerce/reviewed-price/mapping", async (actual) => ({
  ...(await actual<typeof import("@/lib/commerce/reviewed-price/mapping")>()),
  listMappings: async () => [{ productEntityId: "cu", url: PAGE, variant: null, photoOnly: true, image: PHOTO, officialImage: true, ...h.mapping }],
  sharesPage: async () => false,
}));
vi.mock("@/lib/commerce/direct-crawl", () => ({ fetchDirectPage: async (url: string) => (h.pages.push(url), { ok: false, code: "HTTP_403", reason: "HTTP 403" }) }));
vi.mock("@/lib/net/robots", async (actual) => ({ ...(await actual<typeof import("@/lib/net/robots")>()), checkRobots: async () => ({ allowed: h.robots }) }));
vi.mock("@/lib/net/safe-fetch", () => ({
  safeFetch: async (url: string) => (h.fetched.push(url), { ok: h.photo.status === 200, status: h.photo.status, finalUrl: h.photo.finalUrl || url, chain: [], headers: { "content-type": h.photo.type } }),
}));

const run = async (dryRun = true) => {
  const published: Array<Record<string, unknown>> = [];
  const r = await runReviewedPriceCheck("manual", { dryRun, publish: async (c) => void published.push(...c) });
  return { row: r.results[0], published };
};

beforeEach(() => {
  h.mapping = {};
  h.photo = { status: 200, type: "image/png", finalUrl: "" };
  h.robots = true;
  h.pages.length = 0;
  h.fetched.length = 0;
  h.writes.length = 0;
});

describe("the official-image rule", () => {
  it("is its own photo-only mode; other modes do not set it", () => {
    const [a, b, c] = parseSeedList([`a,${PAGE},,ClickUp,clickup.com,${OFFICIAL_IMAGE_MODE},${PHOTO}`, `b,${PAGE},,ClickUp,clickup.com,photo-only,${PHOTO}`, `c,${PAGE}`].join("\n"));
    expect(a).toMatchObject({ officialImage: true, photoOnly: true, ownerPhoto: false, image: PHOTO });
    expect(a.error).toBeUndefined();
    expect(b).toMatchObject({ officialImage: false });
    expect(c).toMatchObject({ officialImage: false, photoOnly: false });
  });

  it("allows the maker's own domain, its listed hosts, a listed regional domain and Icecat only", () => {
    expect(ownerImageAllowed(PHOTO, "clickup.com")).toBe(true);
    expect(ownerImageAllowed("https://ic.nordcdn.com/v1/x?X-Nord-Signature=abc", "nordvpn.com")).toBe(true);
    expect(ownerImageAllowed("https://www.fjallravenasia.com/cdn/shop/files/a.png?v=1", "fjallraven.com")).toBe(true);
    expect(ownerImageAllowed(ICECAT, "philips.com")).toBe(true);
    expect(ownerImageAllowed("https://ic.nordcdn.com/v1/x", "clickup.com")).toBe(false); // another maker's host
    expect(ownerImageAllowed("https://www.fjallravenasia.com/a.png", "clickup.com")).toBe(false);
    expect(ownerImageAllowed("https://s3.amazonaws.com/general-assets/monday.png", "monday.com")).toBe(false);
    expect(ownerImageAllowed("https://cdn.shopify.com/s/files/a.png", "fjallraven.com")).toBe(false);
    expect(ownerImageAllowed("https://images.pexels.com/photos/1/a.jpg", "clickup.com")).toBe(false);
    expect(ownerImageAllowed(`${ICECAT}?content_token=x`, "philips.com")).toBe(false);
    expect(ownerImageAllowed(`${ICECAT}?v=1`, "philips.com")).toBe(false);
    expect(ownerImageAllowed(`${PHOTO}?api-token=x`, "clickup.com")).toBe(false);
    expect(ownerImageAllowed(PHOTO.replace("https:", "http:"), "clickup.com")).toBe(false);
    expect(ownerImageAllowed("https://clickup.com/a.svg", "clickup.com")).toBe(false);
    expect(ownerImageAllowed("https://unlisted.example/a.png", "unlisted.example")).toBe(false);
  });

  it("allows a home page and a regional page for these rows only", () => {
    expect(checkOfficialUrl(PAGE, null, ["clickup.com"]).ok).toBe(false);
    expect(checkOfficialUrl(PAGE, null, ["clickup.com"], { allowHome: true }).ok).toBe(true);
    expect(pageDomains("www.usa.philips.com", true)).toContain("philips.com.au");
    expect(pageDomains("www.usa.philips.com")).toEqual(["www.usa.philips.com"]);
  });

  it("shows an Icecat or regional image only when stored by such a row", () => {
    const page = "https://www.philips.com.au/c-p/AC0950_10/x";
    const brand = { officialDomain: "www.usa.philips.com" };
    const stored = (source: string, src = ICECAT) => ({ canonicalUrl: page, brand, data: { productImages: [{ src, source }] } });
    expect(dealImage(stored("owner-official-image"))?.src).toBe(ICECAT);
    expect(dealImage(stored("og:image"))).toBeNull();
    expect(dealImage(stored("og:image", "https://www.philips.com.au/a.jpg"))).toBeNull();
    expect(dealImage({ ...stored("admin-confirmed"), canonicalUrl: "https://www.philips.com/p" })).toBeNull();
    expect(dealImage({ ...stored("owner-official-image", "https://images.pexels.com/a.jpg") })).toBeNull();
  });

  it("every such row of the owner's list passes it", () => {
    const rows = parseSeedList(readFileSync("data/commerce/reviewed-product-urls.csv", "utf8")).filter((r) => r.officialImage);
    expect(rows.length).toBeGreaterThanOrEqual(11);
    const bad = rows.filter((r) => !r.domain || !officialModeImage(r.image, r.domain) || !checkOfficialUrl(r.url, r.variant, pageDomains(r.domain, true), { allowHome: true }).ok);
    expect(bad.map((r) => r.ref)).toEqual([]);
    expect(readFileSync("data/commerce/reviewed-product-urls.csv", "utf8")).not.toMatch(/(content|api)[-_]token=/i);
  });
});

describe("the check on an official-image row", () => {
  it("requests only the image and gives a photo, never a price", async () => {
    const { row } = await run();
    expect(row).toMatchObject({ status: "NO_PRICE", image: PHOTO });
    expect(row.price).toBeUndefined();
    expect(h.pages).toEqual([]);
    expect(h.fetched).toEqual([PHOTO]);
  });

  it("stores the photo with an honest reason, no offer and no spec, and publishes it", async () => {
    const { published } = await run(false);
    const product = h.writes.find((w) => w.table === "commerceProduct")!;
    expect(product.data.identityReason).toMatch(/^admin-confirmed URL \(reviewed-price-check\): the page is not read; owner-confirmed official image/);
    expect(product.data.data).toMatchObject({ productImages: [{ src: PHOTO, source: "owner-official-image" }], offers: [] });
    expect(h.writes.some((w) => w.table === "commerceOffer" || w.table === "productFact")).toBe(false);
    expect(published).toEqual([{ productEntityId: "cu", image: PHOTO, officialImage: true }]);
  });

  it.each([
    ["the image is on a host not allowed for the maker", () => (h.mapping = { image: "https://images.pexels.com/photos/1/a.jpg" })],
    ["the row has no image", () => (h.mapping = { image: null })],
    ["the address answers with a web page", () => (h.photo = { status: 200, type: "text/html", finalUrl: "" })],
    ["the image is refused", () => (h.photo = { status: 403, type: "text/html", finalUrl: "" })],
    ["it redirects to another host", () => (h.photo = { status: 200, type: "image/png", finalUrl: "https://elsewhere.example/a.png" })],
    ["robots.txt disallows it", () => (h.robots = false)],
  ])("attaches nothing when %s", async (_name, arrange) => {
    arrange();
    const { row, published } = await run(false);
    expect(row.status).toBe("FETCH_FAILED");
    expect(row.reason).toMatch(/^IMAGE_UNAVAILABLE/);
    expect(h.pages).toEqual([]);
    expect(h.writes.filter((w) => w.table !== "automationSetting")).toEqual([]);
    expect(published).toEqual([]);
  });

  it("without the mode, the same row is judged by its page as before", async () => {
    h.mapping = { officialImage: false, url: "https://clickup.com/product" };
    const { row } = await run();
    expect(row).toMatchObject({ status: "FETCH_FAILED", reason: "HTTP_403: HTTP 403" });
    expect(h.pages).toEqual(["https://clickup.com/product"]);
    expect(h.fetched).toEqual([]);
  });
});
