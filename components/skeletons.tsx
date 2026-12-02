/**
 * Route-level loading states (loading.tsx): shown only while a page that queries is still being built.
 * Every block has a fixed height, so the real page replaces it without the surrounding layout moving,
 * and the shimmer is dropped for visitors who prefer reduced motion (app/globals.css, ".sk-").
 * Server components, no JavaScript.
 */
type Variant = "grid" | "table" | "steps";

function Cards({ count }: { count: number }) {
  return (
    <ul className="sk-grid" aria-hidden="true">
      {Array.from({ length: count }, (_, i) => (
        <li key={i} className="sk-card">
          <div className="skeleton sk-img" />
          <div className="skeleton sk-line w40" />
          <div className="skeleton sk-line w80" />
          <div className="skeleton sk-line w60" />
        </li>
      ))}
    </ul>
  );
}

function Table() {
  return (
    <div className="sk-table" aria-hidden="true">
      {Array.from({ length: 8 }, (_, i) => (
        <div key={i} className="skeleton sk-row" />
      ))}
    </div>
  );
}

/** A heading block, an optional search bar, then the shape of what is coming. The label is read out by screen readers. */
export function PageSkeleton({ label = "Loading", variant = "grid", search = false }: { label?: string; variant?: Variant; search?: boolean }) {
  return (
    <main className="sk-page" aria-busy="true">
      <div className="wrap">
        <p className="visually-hidden" role="status">
          {label}…
        </p>
        <div className="skeleton sk-line w20" aria-hidden="true" />
        <div className="skeleton sk-title" aria-hidden="true" />
        {search && <div className="skeleton sk-search" aria-hidden="true" />}
        {variant === "table" ? <Table /> : variant === "steps" ? <Cards count={4} /> : <Cards count={8} />}
      </div>
    </main>
  );
}
