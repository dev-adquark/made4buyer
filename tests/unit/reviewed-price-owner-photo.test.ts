import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { runReviewedPriceCheck } from "@/lib/commerce/reviewed-price/check";
import { OWNER_PHOTO_MODE, ownerPhotoAllowed, parseSeedList } from "@/lib/commerce/reviewed-price/mapping";

/**
 * "owner-confirmed-photo": a maker page that refuses the read (HTTP 403) may still give its product
 * the photo the owner confirmed: only on the maker's own listed domain, only while the photo itself
 * loads as an image, never a price, and never for a page that can be read.
 */

const PAGE = "https://www.hydroflask.com/16-oz-all-around-tumbler";
const PHOTO = "https://www.hydroflask.com/media/catalog/product/t/1/t16cpc001_16ozallaroundtumblerpressinlid_black_straighton_1.jpg";
const CDN_PHOTO = "https://cdn.shopify.com/s/files/1/1/files/tumbler.jpg";

type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({
  mapping: {} as Record<string, unknown>,
  page: { ok: false, code: "HTTP_403", reason: "HTTP 403" } as Record<string, unknown>,
  photo: { status: 200, type: "image/jpeg" },
  robots: true,
  judged: null as Record<string, unknown> | null,
  existing: null as Record<string, unknown> | null,
  fetched: [] as string[],
  writes: [] as Array<{ table: string; op: string; data: Record<string, unknown> }>,
}));

vi.mock("@/lib/db", () => {
  const table = (name: string, extra: Record<string, unknown> = {}) => ({
    findMany: async () => [],
    findUnique: async () => null,
    create: async ({ data }: { data: Row }) => (h.writes.push({ table: name, op: "create", data }), { id: `${name}-1`, ...data }),
    update: async ({ data }: { data: Row }) => (h.writes.push({ table: name, op: "update", data }), { id: `${name}-1`, ...data }),
    upsert: async () => ({}),
    deleteMany: async () => ({}),
    ...extra,
  });
  return {
    db: {
      automationSetting: table("automationSetting"),
      commerceProduct: table("commerceProduct", { findUnique: async () => h.existing }),
      commerceOffer: table("commerceOffer"),
      commerceRun: table("commerceRun"),
      commerceRawRecord: table("commerceRawRecord"),
      commerceMatchLog: table("commerceMatchLog"),
      productFact: table("productFact"),
    },
  };
});
vi.mock("@/lib/commerce/audit", () => ({ commerceAudit: async () => {} }));
vi.mock("@/lib/commerce/verification-events", () => ({ recordIdentityDecision: async () => {}, recordPriceChange: async () => {} }));
vi.mock("@/lib/commerce/reviewed-identity", () => ({ REVIEWED_LINK: {}, reviewedProducts: async () => [{ id: "tumbler", name: "16 oz All Around Tumbler", brand: "Hydro Flask" }] }));
vi.mock("@/lib/commerce/reviewed-price/brands", () => ({ reviewedPriceBrands: async () => [{ id: "hf", name: "Hydro Flask", officialDomain: "hydroflask.com", currency: "USD", market: "US" }] }));
vi.mock("@/lib/commerce/reviewed-price/mapping", async (actual) => ({
  ...(await actual<typeof import("@/lib/commerce/reviewed-price/mapping")>()),
  listMappings: async () => [{ productEntityId: "tumbler", url: PAGE, variant: null, photoOnly: true, image: PHOTO, ownerPhoto: true, ...h.mapping }],
  sharesPage: async () => false,
}));
vi.mock("@/lib/commerce/direct-crawl", () => ({ fetchDirectPage: async (url: string) => (h.fetched.push(url), h.page) }));
vi.mock("@/lib/commerce/reviewed-price/judge", () => ({ judgePage: () => h.judged }));
vi.mock("@/lib/net/robots", async (actual) => ({ ...(await actual<typeof import("@/lib/net/robots")>()), checkRobots: async () => ({ allowed: h.robots }) }));
vi.mock("@/lib/net/safe-fetch", () => ({
  safeFetch: async (url: string) => (h.fetched.push(url), { ok: h.photo.status === 200, status: h.photo.status, finalUrl: url, chain: [], headers: { "content-type": h.photo.type } }),
}));

const run = async (dryRun = true) => {
  const published: Array<{ productEntityId: string; image: string | null }> = [];
  const r = await runReviewedPriceCheck("manual", { dryRun, publish: async (c) => void published.push(...c) });
  return { row: r.results[0], published };
};

beforeEach(() => {
  h.mapping = {};
  h.page = { ok: false, code: "HTTP_403", reason: "HTTP 403" };
  h.photo = { status: 200, type: "image/jpeg" };
  h.robots = true;
  h.judged = null;
  h.existing = null;
  h.fetched.length = 0;
  h.writes.length = 0;
});

describe("Owner list mode owner-confirmed-photo", () => {
  it("is photo-only and marks the row; other modes do not", () => {
    const [owner, photo, plain, bad] = parseSeedList([`a,${PAGE},,Hydro Flask,hydroflask.com,${OWNER_PHOTO_MODE},${PHOTO}`, `b,${PAGE},,Hydro Flask,hydroflask.com,photo-only,${PHOTO}`, `c,${PAGE}`, `d,${PAGE},,,,confirmed`].join("\n"));
    expect(owner).toMatchObject({ photoOnly: true, ownerPhoto: true, image: PHOTO });
    expect(owner.error).toBeUndefined();
    expect(photo).toMatchObject({ photoOnly: true, ownerPhoto: false });
    expect(plain).toMatchObject({ photoOnly: false, ownerPhoto: false });
    expect(bad.error).toMatch(/unknown mode/);
  });

  it("accepts only a photo on the maker's own listed domain", () => {
    expect(ownerPhotoAllowed(PHOTO, "hydroflask.com")).toBe(true);
    expect(ownerPhotoAllowed(CDN_PHOTO, "hydroflask.com")).toBe(false); // a shared host: only the page could prove whose photo it is
    expect(ownerPhotoAllowed("https://www.amazon.com/images/tumbler.jpg", "hydroflask.com")).toBe(false);
    expect(ownerPhotoAllowed("https://www.unlisted-maker.example/tumbler.jpg", "unlisted-maker.example")).toBe(false);
    expect(ownerPhotoAllowed(PHOTO.replace("https:", "http:"), "hydroflask.com")).toBe(false);
    expect(ownerPhotoAllowed("https://www.hydroflask.com/media/logo.png", "hydroflask.com")).toBe(false);
    expect(ownerPhotoAllowed(null, "hydroflask.com")).toBe(false);
  });

  it("every such row of the owner's list carries a photo on its maker's own listed domain", () => {
    const rows = parseSeedList(readFileSync("data/commerce/reviewed-product-urls.csv", "utf8")).filter((r) => r.ownerPhoto);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.filter((r) => !r.domain || !ownerPhotoAllowed(r.image, r.domain)).map((r) => r.ref)).toEqual([]);
  });
});

describe("a maker page that refuses the read (HTTP 403)", () => {
  it("gives the owner-confirmed photo, and no price, when the photo itself loads", async () => {
    const { row } = await run();
    expect(row).toMatchObject({ status: "NO_PRICE", image: PHOTO });
    expect(row.reason).toMatch(/refused the read \(HTTP_403\).*no price/);
    expect(row.price).toBeUndefined();
    // One page request, never a second attempt.
    expect(h.fetched.filter((u) => u === PAGE)).toHaveLength(1);
  });

  it("stores the photo with an honest reason and no offer, and publishes it", async () => {
    const { row, published } = await run(false);
    expect(row.status).toBe("NO_PRICE");
    const product = h.writes.find((w) => w.table === "commerceProduct")!;
    expect(product.op).toBe("create");
    expect(product.data.identityReason).toMatch(/^admin-confirmed URL \(reviewed-price-check\): the page refused the read; owner-confirmed photo/);
    expect(product.data.data).toMatchObject({ productImages: [{ src: PHOTO, source: "admin-confirmed" }], offers: [], identityBasis: "owner-confirmed photo" });
    expect(h.writes.find((w) => w.table === "commerceRawRecord")!.data.payload).toMatchObject({ url: PAGE, unread: "HTTP_403" });
    expect(h.writes.some((w) => w.table === "commerceOffer")).toBe(false);
    expect(published).toEqual([{ productEntityId: "tumbler", image: PHOTO }]);
  });

  it("keeps what an earlier read of the page stored", async () => {
    h.existing = { id: "p1", productEntityId: "tumbler", identityStatus: "MATCHED", name: "16 oz All Around™ Tumbler", model: null, mpn: null, sku: null, gtin: null, data: { product: { name: "16 oz All Around™ Tumbler" }, offers: [{ price: 24.95 }], extractionMethod: "x" } };
    await run(false);
    const product = h.writes.find((w) => w.table === "commerceProduct")!;
    expect(product.op).toBe("update");
    expect(product.data.name).toBe("16 oz All Around™ Tumbler");
    expect(product.data.data).toMatchObject({ product: { name: "16 oz All Around™ Tumbler" }, offers: [{ price: 24.95 }], extractionMethod: "x", productImages: [{ src: PHOTO }] });
  });

  it.each([
    ["the row is not marked owner-confirmed-photo", () => (h.mapping = { ownerPhoto: false })],
    ["the row has no photo", () => (h.mapping = { image: null })],
    ["the photo is on a shared image host", () => (h.mapping = { image: CDN_PHOTO })],
    ["the photo is refused too", () => (h.photo = { status: 403, type: "text/html" })],
    ["the photo address answers with a web page", () => (h.photo = { status: 200, type: "text/html" })],
    ["robots.txt disallows the photo", () => (h.robots = false)],
  ])("attaches nothing when %s", async (_name, arrange) => {
    arrange();
    const { row, published } = await run(false);
    expect(row).toMatchObject({ status: "FETCH_FAILED", reason: "HTTP_403: HTTP 403" });
    expect(row.image).toBeUndefined();
    expect(h.writes.filter((w) => w.table !== "automationSetting")).toEqual([]);
    expect(published).toEqual([]);
  });

  it.each(["HTTP_404", "HTTP_500", "ROBOTS_DISALLOWED", "TIMEOUT"])("attaches nothing on %s: only a refusal counts", async (code) => {
    h.page = { ok: false, code, reason: "x" };
    const { row } = await run();
    expect(row.status).toBe("FETCH_FAILED");
    expect(h.fetched).toEqual([PAGE]); // the photo is not even requested
  });
});

describe("a page that can be read is checked as before, whatever the mark", () => {
  const accepted = () => ({ ok: true, basis: "brand+name", price: null, priceReason: "photo-only mapping: no price is taken", record: { canonicalUrl: PAGE, productImages: [{ src: "https://www.hydroflask.com/media/other.jpg", alt: null, source: "og:image" }], product: { name: "16 oz All Around Tumbler" }, offers: [], specs: [] } });

  it("drops the confirmed photo when the page does not name it", async () => {
    h.page = { ok: true, page: { url: PAGE }, html: "<html><body>no photo here</body></html>" };
    h.judged = accepted();
    const { row } = await run();
    expect(row).toMatchObject({ status: "NO_PRICE", image: null });
  });

  it("keeps the confirmed photo when the page names it", async () => {
    h.page = { ok: true, page: { url: PAGE }, html: `<meta property="og:image" content="${PHOTO}">` };
    h.judged = accepted();
    expect((await run()).row).toMatchObject({ status: "NO_PRICE", image: PHOTO });
  });

  it("stays rejected when the page is another product", async () => {
    h.page = { ok: true, page: { url: PAGE }, html: `<img src="${PHOTO}">` };
    h.judged = { ok: false, code: "WRONG_PRODUCT", reason: "the page names another product" };
    const { row } = await run();
    expect(row).toMatchObject({ status: "REJECTED", reason: "WRONG_PRODUCT: the page names another product" });
    expect(row.image).toBeUndefined();
  });
});
