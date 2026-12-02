import type { ReactNode } from "react";

/**
 * The plain "Where to buy" links of a review and the "Where to get each tool" list of a comparison.
 * Plain direct links: no price, no tracking, "nofollow noopener", new tab announced to screen readers.
 */

export type PlainLink = { url: string; label: string; merchant: string; kind: "official" | "retailer" };

const Opens = () => <span className="visually-hidden"> (opens in a new tab)</span>;

export function PlainLinks({ links, hasOffers, children }: { links: PlainLink[]; hasOffers: boolean; children?: ReactNode }) {
  if (!links.length) return null;
  return (
    <div className="where-to-buy">
      <h3>{hasOffers ? "More places to look" : "Where to buy"}</h3>
      <ul>
        {links.map((l) => (
          <li key={l.url}>
            <a href={l.url} rel="nofollow noopener" target="_blank">
              {l.label}
              <Opens />
            </a>
            {l.kind === "official" && l.merchant && !l.label.includes(l.merchant) && <span className="small muted"> · {l.merchant}</span>}
          </li>
        ))}
      </ul>
      <p className="small muted">Links go to the retailer or the maker&rsquo;s site.</p>
      {children}
    </div>
  );
}

export function ToolLinks({ links }: { links: Array<{ tool: string; url: string; merchant: string }> }) {
  if (!links.length) return null;
  return (
    <div className="where-to-buy">
      <h3>Where to get each tool</h3>
      <ul>
        {links.map((l) => (
          <li key={`${l.tool}|${l.url}`}>
            <a href={l.url} rel="nofollow noopener" target="_blank">
              {l.tool}
              <Opens />
            </a>
            <span className="small muted"> · {l.merchant}</span>
          </li>
        ))}
      </ul>
      <p className="small muted">Links go to each maker&rsquo;s own site.</p>
    </div>
  );
}
