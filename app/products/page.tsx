import type { Metadata } from "next";
import Breadcrumbs from "@/components/breadcrumbs";
import EmptyState from "@/components/empty-state";
import PriceSearchResults from "@/components/price-search-results";
import { mirrorApifyProducts } from "@/lib/feed/fallback";
import { latestFeedProducts } from "@/lib/feed/products";
import { prerenderNeedsDatabase } from "@/lib/public/isr";
import "@/app/deals/deals.css";

/** Products published from visitors' searches (lib/feed/live-publish.ts) and the site's own checked offers. Cached for an hour. */
export const revalidate = 3600;

export const metadata: Metadata = {
  title: "New products",
  description: "Products found by searches on the site, with the price and seller as last seen.",
  alternates: { canonical: "/products" },
  // Price listings change daily and carry no editorial content: kept out of search results.
  robots: { index: false, follow: true },
};

export default async function Products() {
  await prerenderNeedsDatabase();
  let products = await latestFeedProducts().catch(() => []);
  // Nothing from the price API yet (a fresh deploy makes no API call): show the products the site already holds,
  // read from its own database (the Apify engine's checked offers). No external call is made here.
  if (!products.length) {
    await mirrorApifyProducts().catch(() => null);
    products = await latestFeedProducts().catch(() => []);
  }
  return (
    <main className="deals-page">
      <section className="page-hero">
        <div className="wrap">
          <div className="ph-top">
            <Breadcrumbs items={[{ name: "Home", href: "/" }, { name: "New products", href: "/products" }]} />
          </div>
          <h1>New products.</h1>
          <p className="lede">Products appear here when a search on the site finds them, and their price is refreshed when they are found again. Each shows the price and seller as last seen, and when. Prices change; check the seller’s page before buying.</p>
        </div>
      </section>
      <section className="section" aria-label="New products">
        <div className="wrap">
          {products.length ? (
            <PriceSearchResults hits={products} />
          ) : (
            <EmptyState title="No products yet" label="Products">
              Products appear here after a search on the site finds them.
            </EmptyState>
          )}
        </div>
      </section>
    </main>
  );
}
