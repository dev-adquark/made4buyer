import type { Metadata } from "next";
import Link from "next/link";
import { affiliateProviderActive } from "@/lib/affiliate/provider";
import { priceWindowLabel } from "@/lib/config";

export const metadata: Metadata = { title: "Methodology", description: "How Made4Buyers pages are produced: sources, AI rewriting, automated checks, prices, links, images and the limits of each.", alternates: { canonical: "/methodology" } };

/** Describes only what the code does (lib/pipeline, lib/commerce, lib/price-search, lib/images). Change it when they change. */
export default function Methodology() {
  const priceWindow = priceWindowLabel();
  return (
    <main className="section doc-page">
      <div className="narrow prose">
        <h1>Methodology</h1>
        <p className="lede">How pages on Made4Buyers are produced, what is checked automatically, and what is not checked. We do not test products ourselves.</p>
        <h2>Reviews</h2>
        <p>We collect published third-party reviews from the sources we have configured. Where we are not licensed to republish a source’s text, an AI model rewrites the review in neutral, third-person wording, and it is held back until that rewrite exists. A rewrite is rejected if it is written in the first person or shares too many five-word phrases with the original. Text we are licensed to republish can appear as supplied.</p>
        <p>The similarity check compares wording only. It does not confirm that the rewritten facts are correct.</p>
        <h2>Checks before publishing</h2>
        <p>An automated gate checks that a new review has a publication date from its source and is recent enough, has a title, summary and body of a minimum length, is filed in a category, has its product details extracted and, for a comparison, names at least two products. Publishing is automatic: no person routinely reviews a page before it goes live.</p>
        <h2>Scores</h2>
        <p>We do not assign our own review scores. A rewritten review shows no score. A review that is not rewritten may show a score its source gave.</p>
        <h2>AI articles</h2>
        <p>Some articles are written by an AI writing tool and published automatically. They are not reviewed by a person, they are not hands-on reviews and they are never rated. Treat test results, prices and statistics in them as unverified.</p>
        <h2>Prices</h2>
        <p>Prices come from makers’ and retailers’ product pages and from a price search service. A price on a review or deal page read from a maker’s or retailer’s page is shown only while it was checked within the last {priceWindow}, and each shows when it was checked. A price whose stated offer end date has passed is not shown. Scheduled checks currently run weekly, so a price that is not confirmed again drops off.</p>
        <p>Price-search listings are separate from those price cards. They appear on the New products page, in search and in Find my match, and show the price as last seen by the price search service or by our own checks of makers’ pages, which can be days or weeks old. A checked time is shown where one is known. Always confirm the price at the seller.</p>
        <h2>Links</h2>
        <p>Offer links are checked on a schedule. A link found broken, unreachable or redirecting to another site is hidden. A link that has not been checked yet, or whose site refuses automated checks, can still be shown.</p>
        <h2>Images</h2>
        <p>Product reviews, product pages, the price cards on review and deal pages and the comparison tool are limited to a photo of that exact product: from the maker’s or a matching retailer’s product page, a freely licensed Wikimedia Commons photo, or a licensed image supplied with the source. Where we have no such photo, or it stops loading, they show an “Image unavailable” placeholder. Guides and other articles about a topic may show a stock photo that matches the topic, labelled “Representative photo” and credited; it does not show a specific product. Category panels use stock photos to illustrate the category. Price-search listings show the photo that came with the listing; we do not check that it shows that exact product. For software, and for a few products whose own page our checks cannot use, the picture is an official image picked by hand: from the maker’s website or image host, an official distributor or regional site, or the maker’s product photo in the Icecat catalogue. For software it can be a screenshot or a promotional banner. Only the picture is taken from there, never a price. Other matching of photos to products is automated. Either can be wrong.</p>
        <h2>Affiliate links</h2>
        <p>
          {affiliateProviderActive() ? "Some retailer links are affiliate links, and we may earn a commission from them." : "We do not currently use an affiliate program, so we earn nothing from retailer links."} See the <Link href="/disclosure">affiliate disclosure</Link>.
        </p>
        <h2>Corrections</h2>
        <p>
          To report an error, <Link href="/contact">contact us</Link> and include the page address.
        </p>
        <h2>Limitations</h2>
        <p>Automated collection, rewriting, product matching and filing can be wrong or out of date. Missing information stays missing. Check the maker’s and seller’s own pages before you buy.</p>
      </div>
    </main>
  );
}
