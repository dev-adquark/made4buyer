-- Live price search: the day's spend counter and the saved answers shown when the day's limit is reached (additive).
CREATE TABLE IF NOT EXISTS "price_search_usage" (
    "day" TEXT NOT NULL,
    "spentUsd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "calls" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "price_search_usage_pkey" PRIMARY KEY ("day")
);
CREATE TABLE IF NOT EXISTS "price_search_answers" (
    "queryKey" TEXT NOT NULL,
    "query" TEXT NOT NULL,
    "hits" JSONB NOT NULL,
    "savedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "price_search_answers_pkey" PRIMARY KEY ("queryKey")
);
ALTER TABLE "price_search_usage" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "price_search_answers" ENABLE ROW LEVEL SECURITY;
