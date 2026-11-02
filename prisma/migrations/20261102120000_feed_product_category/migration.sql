-- Which site category a synced product belongs to (additive).
ALTER TABLE "feed_products" ADD COLUMN IF NOT EXISTS "categorySlug" TEXT;
CREATE INDEX IF NOT EXISTS "feed_products_categorySlug_idx" ON "feed_products"("categorySlug");
