-- Data API (additive): keys (only the SHA-256 of a key is stored; the key is shown once) and a request log.
CREATE TABLE IF NOT EXISTS "data_api_keys" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "keyHash" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "ratePerMinute" INTEGER NOT NULL DEFAULT 60,
    "dailyQuota" INTEGER NOT NULL DEFAULT 5000,
    "allowedPaths" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3),
    "requestCount" INTEGER NOT NULL DEFAULT 0,
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "data_api_keys_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "data_api_keys_keyHash_key" ON "data_api_keys"("keyHash");

CREATE TABLE IF NOT EXISTS "data_api_requests" (
    "id" TEXT NOT NULL,
    "keyId" TEXT,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "method" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "query" TEXT,
    "status" INTEGER NOT NULL,
    "code" TEXT,
    "durationMs" INTEGER NOT NULL DEFAULT 0,
    "ipHash" TEXT,

    CONSTRAINT "data_api_requests_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "data_api_requests_at_idx" ON "data_api_requests"("at");
CREATE INDEX IF NOT EXISTS "data_api_requests_keyId_at_idx" ON "data_api_requests"("keyId", "at");
ALTER TABLE "data_api_keys" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "data_api_requests" ENABLE ROW LEVEL SECURITY;
