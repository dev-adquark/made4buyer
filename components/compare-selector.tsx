"use client";

import { useEffect, useMemo, useState } from "react";

type Item = { id: string; slug: string; title: string; productName: string; brand: string | null; categoryName: string | null; group: string };

/** The unsubmitted picks of this tab, so a refresh keeps them (the comparison itself lives in the URL). */
const DRAFT_KEY = "m4b:compare-picks";

function saveDraft(draft: { for: string; ids: string[] } | null) {
  try {
    if (draft) sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
    else sessionStorage.removeItem(DRAFT_KEY);
  } catch {
    // Storage unavailable: the picks just do not survive a refresh.
  }
}

/** The saved picks for this URL's ids that are still offered and of one type; null when there are none. */
function readDraft(forIds: string, items: Item[]): string[] | null {
  try {
    const d = JSON.parse(sessionStorage.getItem(DRAFT_KEY) ?? "null") as { for?: unknown; ids?: unknown } | null;
    if (!d || d.for !== forIds || !Array.isArray(d.ids)) return null;
    const found = [...new Set(d.ids)].flatMap((id) => items.find((i) => i.id === id) ?? []);
    return found.filter((i) => i.group === found[0].group).slice(0, 3).map((i) => i.id);
  } catch {
    return null;
  }
}

/** Product picker with search. Selecting builds a /compare?ids= link (max three products). */
export default function CompareSelector({ items, initial, heading = "Pick up to three products" }: { items: Item[]; initial: string[]; heading?: string }) {
  const [selected, setSelected] = useState<string[]>(initial.slice(0, 3));
  const [q, setQ] = useState("");
  const forIds = initial.join(",");
  useEffect(() => {
    // After hydration: the server cannot know this tab's picks.
    const t = setTimeout(() => {
      const draft = readDraft(forIds, items);
      if (draft) setSelected(draft);
    });
    return () => clearTimeout(t);
  }, [forIds, items]);
  const toggle = (id: string) => {
    const next = selected.includes(id) ? selected.filter((x) => x !== id) : selected.length >= 3 ? selected : [...selected, id];
    setSelected(next);
    saveDraft({ for: forIds, ids: next });
  };
  // Only products of the first selected product's type can join it.
  const group = items.find((i) => i.id === selected[0])?.group;
  const href = selected.length ? `/compare?ids=${selected.join(",")}` : "/compare";
  const ready = selected.length >= 2;
  const names = selected.map((id) => items.find((i) => i.id === id)?.productName).filter(Boolean);
  const visible = useMemo(() => {
    const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) return items;
    return items.filter((i) => terms.every((t) => `${i.productName} ${i.brand ?? ""} ${i.categoryName ?? ""}`.toLowerCase().includes(t)));
  }, [items, q]);
  return (
    <section aria-labelledby="compare-pick" style={{ marginTop: 28 }}>
      <h2 id="compare-pick">{heading}</h2>
      <div className="panel" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap", marginBottom: 16 }} role="region" aria-label="Selected products">
        <div aria-live="polite">
          <strong>{selected.length} of 3 selected</strong>
          {names.length > 0 && <div className="small muted">{names.join(", ")}</div>}
        </div>
        <div className="btnrow" style={{ margin: 0 }}>
        {selected.length > 0 && (
          // A full page load, as for "Compare selected" below.
          <a className="btn" href="/compare" onClick={() => saveDraft(null)}>
            Clear all
          </a>
        )}
        {ready ? (
          // A full page load: the router would reuse its cached static /compare for this ?ids= URL (proxy.ts rewrites it to a different page).
          <a className="btn primary" href={href}>
            Compare selected
          </a>
        ) : (
          <button className="btn" type="button" disabled aria-disabled="true" title="Select at least two products">
            Compare selected
          </button>
        )}
        </div>
      </div>
      {items.length ? (
        <>
          <div className="field" style={{ maxWidth: 420 }}>
            <label htmlFor="compare-filter">Find a product</label>
            <input id="compare-filter" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Type a product, brand or category" autoComplete="off" />
          </div>
          <ul className="option-grid" aria-label="Products you can compare">
            {visible.map((r) => {
              const checked = selected.includes(r.id);
              const blocked = checked ? null : selected.length >= 3 ? "Remove a product first (maximum three)" : group && r.group !== group ? "A different type of product from your selection" : null;
              return (
                <li key={r.id}>
                  <button type="button" aria-pressed={checked} disabled={Boolean(blocked)} title={blocked ?? undefined} onClick={() => toggle(r.id)}>
                    <strong>{r.productName}</strong>
                    <span>{[r.categoryName, r.brand].filter(Boolean).join(", ") || "Not categorised"}</span>
                    <span>{checked ? "Selected" : group && r.group !== group ? "Different product type" : "Add to comparison"}</span>
                  </button>
                </li>
              );
            })}
          </ul>
          {!visible.length && <p className="muted">No published product matches “{q}”.</p>}
        </>
      ) : (
        <div className="empty" role="status">
          <h3>Nothing to compare yet.</h3>
          <p>A comparison needs two published reviews of the same type of product.</p>
        </div>
      )}
    </section>
  );
}
