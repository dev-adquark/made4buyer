-- Daily product feed (additive).
CREATE TABLE IF NOT EXISTS "feed_products" (
    "id" TEXT NOT NULL,
    "externalKey" TEXT NOT NULL,
    "store" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "brand" TEXT,
    "category" TEXT,
    "image" TEXT,
    "url" TEXT NOT NULL,
    "price" DOUBLE PRECISION NOT NULL,
    "listPrice" DOUBLE PRECISION,
    "currency" TEXT NOT NULL,
    "rating" DOUBLE PRECISION,
    "reviews" INTEGER,
    "inStock" BOOLEAN,
    "lastSeenAt" TIMESTAMP(3) NOT NULL,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "feed_products_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "feed_products_externalKey_key" ON "feed_products"("externalKey");
CREATE INDEX IF NOT EXISTS "feed_products_lastSeenAt_idx" ON "feed_products"("lastSeenAt");
ALTER TABLE "feed_products" ENABLE ROW LEVEL SECURITY;
