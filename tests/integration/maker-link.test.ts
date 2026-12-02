import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PlainLinks } from "@/components/where-to-buy";
import { recordPageOutcome } from "@/lib/commerce/reviewed-price/page-gone";
import { db } from "@/lib/db";
import { runIngestion } from "@/lib/pipeline/ingest";
import { loadMakerLink } from "@/lib/public/maker-link";
import { seedTaxonomy } from "@/lib/taxonomy/persist";
import { resetDb } from "../support/db";
import { withEnv } from "../support/env";

let restore: () => void;
const body = "The Framework Laptop 13 is a repairable ultraportable with swappable ports, a bright 2.8K display and solid battery life. We tested it for two weeks of daily work and travel.";
const none = { domains: [] as string[], urls: [] as string[] };

beforeAll(async () => {
  await seedTaxonomy();
  restore = withEnv({ CONTENT_API_URL: undefined, AUTO_PUBLISH_ENABLED: undefined });
});
afterAll(() => restore());
beforeEach(() => resetDb());

async function review() {
  await runIngestion({ trigger: "test", source: "apify:example", items: [{ id: "fw13", title: "Framework Laptop 13 review", body, summary: "A repairable laptop that is easy to upgrade.", url: "https://reviews.example.test/reviews/fw13", productName: "Framework Laptop 13", brand: "Framework", category: "laptops", publishedAt: new Date(Date.now() - 86_400_000).toISOString() }] });
  const r = await db.normalizedReview.findFirstOrThrow({ where: { sourceId: "fw13" } });
  const primary = await db.contentEntity.findFirstOrThrow({ where: { normalizedReviewId: r.id, role: "PRIMARY" } });
  return { r, pid: primary.productEntityId, ref: { id: r.id, slug: r.slug, categorySlug: r.categorySlug } };
}
const setting = (key: string, value: unknown) => db.automationSetting.create({ data: { key, value: JSON.stringify(value), updatedBy: "test" } });

describe("loadMakerLink", () => {
  it("a review with no offers and no stored page has no maker link; the page then renders no link block", async () => {
    const { ref } = await review();
    expect(await loadMakerLink(ref, none)).toBeNull();
    expect(renderToStaticMarkup(createElement(PlainLinks, { links: [], hasOffers: false }))).toBe("");
  });

  it("uses the stored mapping, renders as a plain link, and prefers it over the automatic row", async () => {
    const { ref, pid } = await review();
    await setting(`reviewed-price-auto:${pid}`, { url: "https://frame.work/auto" });
    expect((await loadMakerLink(ref, none))?.source).toBe("auto");
    await setting(`reviewed-price-url:${pid}`, { url: "https://frame.work/products/laptop13?country=US&utm_source=x", photoOnly: true });
    const l = await loadMakerLink(ref, none);
    expect(l).toMatchObject({ url: "https://frame.work/products/laptop13?country=US", source: "mapping", label: expect.stringMatching(/^Buy at the maker \(frame\.work\)$/) });
    const html = renderToStaticMarkup(createElement(PlainLinks, { links: [l!], hasOffers: false }));
    expect(html).toContain('rel="nofollow noopener" target="_blank"');
    expect(html).not.toMatch(/\/go\/|\$\d/);
  });

  it("hides a page the weekly check recorded gone (404, 410, DNS) and keeps it after a 403 or a working read", async () => {
    const { ref, pid } = await review();
    const url = "https://frame.work/products/laptop13";
    await setting(`reviewed-price-url:${pid}`, { url });
    const at = new Date();
    await recordPageOutcome(pid, url, "HTTP_403", at);
    expect(await loadMakerLink(ref, none)).not.toBeNull();
    await recordPageOutcome(pid, url, "HTTP_404", at);
    expect(await loadMakerLink(ref, none)).toBeNull();
    await recordPageOutcome(pid, url, "HTTP_403", at); // not gone: the record stays until a working read
    expect(await loadMakerLink(ref, none)).toBeNull();
    await recordPageOutcome(pid, url, null, at);
    expect(await db.automationSetting.count({ where: { key: { startsWith: "reviewed-price-gone:" } } })).toBe(0);
    expect(await loadMakerLink(ref, none)).not.toBeNull();
    for (const code of ["HTTP_410", "DNS_FAILURE"]) {
      await recordPageOutcome(pid, url, code, at);
      expect(await loadMakerLink(ref, none), code).toBeNull();
      await recordPageOutcome(pid, url, null, at);
    }
    // A record about an older page does not hide a page an admin has since replaced.
    await recordPageOutcome(pid, "https://frame.work/old", "HTTP_404", at);
    expect(await loadMakerLink(ref, none)).not.toBeNull();
  });

  it("hides a page whose offer link the link check found broken", async () => {
    const { ref, pid } = await review();
    const url = "https://frame.work/products/laptop13";
    await setting(`reviewed-price-url:${pid}`, { url });
    const product = await db.commerceProduct.create({ data: { canonicalUrl: url, name: "Framework Laptop 13", productEntityId: pid, identityStatus: "MATCHED", observedAt: new Date() } });
    await db.commerceOffer.create({ data: { productId: product.id, seller: "Framework", sellerType: "MANUFACTURER", destinationUrl: url, price: 999, currency: "USD", availability: "InStock", observedAt: new Date(), linkStatus: "BROKEN" } });
    expect(await loadMakerLink(ref, none)).toBeNull();
    await db.commerceOffer.updateMany({ data: { linkStatus: "BLOCKED" } });
    expect(await loadMakerLink(ref, none)).not.toBeNull();
  });

  it("does not repeat a domain an offer or plain link already covers (the offer keeps its /go/ link)", async () => {
    const { ref, pid } = await review();
    await setting(`reviewed-price-url:${pid}`, { url: "https://frame.work/products/laptop13" });
    expect(await loadMakerLink(ref, { domains: ["frame.work"], urls: [] })).toBeNull();
    expect(await loadMakerLink(ref, { domains: ["amazon.com"], urls: [] })).not.toBeNull();
  });

  it("an unreadable store never breaks the page", async () => {
    expect(await loadMakerLink({ id: "missing", slug: "missing", categorySlug: null }, none)).toBeNull();
  });
});
