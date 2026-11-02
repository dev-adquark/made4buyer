-- Where a feed product came from (additive).
ALTER TABLE "feed_products" ADD COLUMN IF NOT EXISTS "source" TEXT NOT NULL DEFAULT 'API';
