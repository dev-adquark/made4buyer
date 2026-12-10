import "@/app/deals/deals.css";
import SafeImg from "@/components/safe-img";
import { placeholderPath } from "@/lib/pipeline/images";
import type { PriceHit } from "@/lib/price-search/normalize";
import { relativeTime } from "@/lib/public/display";

/**
 * Prices returned by the price engine for a search and the daily product feed: the product photo
 * (always present), name, seller, price, the previous price and saving, rating and category only
 * when stated, when it was checked (only when a time is stated), and a plain link to the seller.
 * Nothing here claims more than the source returned.
 */
export default function PriceSearchResults({ hits }: { hits: PriceHit[] }) {
  if (!hits.length) return null;
  return (
    <ul className="deal-grid" data-price-results="">
      {hits.map((h) => (
        <li key={`${h.url}|${h.price}`}>
          <article className="deal-card">
            {(h.category || h.source) && (
              <div className="dc-top">
                {h.category ? <span className="cat-tag">{h.category}</span> : <span />}
                {h.source && <span className="cat-tag" title={h.source === "live" ? "Fetched live for this search, not stored on this site" : "Already checked and stored on this site"}>{h.source === "live" ? "Live" : "On this site"}</span>}
              </div>
            )}
            <div className="dc-main">
              <SafeImg src={h.image || placeholderPath(null)} fallback={placeholderPath(null)} alt={h.name} width={84} height={84} sizes="84px" responsive={false} fit="contain" loading="lazy" referrerPolicy="no-referrer" />
              <div>
                <h3 style={{ font: "inherit", margin: 0 }}>
                  <span className="dc-title">{h.name}</span>
                </h3>
                <span className="label muted">{h.brand && !h.name.toLowerCase().includes(h.brand.toLowerCase()) ? `${h.brand} · ${h.seller}` : h.seller}</span>
                <span className="dc-price">
                  <span className="visually-hidden">Price </span>
                  {h.priceText}
                </span>
                {h.listPriceText && (
                  <>
                    <span className="dc-was">
                      Was <s>{h.listPriceText}</s>
                    </span>
                    {h.savingPercent !== null && h.savingPercent >= 1 && <span className="dc-save">{`${h.savingPercent}% lower`}</span>}
                  </>
                )}
                {typeof h.rating === "number" && (
                  <span className="small muted">
                    {`${h.rating.toFixed(1)} out of 5`}
                    {typeof h.reviews === "number" && h.reviews > 0 ? ` · ${h.reviews.toLocaleString("en-US")} ratings` : ""}
                  </span>
                )}
                {h.availability && <span className="dc-avail small">{h.availability}</span>}
              </div>
            </div>
            <div className="dc-cta">
              {h.checkedAt ? <span className="small muted">Checked {relativeTime(h.checkedAt)}</span> : <span />}
              <a className="btn primary small" href={h.url} rel="nofollow noopener" target="_blank">
                {`View at ${h.seller}`}
                <span className="visually-hidden"> (opens in a new tab)</span>
              </a>
            </div>
          </article>
        </li>
      ))}
    </ul>
  );
}
