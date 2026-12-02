import { ActionForm, Badge, Stat, when } from "@/components/admin-ui";
import Flash from "@/components/flash";
import { param, requireAdminPage, type SearchParams } from "@/lib/admin/guard";
import { AUTO_PREFIX, listAutoRows } from "@/lib/commerce/reviewed-price/auto-rows";
import { listMappings, MAPPING_PREFIX } from "@/lib/commerce/reviewed-price/mapping";
import { GONE_PREFIX, isGoneRecord } from "@/lib/commerce/reviewed-price/page-gone";
import { db } from "@/lib/db";
import { config } from "@/lib/config";
import { csvCandidates, isSoftwareCategory, makerLinkFor, storedCandidates } from "@/lib/public/maker-link";
import { freshOffersForReviews, priceMaxAgeMs } from "@/lib/public/offers";

export const dynamic = "force-dynamic";
export const metadata = { title: "Reviewed prices" };

const API = "/api/admin/commerce/reviewed-prices";
const PAGE = "/admin/commerce/reviewed-prices";

/** Admin → Reviewed prices: confirm the official product page of each reviewed product that has no current price. */
export default async function ReviewedPricesPage({ searchParams }: { searchParams: SearchParams }) {
  await requireAdminPage();
  const sp = await searchParams;
  const autoRows = await listAutoRows();
  const [links, mappings] = await Promise.all([
    db.contentEntity.findMany({ where: { role: "PRIMARY", review: { status: "PUBLISHED", kind: "REVIEW" } }, select: { productEntityId: true, review: { select: { id: true, slug: true, productName: true, categorySlug: true } }, entity: { select: { name: true, brand: true } } }, orderBy: [{ entity: { brand: "asc" } }, { entity: { name: "asc" } }] }),
    listMappings(),
  ]);
  const offers = await freshOffersForReviews(links.map((l) => l.review.id));
  const mapped = new Map(mappings.map((m) => [m.productEntityId, m]));
  const priced = new Set(links.filter((_, i) => offers[i].some((o) => o.price != null)).map((l) => l.productEntityId));
  const seen = new Set<string>();
  const products = links.filter((l) => !seen.has(l.productEntityId) && Boolean(seen.add(l.productEntityId)));
  // "Buy link shown": a priced offer, or the maker's own page (the same builder the public review uses; derived, nothing stored).
  const settings = await db.automationSetting.findMany({ where: { key: { startsWith: GONE_PREFIX } }, select: { key: true, value: true } });
  const stored = new Map<string, string>([...settings.map((r) => [r.key, r.value] as const), ...mappings.map((m) => [MAPPING_PREFIX + m.productEntityId, JSON.stringify({ url: m.url, officialImage: m.officialImage })] as const), ...autoRows.map((a) => [AUTO_PREFIX + a.productEntityId, JSON.stringify({ url: a.url })] as const)]);
  const goneUrl = (id: string) => {
    try {
      const v = JSON.parse(stored.get(GONE_PREFIX + id) ?? "") as Record<string, unknown>;
      return isGoneRecord(v) ? [v.url] : [];
    } catch {
      return [];
    }
  };
  const buyLink = new Map(products.map((l) => [l.productEntityId, priced.has(l.productEntityId) ? "OFFER" : makerLinkFor({ software: isSoftwareCategory(l.review.categorySlug), candidates: [...storedCandidates(stored, l.productEntityId), ...csvCandidates(l.review.slug)], goneUrls: goneUrl(l.productEntityId), siteUrl: config.siteUrl() }) ? "MAKER" : "NONE"]));
  const shown = [...buyLink.values()].filter((v) => v !== "NONE").length;
  const rows = products.filter((l) => mapped.has(l.productEntityId) || !priced.has(l.productEntityId));

  return (
    <>
      <h1>Reviewed prices</h1>
      <Flash ok={param(sp, "ok")} error={param(sp, "error")} />
      <p>
        Confirm the maker&rsquo;s own page for a reviewed product. The weekly free check reads it once and shows the price and maker photo only when the page is exactly that product. A price shows for {priceMaxAgeMs() / 3_600_000} hours after the
        check, so with a weekly check it is hidden for the rest of the week.
      </p>
      <div className="stats">
        <Stat label="Reviewed products" value={products.length} />
        <Stat label="With a current price" value={priced.size} />
        <Stat label="Confirmed URLs" value={mappings.length} />
        <Stat label="Found automatically" value={autoRows.length} />
        <Stat label="Buy link shown" value={`${shown} of ${products.length}`} />
      </div>
      <p className="small">
        Pages found automatically ({autoRows.length}) need no action: the weekly check searches each review without a page, keeps only a page that passes the same strict checks, and drops it when it stops passing. Your rows always win.
      </p>
      <p className="small">
        Run the check from Admin → Jobs: <code>reviewed-price-check-dry</code> reports only; <code>reviewed-price-check</code> saves.
      </p>

      <h2>Owner list</h2>
      <p className="small">
        The checked list shipped with the site (<code>data/commerce/reviewed-product-urls.csv</code>): creates the missing brands it names (disabled, so no paid crawl ever picks them up; the free check still reads them), sets a row&rsquo;s brand on a reviewed product that has none when its review names that brand, then saves its confirmed pages. Nothing is fetched, and running it again changes nothing. Start with the dry run.
      </p>
      <form action={API} method="post">
        <input type="hidden" name="returnTo" value={PAGE} />
        <div className="btnrow">
          <button className="btn small" type="submit" name="action" value="owner-list-check">
            Owner list: dry run
          </button>
          <button className="btn small" type="submit" name="action" value="owner-list">
            Owner list: apply
          </button>
        </div>
      </form>

      <h2>Import a list</h2>
      <form action={API} method="post">
        <input type="hidden" name="returnTo" value={PAGE} />
        <label htmlFor="rp-list">One per line: review-slug,https://official-page,variant,brand,domain,photo-only,https://photo (all after the page optional)</label>
        <textarea id="rp-list" name="list" rows={6} required maxLength={100_000} style={{ width: "100%" }} />
        <div className="btnrow">
          <button className="btn small" type="submit" name="action" value="import-check">
            Dry run
          </button>
          <button className="btn small" type="submit" name="action" value="import">
            Import valid rows
          </button>
        </div>
      </form>

      <h2>Products without a current price, and confirmed URLs</h2>
      <div style={{ overflowX: "auto" }}>
        <table>
          <thead>
            <tr>
              <th>Product</th>
              <th>Price</th>
              <th>Buy link shown</th>
              <th>Official page</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((l) => {
              const m = mapped.get(l.productEntityId);
              return (
                <tr key={l.productEntityId}>
                  <td>
                    <strong>{l.entity.name}</strong>
                    <div className="muted small">
                      {l.entity.brand ?? "no brand"} · {l.review.slug}
                    </div>
                  </td>
                  <td>
                    <Badge value={priced.has(l.productEntityId) ? "CURRENT" : "NONE"} tone={priced.has(l.productEntityId) ? "ok" : "warn"} />
                  </td>
                  <td>
                    <Badge value={buyLink.get(l.productEntityId) ?? "NONE"} tone={buyLink.get(l.productEntityId) === "NONE" ? "warn" : "ok"} />
                  </td>
                  <td>
                    {m && (
                      <div className="small" style={{ wordBreak: "break-all" }}>
                        {m.url}
                        {m.variant ? ` · variant ${m.variant}` : ""}
                        {m.photoOnly ? " · photo only" : ""}
                        {m.pageName ? ` · page name "${m.pageName}"` : ""}
                        {m.image ? <div className="muted">photo {m.image}</div> : null}
                        <div className="muted">confirmed {when(m.addedAt)}</div>
                        <ActionForm action={API} fields={{ action: "remove", product: l.productEntityId }} label="Remove URL" returnTo={PAGE} />
                      </div>
                    )}
                    {!m && (
                      <form action={API} method="post" className="inline-form">
                        <input type="hidden" name="returnTo" value={PAGE} />
                        <input type="hidden" name="action" value="add" />
                        <input type="hidden" name="product" value={l.productEntityId} />
                        <input name="url" type="url" required maxLength={2000} placeholder="https://…" aria-label={`Official product URL for ${l.entity.name}`} />
                        <input name="variant" maxLength={120} placeholder="Variant (optional)" aria-label={`Variant for ${l.entity.name}`} />
                        <input name="image" type="url" maxLength={2000} placeholder="Exact photo URL (optional)" aria-label={`Official photo URL for ${l.entity.name}`} />
                        <label className="small">
                          <input name="photoOnly" type="checkbox" value="1" /> Photo only
                        </label>
                        <button className="btn small" type="submit">
                          Add URL
                        </button>
                      </form>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}
