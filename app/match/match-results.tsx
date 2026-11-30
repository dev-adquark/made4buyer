import Link from "next/link";
import ReviewCard from "@/components/review-card";
import type { MatchBand, MatchedProduct, MatchOutcome, MatchReason } from "@/lib/public/match-engine";
import type { TagStep } from "@/lib/public/match";
import { displayPrice, relativeTime } from "@/lib/public/display";

const STEP_NOUN: Record<TagStep, string> = { intent: "Use", platform: "Platform", tier: "Budget" };
const FIT_MARK = { match: { mark: "✓", word: "Matches" }, unknown: { mark: "?", word: "Not stated" }, conflict: { mark: "✗", word: "Differs" } } as const;

const BANDS: Array<{ band: MatchBand; title: string; note: string }> = [
  { band: "best", title: "Best matches", note: "Every answer you gave fits these." },
  { band: "close", title: "Close matches", note: "Nothing conflicts with your answers, but our review doesn’t state some of them (marked “?”)." },
  { band: "stretch", title: "Worth a look", note: "Each differs on one answer (marked “✗”). Shown because fewer than three products fit everything." },
];

function Why({ reasons }: { reasons: MatchReason[] }) {
  if (!reasons.length) return null;
  return (
    <ul className="match-why" aria-label="How it fits your answers">
      {reasons.map((r) => (
        <li key={r.step} className={`fit-${r.fit}`}>
          <span className="fit-mark" aria-hidden="true">
            {FIT_MARK[r.fit].mark}
          </span>
          <span>
            <strong>
              {STEP_NOUN[r.step]}: {r.answer}
            </strong>
            <span className="visually-hidden"> ({FIT_MARK[r.fit].word})</span> · {r.detail}
          </span>
        </li>
      ))}
    </ul>
  );
}

function PriceLine({ p }: { p: MatchedProduct }) {
  const o = p.offer;
  const text = o ? displayPrice(o.price, o.currency) : null;
  if (!o || !text) return null;
  const when = relativeTime(o.observedAt);
  return (
    <p className="match-price small muted">
      Checked price <strong>{text}</strong> at {o.seller}
      {when ? `, checked ${when}` : ""}.
    </p>
  );
}

/** Articles and comparisons of the category (never ranked as products). */
export function RelatedReading({ related, categoryName }: { related: MatchOutcome["related"]; categoryName: string }) {
  if (!related.length) return null;
  return (
    <section className="match-band" aria-label="Related reading">
      <div className="match-band-head">
        <h2>Related reading</h2>
        <p className="small muted">Articles and comparisons for {categoryName.toLowerCase()}. They are not ranked as products.</p>
      </div>
      <ul className="match-related">
        {related.map((r) => (
          <li key={r.id}>
            <Link href={`/review/${r.slug}`}>{r.canonicalTitle}</Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * The ranked matches of lib/public/match-engine.ts, grouped by how well they fit, each with the
 * reason it is listed (what matched, what its review does not state, what differs) and its checked
 * price when there is one.
 */
export default function MatchResults({ outcome, categoryName, categorySlug, answerNames, compareIds }: { outcome: MatchOutcome; categoryName: string; categorySlug: string; answerNames: string[]; compareIds: string[] }) {
  const { products } = outcome;
  const noAnswers = outcome.answered.length === 0;
  const top = products.filter((p) => p.band !== "stretch").slice(0, 3);
  return (
    <>
      {noAnswers ? (
        <p className="lede">All the {categoryName.toLowerCase()} we’ve reviewed, best placed first (newer reviews and checked prices rank higher).</p>
      ) : (
        <p className="lede">
          Ranked for {answerNames.map((n) => `“${n}”`).join(" · ")}, using what our reviews and checked prices say about each product. Nothing here is guessed: when a review doesn’t say, it says so.
        </p>
      )}

      {(noAnswers ? [{ band: "best" as MatchBand, title: "", note: "" }] : BANDS).map(({ band, title, note }) => {
        const group = products.filter((p) => (noAnswers ? true : p.band === band));
        if (!group.length) return null;
        return (
          <section key={band} className={`match-band band-${band}`} aria-label={title || "Matches"}>
            {title && (
              <div className="match-band-head">
                <h2>
                  {title} <span className="muted">({group.length})</span>
                </h2>
                <p className="small muted">{note}</p>
              </div>
            )}
            <ol className="match-list">
              {group.map((p, i) => (
                <li key={p.review.id}>
                  <ReviewCard review={p.review} eager={i < 2} headingLevel={3} />
                  <Why reasons={p.reasons} />
                  <PriceLine p={p} />
                </li>
              ))}
            </ol>
          </section>
        );
      })}

      <RelatedReading related={outcome.related} categoryName={categoryName} />

      <div className="btnrow" style={{ marginTop: 32 }}>
        {compareIds.length >= 2 && (
          <Link className="btn primary" href={`/compare?ids=${compareIds.join(",")}`} data-cursor="Compare">
            {compareIds.every((id, i) => id === top[i]?.review.id) ? `Compare the top ${compareIds.length}` : `Compare ${compareIds.length} similar matches`}
          </Link>
        )}
        <a className="btn" href={`/match?category=${categorySlug}`}>
          Change answers
        </a>
        <Link className="btn" href={`/category/${categorySlug}`}>
          All {categoryName.toLowerCase()}
        </Link>
        <a className="btn" href="/match">
          Start again
        </a>
      </div>
    </>
  );
}
