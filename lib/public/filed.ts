import type { Prisma } from "@prisma/client";
import { CARRY_BRANDS, COMPUTER_CATEGORIES, NOT_A_COMPUTER, stillADevice } from "@/lib/taxonomy/definitions";
import { slugify } from "@/lib/util/text";

const has = (field: string, value: string) => ({ [field]: { contains: value, mode: "insensitive" as const } });
const byName = (field: string) => [
  ...NOT_A_COMPUTER.map((w) => ({ AND: [has(field, w), ...stillADevice(w).map((e) => ({ NOT: has(field, e) }))] })),
  ...CARRY_BRANDS.map((b) => ({ [field]: { startsWith: `${b} `, mode: "insensitive" as const } })),
];
// The null check keeps a row without a brand from being dropped by the surrounding NOT (SQL null logic).
const bySlug = { AND: [{ brandSlug: { not: null } }, { brandSlug: { in: CARRY_BRANDS.map((b) => slugify(b)) } }] };
const spellings = [...CARRY_BRANDS, "Fjällräven"];
const byBrand = { AND: [{ brand: { not: null } }, { brand: { in: spellings, mode: "insensitive" as const } }] };

/** Rows whose own name or brand rules out a computer category: notAComputer() as a database filter. */
export const carriedReview = (): Prisma.NormalizedReviewWhereInput[] => [...byName("productName"), bySlug, byBrand];
export const carriedProduct = (): Prisma.ProductEntityWhereInput[] => [...byName("name"), bySlug, byBrand];
export const carriedFeed = (): Prisma.FeedProductWhereInput[] => [...byName("title"), byBrand];

/** Every public "in this category" filter: the stored filing, without rows that rules out (definitions.ts filed). */
export const categoryIs = (slug: string): Prisma.NormalizedReviewWhereInput => ({ categorySlug: slug, ...(COMPUTER_CATEGORIES.has(slug) ? { NOT: { OR: carriedReview() } } : {}) });
export const productCategoryIs = (slug: string): Prisma.ProductEntityWhereInput => ({ categorySlug: slug, ...(COMPUTER_CATEGORIES.has(slug) ? { NOT: { OR: carriedProduct() } } : {}) });
export const feedCategoryIs = (slug: string): Prisma.FeedProductWhereInput => ({ categorySlug: slug, ...(COMPUTER_CATEGORIES.has(slug) ? { NOT: { OR: carriedFeed() } } : {}) });
