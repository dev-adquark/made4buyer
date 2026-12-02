"use client";

import { useEffect, useRef, useState } from "react";
import type { ComparisonTile } from "@/lib/public/comparison-images";

/**
 * The compared tools side by side, each with its maker's official image and credit. A tool without a
 * verified image, or whose image fails in this browser, is a plain tile with its name: never a stock
 * or generated picture. No links of its own.
 */
function Tile({ tile, variant, eager }: { tile: ComparisonTile; variant: Variant; eager: boolean }) {
  const [failed, setFailed] = useState<string | null>(null);
  const ref = useRef<HTMLImageElement>(null);
  const url = tile.url && failed !== tile.url ? tile.url : null;
  useEffect(() => {
    // An error that fired before hydration isn't delivered to onError; detect it on mount.
    const img = ref.current;
    if (img && img.complete && img.naturalWidth === 0) setFailed(img.getAttribute("src"));
  }, [tile.url]);
  return (
    <span className="cmp-tile" role="listitem" data-empty={url ? undefined : ""}>
      <span className="cmp-media">
        {url ? (
          // Loaded from the maker's own host (as deal photos are): shown whole, never cropped.
          <img ref={ref} src={url} alt={variant === "hero" ? tile.name : ""} loading={eager ? "eager" : "lazy"} decoding="async" onError={() => setFailed(url)} />
        ) : (
          <span className="cmp-plain">{tile.name}</span>
        )}
      </span>
      {variant === "hero" && url && <span className="cmp-name">{tile.name}</span>}
      {variant !== "row" && url && <span className="cmp-credit">Image: {tile.brand}</span>}
    </span>
  );
}

type Variant = "hero" | "card" | "row";

export default function ComparisonGrid({ tiles, variant, eager = false }: { tiles: ComparisonTile[]; variant: Variant; eager?: boolean }) {
  return (
    <span className={`cmp-grid ${variant}`} role="list" aria-label="Compared products" data-count={tiles.length} data-comparison="">
      {tiles.map((t, i) => (
        <Tile key={`${i}-${t.name}`} tile={t} variant={variant} eager={eager} />
      ))}
    </span>
  );
}
