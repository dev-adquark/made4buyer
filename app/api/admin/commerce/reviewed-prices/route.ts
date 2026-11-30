import { adminAction, field } from "@/lib/admin/route";
import { revalidateCommerce } from "@/lib/commerce/revalidate";
import { addMapping, importMappings, removeMapping } from "@/lib/commerce/reviewed-price/mapping";
import { runOwnerList } from "@/lib/commerce/reviewed-price/owner-list";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const PAGE = "/admin/commerce/reviewed-prices";

/** Admin → Reviewed prices: add | remove | import-check (dry run) | import | owner-list-check (dry run) | owner-list. Database only; every change is audited. */
export const POST = adminAction(PAGE, async ({ form, ctx }) => {
  const action = field(form, "action");

  if (action === "add") {
    const r = await addMapping(field(form, "product"), field(form, "url"), field(form, "variant") || null, ctx, { photoOnly: field(form, "photoOnly") === "1", image: field(form, "image") || null });
    if (!r.ok) return { error: r.error };
    if (r.change === "REPLACE") await revalidateCommerce([r.productEntityId]);
    return { ok: `${r.product}: URL ${r.change === "UNCHANGED" ? "unchanged" : "saved"}. Run reviewed-price-check-dry in Admin → Jobs to see what the page yields.` };
  }

  if (action === "remove") {
    const id = field(form, "product");
    if (!(await removeMapping(id, ctx))) return { error: "No URL is mapped for this product" };
    await revalidateCommerce([id]);
    return { ok: "URL removed; its price is no longer shown (offers and images are kept)" };
  }

  if (action === "owner-list-check" || action === "owner-list") {
    const r = await runOwnerList(ctx, { apply: action === "owner-list" });
    if (r.applied) await revalidateCommerce(r.rows.flatMap((x) => (x.ok && x.change === "REPLACE" ? [x.productEntityId] : [])));
    const bad = [...r.problems, ...r.rows.flatMap((x) => (x.ok ? [] : [`${x.ref}: ${x.error}`]))];
    const changes = r.rows.filter((x) => x.ok && x.change !== "UNCHANGED").length;
    const summary = `${r.applied ? "Owner list applied" : "Owner list dry run, nothing saved"}: ${r.brands.length} brand(s) ${r.applied ? "created" : "to create"}${r.brands.length ? ` [${r.brands.join(", ")}]` : ""}, ${r.productBrands.length} product brand(s) ${r.applied ? "set" : "to set"}${r.productBrands.length ? ` [${r.productBrands.join(", ")}]` : ""}, ${r.valid} valid mapping(s) of which ${changes} new or changed, ${r.rejected} rejected${bad.length ? `. ${bad.join("; ")}` : ""}`;
    return { ...(r.valid || !bad.length ? { ok: summary } : { error: summary }), json: { ok: true, ...r } };
  }

  if (action === "import-check" || action === "import") {
    const r = await importMappings(field(form, "list"), ctx, { apply: action === "import" });
    if (r.applied) await revalidateCommerce(r.rows.flatMap((x) => (x.ok && x.change === "REPLACE" ? [x.productEntityId] : [])));
    const bad = r.rows.flatMap((x) => (x.ok ? [] : [`line ${x.line}: ${x.error}`]));
    const summary = `${r.applied ? "Imported" : "Dry run, nothing saved"}: ${r.valid} valid, ${r.rejected} rejected${r.skipped ? `, ${r.skipped} over the row limit` : ""}${bad.length ? `. ${bad.join("; ")}` : ""}`;
    return { ...(r.valid || !bad.length ? { ok: summary } : { error: summary }), json: { ok: true, ...r } };
  }

  return { error: `Unknown action: ${action || "(none)"}` };
});
