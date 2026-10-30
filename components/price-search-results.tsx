import "@/app/deals/deals.css";
import type { PriceHit } from "@/lib/price-search/normalize";
import { relativeTime } from "@/lib/public/display";

/**
 * Prices returned by the price engine for a search: product, seller, price, the previous price and
 * saving only when the engine states them, when it checked (only when it states a time), and a plain
 * link to the seller. Nothing here claims more than the engine returned.
 */
export default function PriceSearchResults({ hits }: { hits: PriceHit[] }) {
  if (!hits.length) return null;
  return (
    <ul className="deal-grid" data-price-results="">
      {hits.map((h) => (
        <li key={`${h.url}|${h.price}`}>
          <article className="deal-card no-media">
            <div className="dc-main">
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
