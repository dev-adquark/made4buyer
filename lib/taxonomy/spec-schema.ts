/**
 * Per-category specification schema: which attributes a product of a category (or subcategory) has,
 * their labels and usual units, and which stored fact field can fill each one. Pure; no I/O.
 *
 * Values come only from stored, source-stated facts (the verified product data). A row no source
 * stated has a null value: nothing is derived, converted or guessed. `optional` rows appear only
 * when a value is stored.
 */
import { SPEC_FIELDS } from "@/lib/products/specs";
import type { FactField } from "@/lib/products/types";
import { displayNumber, displayText } from "@/lib/public/display";
import { CATEGORY_BY_SLUG, subcategoryName } from "./definitions";

export type SpecDef = {
  key: string;
  label: string;
  /** The unit buyers usually see. Informational: a value only carries the unit its source stated. */
  unit?: string;
  /** Stored fact fields that can fill this row, in order of preference. */
  from: readonly FactField[];
  /** Left out unless a source stated it. */
  optional?: boolean;
};

export type SpecRow = SpecDef & { value: string | null; source: FactField | null };

const FILLABLE: ReadonlySet<string> = new Set(SPEC_FIELDS);
/** A row filled by the stored spec field of its key (first), then by any listed fallback. */
const def = (key: string, label: string, from: readonly FactField[] = [], unit?: string): SpecDef => ({ key, label, from: FILLABLE.has(key) ? [...new Set([key as FactField, ...from])] : from, ...(unit ? { unit } : {}) });
const optional = (key: string, label: string): SpecDef => ({ ...def(key, label), optional: true });
/** A row filled by the fact field of the same name. */
const own = (field: FactField, label: string, unit?: string) => def(field, label, [field], unit);

const WEIGHT = own("weight", "Weight", "kg");
const DIMENSIONS = own("dimensions", "Dimensions", "cm");
const COLOR = own("color", "Color");
const MATERIAL = own("material", "Material");
const WARRANTY = own("warranty", "Warranty");
const CAPACITY = own("capacity", "Capacity", "L");
const COMPATIBILITY = own("compatibility", "Compatibility");
const OS = own("operatingSystem", "Operating system");

/** Stated by some kinds of product only (flashlights, drinkware …). */
const EXTRAS = [optional("capacity", "Capacity"), optional("brightness", "Brightness"), optional("runtime", "Runtime"), optional("beamDistance", "Beam distance"), optional("waterResistance", "Water resistance"), optional("insulation", "Insulation"), optional("lid", "Lid"), optional("battery", "Battery"), optional("size", "Size")];
/** Any physical product. */
const PHYSICAL = [DIMENSIONS, WEIGHT, MATERIAL, COLOR, WARRANTY, ...EXTRAS];
/** Software and services: never weights, colors or other physical attributes. */
const SOFTWARE = [def("worksOn", "Works on", ["operatingSystem"]), COMPATIBILITY];

const BAG = [CAPACITY, def("laptopFit", "Laptop fit", [], "in"), DIMENSIONS, WEIGHT, MATERIAL, def("waterResistance", "Water resistance"), optional("closure", "Closure"), COLOR, COMPATIBILITY, WARRANTY];
const PILLOW = [def("fill", "Fill", ["material"]), def("size", "Size", ["dimensions"], "cm"), def("loft", "Loft", [], "cm"), def("firmness", "Firmness"), def("cover", "Cover"), optional("washability", "Care"), WEIGHT, COLOR, WARRANTY];
const MATTRESS = [def("construction", "Construction"), def("firmness", "Firmness"), def("height", "Height", [], "cm"), def("size", "Size", ["dimensions"], "cm"), def("materials", "Materials", ["material"]), WEIGHT, def("trialPeriod", "Trial period", [], "nights"), WARRANTY];
const LAPTOP = [OS, def("processor", "Processor"), def("memory", "Memory", [], "GB"), def("storage", "Storage", [], "GB"), def("display", "Display", [], "in"), def("battery", "Battery", [], "Wh"), DIMENSIONS, WEIGHT, COLOR, WARRANTY];
const HEADPHONES = [def("connectivity", "Connectivity"), def("noiseCancelling", "Noise cancelling"), def("batteryLife", "Battery life", [], "h"), def("driver", "Driver size", [], "mm"), COMPATIBILITY, WEIGHT, COLOR, WARRANTY];
const PHONE = [OS, def("processor", "Processor"), def("storage", "Storage", [], "GB"), def("display", "Display", ["screenSize"], "in"), def("camera", "Cameras"), def("battery", "Battery", [], "mAh"), optional("waterResistance", "Water resistance"), DIMENSIONS, WEIGHT, COLOR, WARRANTY, optional("batteryLife", "Battery life"), optional("ports", "Ports"), optional("resolution", "Resolution")];

/** By category slug; "category/subcategory" entries override the category. */
const SCHEMAS: Record<string, readonly SpecDef[]> = {
  laptops: LAPTOP,
  desktops: [OS, def("processor", "Processor"), def("memory", "Memory", [], "GB"), def("storage", "Storage", [], "GB"), def("graphics", "Graphics"), DIMENSIONS, WEIGHT, WARRANTY],
  phones: PHONE,
  tablets: PHONE,
  wearables: [OS, def("display", "Display", [], "in"), def("batteryLife", "Battery life", [], "days"), def("waterResistance", "Water resistance"), COMPATIBILITY, WEIGHT, MATERIAL, COLOR, WARRANTY],
  monitors: [def("screenSize", "Screen size", [], "in"), def("resolution", "Resolution"), def("panel", "Panel type"), def("refreshRate", "Refresh rate", [], "Hz"), COMPATIBILITY, DIMENSIONS, WEIGHT, WARRANTY],
  printers: [def("printType", "Print technology"), def("connectivity", "Connectivity"), COMPATIBILITY, DIMENSIONS, WEIGHT, WARRANTY],
  "pc-components": [def("interface", "Interface"), COMPATIBILITY, CAPACITY, DIMENSIONS, WEIGHT, WARRANTY],
  accessories: [def("connectivity", "Connectivity"), COMPATIBILITY, ...PHYSICAL],
  "accessories/storage-drives": [own("capacity", "Capacity", "TB"), def("interface", "Interface"), def("readSpeed", "Read speed", [], "MB/s"), COMPATIBILITY, ...PHYSICAL],
  "accessories/memory-cards": [own("capacity", "Capacity", "GB"), def("speedClass", "Speed class"), COMPATIBILITY, WARRANTY],
  "accessories/chargers-power": [def("output", "Output", [], "W"), own("capacity", "Capacity", "mAh"), def("ports", "Ports"), COMPATIBILITY, ...PHYSICAL],
  audio: [def("connectivity", "Connectivity"), COMPATIBILITY, ...PHYSICAL],
  "audio/headphones": HEADPHONES,
  "audio/earbuds": HEADPHONES,
  networking: [def("wifiStandard", "Wi-Fi standard"), def("ports", "Ports"), COMPATIBILITY, DIMENSIONS, WEIGHT, WARRANTY],
  cameras: [def("sensor", "Sensor"), def("resolution", "Resolution", [], "MP"), def("video", "Video"), COMPATIBILITY, DIMENSIONS, WEIGHT, WARRANTY],
  "tv-home-entertainment": [def("screenSize", "Screen size", [], "in"), def("resolution", "Resolution"), def("panel", "Panel type"), COMPATIBILITY, DIMENSIONS, WEIGHT, WARRANTY],
  "streaming-devices": [def("resolution", "Maximum resolution"), def("connectivity", "Connectivity"), COMPATIBILITY, DIMENSIONS, WEIGHT, WARRANTY],
  gaming: [own("capacity", "Storage", "GB"), COMPATIBILITY, ...PHYSICAL],
  "smart-home": [def("connectivity", "Connectivity"), def("power", "Power"), COMPATIBILITY, ...PHYSICAL],
  "drones-gadgets": [def("batteryLife", "Battery life", [], "min"), COMPATIBILITY, ...PHYSICAL],
  "automotive-tech": [def("power", "Power"), COMPATIBILITY, ...PHYSICAL],
  mattresses: PHYSICAL,
  "mattresses/foam-mattresses": MATTRESS,
  "mattresses/hybrid-mattresses": MATTRESS,
  "mattresses/toppers": MATTRESS,
  "mattresses/pillows": PILLOW,
  furniture: [def("loadCapacity", "Load capacity", [], "kg"), def("adjustability", "Adjustability"), ...PHYSICAL],
  "kitchen-appliances": [CAPACITY, def("power", "Power", [], "W"), ...PHYSICAL],
  "home-appliances": [CAPACITY, def("power", "Power", [], "W"), def("noise", "Noise level", [], "dB"), ...PHYSICAL],
  "fitness-equipment": [def("loadCapacity", "Maximum user weight", [], "kg"), ...PHYSICAL],
  "personal-care": [def("power", "Power source"), ...PHYSICAL],
  "outdoor-garden": [CAPACITY, def("power", "Power source"), ...PHYSICAL],
  "tools-diy": [def("power", "Power source"), ...PHYSICAL],
  "baby-kids": [def("ageRange", "Age range"), ...PHYSICAL],
  "pet-supplies": [def("petSize", "Pet size"), CAPACITY, ...PHYSICAL],
  "luggage-travel": PHYSICAL,
  "home-appliances/air-quality": [def("coverage", "Room coverage"), def("cadr", "Clean air delivery rate"), def("filter", "Filter"), def("noise", "Noise level", [], "dB"), def("power", "Power", [], "W"), optional("capacity", "Capacity"), ...PHYSICAL.filter((d) => d.key !== "capacity")],
  "luggage-travel/suitcases": [CAPACITY, DIMENSIONS, WEIGHT, def("wheels", "Wheels"), MATERIAL, COLOR, WARRANTY],
  "luggage-travel/travel-bags": BAG,
  "luggage-travel/backpacks": BAG,
  "luggage-travel/messenger-sling": BAG,
  "luggage-travel/pouches": BAG,
};

/** The specification rows that apply to a product; empty for an unknown category. */
export function specSchemaFor(category: string | null | undefined, subcategory?: string | null): readonly SpecDef[] {
  const cat = category ? CATEGORY_BY_SLUG.get(category) : undefined;
  if (!cat) return [];
  const rows = SCHEMAS[`${cat.slug}/${subcategory ?? ""}`] ?? SCHEMAS[cat.slug] ?? (cat.software ? SOFTWARE : PHYSICAL);
  // A category's own row wins over the generic optional one with the same key.
  return rows.filter((d, i) => !rows.some((x, j) => x.key === d.key && (d.optional && !x.optional ? true : j < i && x.optional === d.optional)));
}

const PHYSICAL_FIELDS: ReadonlySet<string> = new Set(["color", ...[LAPTOP, HEADPHONES, PILLOW, MATTRESS, BAG, PHYSICAL].flat().filter((d) => d.key !== "compatibility").flatMap((d) => d.from)].filter((f) => f !== "operatingSystem" && f !== "compatibility"));

/**
 * Ingestion rule: false for a field no product of the category can have (a platform or operating
 * system outside categories that carry one; a physical attribute on software). An unknown category
 * rules nothing out.
 */
export function fieldApplies(category: string | null | undefined, field: string): boolean {
  const cat = category ? CATEGORY_BY_SLUG.get(category) : undefined;
  if (!cat) return true;
  if (field === "platform" || field === "operatingSystem") return cat.platforms.length > 0;
  return !(cat.software && PHYSICAL_FIELDS.has(field));
}

/** One stored fact as the product summary and render model carry it. */
export type SpecField = { value: unknown; unit?: string | null; status?: string };

function format(f: SpecField | undefined): string | null {
  // Only stated, undisputed values.
  if (!f || f.value == null || (f.status && f.status !== "VERIFIED" && f.status !== "SUPPORTED")) return null;
  const v = displayText(Array.isArray(f.value) ? f.value.map((x) => displayText(x)).filter(Boolean).join(", ") : typeof f.value === "number" ? displayNumber(f.value) : f.value);
  if (!v) return null;
  const unit = displayText(f.unit);
  return unit && !unit.startsWith("/") && !v.toLowerCase().endsWith(unit.toLowerCase()) ? `${v} ${unit}` : v;
}

/**
 * Every schema row for a product, in schema order, with its stored value or null. Pass the fields of
 * `currentProductData(...)` so stale values are already gone. Pages that list only known facts filter
 * on `value`; a comparison may show the null ones as unavailable.
 */
export function specRows(input: { category: string | null | undefined; subcategory?: string | null; fields?: Record<string, SpecField> | null }): SpecRow[] {
  // An unfiled item still shows what a source stated about it, never an "unavailable" sheet.
  const schema = input.category ? specSchemaFor(input.category, input.subcategory) : [CAPACITY, ...PHYSICAL.filter((d) => d.key !== "capacity")].map((d) => ({ ...d, optional: true }));
  return schema.flatMap((d): SpecRow[] => {
    for (const source of d.from) {
      const value = format(input.fields?.[source]);
      if (value) return [{ ...d, value, source }];
    }
    return d.optional ? [] : [{ ...d, value: null, source: null }];
  });
}

/** Categories whose products are all one kind, whatever the subcategory. */
const UNIFORM = new Set(["laptops", "desktops", "monitors", "streaming-devices"]);

/**
 * Products in the same group can be compared spec by spec. Null when it cannot be told what the
 * product is (unknown category, or a mixed category without a subcategory).
 */
export function comparisonGroup(category: string | null | undefined, subcategory?: string | null): string | null {
  const cat = category ? CATEGORY_BY_SLUG.get(category) : undefined;
  if (!cat) return null;
  if (UNIFORM.has(cat.slug)) return cat.slug;
  if (!subcategory || !cat.subcategories.some((s) => s.slug === subcategory)) return null;
  if (cat.slug === "mattresses" && (subcategory === "foam-mattresses" || subcategory === "hybrid-mattresses")) return "mattresses";
  if (cat.slug === "tablets" && subcategory !== "e-readers") return "tablets";
  // Every kind of phone compares; a "phone" of no known kind may be an accessory, so it needs one.
  if (cat.slug === "phones") return "phones";
  return `${cat.slug}/${subcategory}`;
}

/**
 * The "Type" shown publicly: an editor's value, else the filed subcategory. Never a category's
 * generic noun, which misnames many of its products.
 */
export function productTypeLabel(category: string | null | undefined, subcategory?: string | null, editorValue?: string | null): string | null {
  return editorValue?.trim() || (subcategoryName(category, subcategory) ?? null);
}
