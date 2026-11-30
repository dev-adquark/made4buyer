import type { Metadata } from "next";
import Breadcrumbs from "@/components/breadcrumbs";
import CompareSelector from "@/components/compare-selector";
import CompareTable, { type CompareColumn, type CompareSection } from "@/components/compare-table";
import TrackOnce from "@/components/track-once";
import { unstable_cache } from "next/cache";
import { db } from "@/lib/db";
import type { Prisma } from "@prisma/client";
import { productDataOf } from "@/lib/pipeline/render-model";
import { compareGroupOf, rowsToShow, selectComparable, compareSelect, toCompareCandidate, typed, type RejectReason } from "@/lib/public/compare";
import { dedupeBy } from "@/lib/public/rank";
import { LISTING_CONTENT_TAGS, LISTING_REVALIDATE_SECONDS } from "@/lib/public/page-cache";
import { LATEST_FIRST, resolveCardImage } from "@/lib/public/queries";
import { placeholderPath } from "@/lib/pipeline/images";
import { freshOffersForReviews } from "@/lib/public/offers";
import { CATEGORY_BY_SLUG, categoryName, shownIntentTags, shownPlatformTags, shownPlatformText, usageText } from "@/lib/taxonomy/definitions";
import { productTypeLabel, specRows } from "@/lib/taxonomy/spec-schema";
import { displayText, displayUrl } from "@/lib/public/display";
import { availabilityLabel, money, shortDate } from "@/lib/util/format";

/*
 * Rendered by page.tsx (the product picker, cached) and q/page.tsx (`?ids=`, rewritten there by
 * proxy.ts; per request, because the table shows live prices).
 */

const pickerSelect = { ...compareSelect, slug: true, canonicalTitle: true, productName: true, brand: true } satisfies Prisma.NormalizedReviewSelect;

/** Published reviews that may be compared, newest first, one per product. */
async function comparableOptions(where: Prisma.NormalizedReviewWhereInput = {}) {
  const rows = await db.normalizedReview.findMany({ where: { ...where, status: "PUBLISHED", kind: "REVIEW", categorySlug: where.categorySlug ?? { not: null }, contentEntities: { some: { role: "PRIMARY" } } }, orderBy: LATEST_FIRST, take: 240, select: pickerSelect });
  const items = rows.flatMap((r) => {
    const c = toCompareCandidate(r);
    const group = compareGroupOf(c);
    return group ? [{ id: r.id, slug: r.slug, canonicalTitle: r.canonicalTitle, productName: r.productName, brand: r.brand, categorySlug: c.categorySlug, subcategorySlug: c.subcategorySlug, productId: c.productId!, group }] : [];
  });
  return dedupeBy(items, (i) => i.productId);
}

/** Only products that have another of their type in the list: any other pick would be a dead end. */
const withPartner = <T extends { group: string }>(list: T[]) => list.filter((a) => list.some((b) => b !== a && b.group === a.group));

/** The picker's newest comparable products (up to 60): the same for every visitor, so cached (purged on publish). */
const pickerOptions = unstable_cache(async () => withPartner(withPartner(await comparableOptions()).slice(0, 60)), ["compare-picker-v3"], { revalidate: LISTING_REVALIDATE_SECONDS, tags: LISTING_CONTENT_TAGS });

const REJECTED: Record<RejectReason, string> = {
  NOT_A_REVIEW: "only reviews of a single product can be compared",
  NO_PRODUCT: "it is not linked to a product",
  UNKNOWN_TYPE: "its product type is not known well enough to compare",
  OTHER_TYPE: "it is a different type of product",
  SAME_PRODUCT: "that product is already in the comparison",
};

export const compareMetadata: Metadata = { title: "Compare products", description: "Put two reviewed products side by side: specs, verdicts and recently checked prices from the reviews we publish.", robots: { index: false, follow: true }, alternates: { canonical: "/compare" } };

/** The comparison of up to three of the requested product ids (validated: lib/public/listing-routes.ts parseCompareIds). */
export async function CompareView({ ids }: { ids: string[] }) {
  const [selectedRaw, options] = await Promise.all([
    ids.length
      ? db.normalizedReview.findMany({
          where: { id: { in: ids }, status: "PUBLISHED" },
          include: {
            entities: true,
            contentEntities: { where: { role: "PRIMARY" }, orderBy: { position: "asc" }, take: 1, select: { role: true, productEntityId: true, entity: { select: { factSummary: true } } } },
            images: { where: { isPrimary: true }, take: 1 },
            assignments: { where: { active: true, tagType: { in: ["PRICE_TIER", "INTENT", "PLATFORM"] } }, include: { categoryTag: { select: { slug: true, name: true } } }, orderBy: [{ isPrimary: "desc" }, { confidence: "desc" }] },
          },
        })
      : Promise.resolve([]),
    pickerOptions(),
  ]);
  const found = ids.map((id) => selectedRaw.find((r) => r.id === id)).filter((r): r is (typeof selectedRaw)[number] => Boolean(r)).map(typed);
  const eligibility = selectComparable(found.map(toCompareCandidate));
  const selected = eligibility.accepted.map((c) => found.find((r) => r.id === c.id)!);
  // An id that is unknown or unpublished is never named.
  const notices = [
    ...(found.length < ids.length ? ["A selected item is not available, so it is not included."] : []),
    ...eligibility.rejected.map((x) => `${found.find((r) => r.id === x.id)!.canonicalTitle} is not included: ${REJECTED[x.reason]}.`),
    ...(found.length - eligibility.rejected.length > selected.length ? ["Only three products can be compared at once, so the rest are not included."] : []),
  ];
  // Products of the selected type, however old, so the picker can always offer a partner.
  const sameType = selected.length ? (await comparableOptions({ categorySlug: selected[0].categorySlug })).filter((o) => o.group === eligibility.group) : [];
  const [deals, images] = await Promise.all([freshOffersForReviews(selected.map((r) => r.id)), Promise.all(selected.map((r) => resolveCardImage(r)))]);
  // The type's specification rows, filled only from the product's stored, current, verified facts.
  const specs = selected.map((r) => specRows({ category: r.categorySlug, subcategory: r.subcategorySlug, fields: productDataOf(r.contentEntities[0]?.entity.factSummary)?.fields }));
  const specLabels = [...new Set(specs.flatMap((rows) => rows.map((x) => x.label)))];
  // "Platform" is a software fact; a device states its operating system among its specifications.
  const platformApplies = selected.some((r) => CATEGORY_BY_SLUG.get(r.categorySlug ?? "")?.software);
  const sections: CompareSection[] = [
    { title: "Overview", rows: ["Brand", "Category", "Type", "Model"] },
    { title: "Who it’s for", rows: ["Best for", ...(platformApplies ? ["Platform"] : []), "Price tier"] },
    { title: "Specifications", rows: specLabels },
    { title: "Current price", rows: ["Price", "Seller", "Availability", "Price last checked"] },
  ];
  const columns: CompareColumn[] = selected.map((r, i) => {
    // Price, seller, availability and check time all come from this one fresh offer.
    const best = deals[i].find((d) => money(d.price, d.currency) !== null && displayUrl(d.url) && displayText(d.seller));
    const tagsOf = (type: string) => r.assignments.filter((a) => a.tagType === type).map((a) => a.categoryTag);
    const tags = (type: string) => tagsOf(type).map((t) => t.name);
    const usageContext = { title: r.canonicalTitle, productName: r.productName, summary: r.summary };
    const editorType = (r.entities?.overrides as { deviceType?: { value?: string } } | null | undefined)?.deviceType?.value;
    return {
      id: r.id,
      slug: r.slug,
      name: r.productName,
      // Same rule as the review page and cards: this product's verified photo, else the placeholder.
      image: images[i].url,
      alternates: images[i].alternates,
      fallback: placeholderPath(r.categorySlug),
      categoryName: categoryName(r.categorySlug) ?? "",
      facts: {
        ...Object.fromEntries(specs[i].map((x) => [x.label, x.value])),
        Brand: displayText(r.brand),
        Category: categoryName(r.categorySlug) ?? null,
        Type: displayText(productTypeLabel(r.categorySlug, r.subcategorySlug, editorType)),
        Model: displayText(r.entities?.modelNumber),
        "Best for": displayText(shownIntentTags(r.categorySlug, r.assignments.filter((a) => a.tagType === "INTENT"), usageContext).slice(0, 3).map((t) => t.categoryTag.name).join(", ")) ?? displayText(usageText(r.entities?.useCase, r.entities?.overrides, r.categorySlug, usageContext)),
        Platform: displayText(shownPlatformTags(r.categorySlug, r.assignments.filter((a) => a.tagType === "PLATFORM"), { title: r.canonicalTitle, productName: r.productName, entities: r.entities }).slice(0, 3).map((t) => t.categoryTag.name).join(", ")) ?? displayText(shownPlatformText(r.categorySlug, { title: r.canonicalTitle, productName: r.productName, entities: r.entities })),
        "Price tier": displayText(tags("PRICE_TIER")[0]),
        // A fresh, verified price or nothing (shown as unavailable).
        Price: best ? money(best.price, best.currency) : null,
        Seller: best ? displayText(best.seller) : null,
        Availability: best ? availabilityLabel(best.availability) : null,
        "Price last checked": best ? shortDate(best.observedAt) : null,
      },
    };
  });
  const filled = rowsToShow(sections, columns.map((c) => c.facts));
  const removeHref = Object.fromEntries(columns.map((c) => [c.id, `/compare${columns.length > 1 ? `?ids=${columns.filter((x) => x.id !== c.id).map((x) => x.id).join(",")}` : ""}`]));
  const pickerItems = dedupeBy(
    [...selected.map((r) => ({ id: r.id, slug: r.slug, canonicalTitle: r.canonicalTitle, productName: r.productName, brand: r.brand, categorySlug: r.categorySlug, subcategorySlug: r.subcategorySlug, productId: r.contentEntities[0].productEntityId, group: eligibility.group! })), ...options, ...sameType],
    (o) => o.productId,
  ).map((o) => ({ id: o.id, slug: o.slug, title: o.canonicalTitle, productName: o.productName, brand: o.brand, categoryName: productTypeLabel(o.categorySlug, o.subcategorySlug) ?? categoryName(o.categorySlug) ?? null, group: o.group }));
  // One product with no other of its type: say so instead of asking for a second one.
  const alone = columns.length === 1 && !sameType.some((o) => o.productId !== selected[0].contentEntities[0].productEntityId);

  return (
    <main>
      <section className="page-hero">
        <div className="wrap">
          <Breadcrumbs items={[{ name: "Home", href: "/" }, { name: "Compare", href: "/compare" }]} />
          <h1>Compare products</h1>
          <p className="lede">Side by side, using only stored review data and recently checked prices. Anything we don’t know is marked as unavailable.</p>
        </div>
      </section>
      <section className="section">
        <div className="wrap">
          {notices.length > 0 && (
            <div className="notice" role="note" aria-label="Items left out">
              {notices.map((n) => (
                <p key={n} style={{ margin: 0 }}>
                  {n}
                </p>
              ))}
            </div>
          )}
          {columns.length >= 2 && (
            <>
              <TrackOnce event="comparison" metadata={{ ids: columns.map((c) => c.id) }} categorySlug={selected[0].categorySlug} />
              <CompareTable columns={columns} sections={filled} removeHref={removeHref} />
            </>
          )}
          {columns.length === 1 && (
            <p className="notice" role="status">
              {alone ? `No other product of the same type as ${columns[0].name} has been reviewed yet, so there is nothing to compare it with.` : `${columns[0].name} is ready. Add at least one more product to compare.`}
            </p>
          )}
          <CompareSelector key={ids.join(",")} items={pickerItems} initial={selected.map((s) => s.id)} heading={columns.length >= 2 ? (columns.length < 3 ? "Add or swap products" : "Swap products") : "Pick up to three products"} />
        </div>
      </section>
    </main>
  );
}
