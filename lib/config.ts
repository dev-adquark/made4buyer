/**
 * Central environment configuration. Every external integration reports an explicit
 * status so the UI, reports and health endpoint can say BLOCKED_BY_ENVIRONMENT instead
 * of pretending an integration works.
 */

export const BLOCKED_BY_ENVIRONMENT = "BLOCKED_BY_ENVIRONMENT" as const;
export const NOT_AVAILABLE_IN_ENVIRONMENT = "NOT_AVAILABLE_IN_ENVIRONMENT" as const;
export const INSUFFICIENT_DATA = "INSUFFICIENT_DATA" as const;

function str(name: string): string | undefined {
  const value = process.env[name];
  return value && value.trim() ? value.trim() : undefined;
}

function num(name: string, fallback: number, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  const raw = str(name);
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function bool(name: string, fallback: boolean): boolean {
  const raw = str(name);
  if (raw === undefined) return fallback;
  return ["1", "true", "yes", "on"].includes(raw.toLowerCase());
}

/** Public price window, owner-approved: 8 days, so a weekly price check keeps prices shown. */
export const DEFAULT_PRICE_MAX_AGE_HOURS = 192;

export const config = {
  siteUrl: () => (str("NEXT_PUBLIC_SITE_URL") ?? "http://localhost:3000").replace(/\/+$/, ""),
  isProduction: () => process.env.NODE_ENV === "production",

  contentApi: {
    url: () => str("CONTENT_API_URL"),
    key: () => str("CONTENT_API_KEY"),
    authHeader: () => str("CONTENT_API_AUTH_HEADER") ?? "Authorization",
    authScheme: () => str("CONTENT_API_AUTH_SCHEME") ?? "Bearer",
    sourceName: () => str("CONTENT_API_SOURCE_NAME"),
    timeoutMs: () => num("CONTENT_API_TIMEOUT_MS", 15000, 1000, 60000),
    maxRetries: () => num("CONTENT_API_MAX_RETRIES", 3, 0, 6),
    maxPages: () => num("CONTENT_API_MAX_PAGES", 5, 1, 50),
    imagesLicensed: () => bool("CONTENT_API_IMAGES_LICENSED", false),
  },

  /**
   * Paid APIs (lib/ops/daily-ledger.ts). The daily limit can only be lowered; the per-call cost
   * estimates can only be raised (the providers do not report the cost of these calls to the app).
   */
  paid: {
    totalDailyCapUsd: () => num("TOTAL_PAID_DAILY_CAP_USD", 5, 0, 5),
    keywordToBlogCallUsd: () => num("KEYWORD_TO_BLOG_CALL_COST_USD", 0.5, 0.5, 100),
    rewriteCallUsd: () => num("REWRITE_CALL_COST_USD", 0.15, 0.15, 100),
    contentApiCallUsd: () => num("CONTENT_API_CALL_COST_USD", 0.05, 0.05, 100),
    imageServiceCallUsd: () => num("IMAGE_SERVICE_CALL_COST_USD", 0.01, 0.01, 100),
  },

  /**
   * Price search (lib/price-search/): the owner's own price engine, queried live when a visitor
   * searches. Server-side only. Not configured = the site simply shows no price results.
   * The engine is called with the query in `queryParam` (GET) or as JSON { [queryParam]: q, limit } (POST).
   */
  /** The daily product feed (lib/feed/products.ts): the owner's price API, deals endpoint. */
  productFeed: {
    base: () => (str("RIGHTPRICE_API_BASE") ?? "https://rightprice.site/api/v1").replace(/\/+$/, ""),
    key: () => str("RIGHTPRICE_API_KEY") ?? str("PRICE_SEARCH_API_KEY"),
    limit: () => num("PRODUCT_FEED_LIMIT", 500, 1, 500),
    /** Worst case per result returned; the request is sized so a run cannot cost more than maxRunUsd. */
    costPerResultUsd: () => num("PRODUCT_FEED_COST_PER_RESULT_USD", 0.0035, 0.0035, 1),
    maxRunUsd: () => num("PRODUCT_FEED_MAX_RUN_USD", 1.75, 0.0035, 2),
    /** Feed products last seen longer ago than this are not shown. */
    maxAgeDays: () => num("PRODUCT_FEED_MAX_AGE_DAYS", 21, 1, 60),
    /** Pause between the category searches (the API allows 60 a minute). */
    queryDelayMs: () => num("PRODUCT_FEED_QUERY_DELAY_MS", 1100, 0, 10_000),
  },

  priceSearch: {
    url: () => str("PRICE_SEARCH_API_URL"),
    key: () => str("PRICE_SEARCH_API_KEY"),
    authHeader: () => str("PRICE_SEARCH_API_AUTH_HEADER") ?? "Authorization",
    /** "Bearer" (default), or "" to send the key as the bare header value (e.g. x-api-key). */
    authScheme: () => (process.env.PRICE_SEARCH_API_AUTH_SCHEME !== undefined ? process.env.PRICE_SEARCH_API_AUTH_SCHEME.trim() : "Bearer"),
    method: () => (str("PRICE_SEARCH_API_METHOD")?.toUpperCase() === "POST" ? ("POST" as const) : ("GET" as const)),
    queryParam: () => str("PRICE_SEARCH_API_QUERY_PARAM") ?? "q",
    limitParam: () => str("PRICE_SEARCH_API_LIMIT_PARAM") ?? "limit",
    timeoutMs: () => num("PRICE_SEARCH_TIMEOUT_MS", 12000, 1000, 20000),
    maxResults: () => num("PRICE_SEARCH_MAX_RESULTS", 40, 1, 40),
    /** The same query is answered from the cache for this long (one engine call per distinct query). */
    cacheSeconds: () => num("PRICE_SEARCH_CACHE_SECONDS", 900, 0, 86_400),
    /** Live search spend limit per business day, in USD: equal to or lower than the limit of all paid APIs. */
    dailyCapUsd: () => Math.min(num("PRICE_SEARCH_DAILY_CAP_USD", 5, 0, 5), num("TOTAL_PAID_DAILY_CAP_USD", 5, 0, 5)),
    /** What the engine charges per result returned (its Apify actor: $0.0035). */
    costPerResultUsd: () => num("PRICE_SEARCH_COST_PER_RESULT_USD", 0.0035, 0.0035, 1),
  },

  aiGuides: {
    url: () => str("KEYWORD_TO_BLOG_API_URL"),
    key: () => str("KEYWORD_TO_BLOG_API_KEY"),
    /** Primary key first, then the fallback key (used when the primary returns an error). */
    keys: () => [...new Set([str("KEYWORD_TO_BLOG_API_KEY"), str("KEYWORD_TO_BLOG_API_KEY_SECONDARY")].filter((k): k is string => Boolean(k)))],
    timeoutMs: () => num("KEYWORD_TO_BLOG_TIMEOUT_MS", 270000, 5000, 280000),
    maxWords: () => num("KEYWORD_TO_BLOG_MAX_WORDS", 1200, 300, 4000),
    /** Draft original guides for newly reviewed products (never auto-approved). Off by default. */
    autoGenerate: () => bool("GUIDE_AUTOGEN_ENABLED", false),
    /** Keyword-to-Blog requests per day the auto job may use (plan quota). */
    dailyLimit: () => num("KEYWORD_TO_BLOG_DAILY_LIMIT", 3, 0, 500),
  },

  ingest: {
    maxItemsPerRun: () => num("INGEST_MAX_ITEMS_PER_RUN", 50, 1, 1000),
    autoPublish: () => bool("AUTO_PUBLISH_ENABLED", true),
  },

  freshness: {
    /** A published review whose source article is older than this is flagged in Admin (information only). */
    reviewMonths: () => num("STALE_REVIEW_MONTHS", 18, 1, 120),
    /** A published AI-assisted guide older than this is flagged for a refresh. */
    guideMonths: () => num("STALE_GUIDE_MONTHS", 12, 1, 120),
  },

  taxonomy: {
    autoAcceptThreshold: () => num("TAXONOMY_AUTO_ACCEPT_THRESHOLD", 0.8, 0, 1),
  },

  entities: {
    lowConfidenceThreshold: () => num("ENTITY_LOW_CONFIDENCE_THRESHOLD", 0.6, 0, 1),
  },

  /** Commerce engine data shown publicly (prices, offers). */
  commerce: {
    /** A stored price is shown only while its observation is at most this many hours old (default 8 days). */
    priceMaxAgeHours: () => num("PRODUCT_PRICE_MAX_AGE_HOURS", DEFAULT_PRICE_MAX_AGE_HOURS, 1, 24 * 30),
  },

  /**
   * Affiliate provider(s) for retailer links (lib/affiliate/provider.ts): none (default; links stay
   * plain), amazon, skimlinks, impact, or a comma list tried in order.
   */
  affiliate: {
    provider: () => (str("AFFILIATE_PROVIDER") ?? "none").toLowerCase(),
  },

  links: {
    timeoutMs: () => num("LINK_VERIFY_TIMEOUT_MS", 8000, 1000, 30000),
    maxRedirects: () => num("LINK_VERIFY_MAX_REDIRECTS", 8, 1, 15),
    intervalHours: () => num("LINK_VERIFY_INTERVAL_HOURS", 24, 1, 24 * 14),
    batchSize: () => num("LINK_VERIFY_BATCH_SIZE", 100, 1, 1000),
  },

  images: {
    enrichmentUrl: () => str("IMAGE_ENRICHMENT_URL"),
    enrichmentKey: () => str("IMAGE_ENRICHMENT_API_KEY"),
    pexelsKey: () => str("PEXELS_API_KEY"),
    /** Overridable only so tests can point at a local stub. */
    pexelsBaseUrl: () => (str("PEXELS_API_BASE_URL") ?? "https://api.pexels.com/v1").replace(/\/+$/, ""),
    cdnTemplate: () => str("IMAGE_CDN_URL_TEMPLATE"),
    requireLicense: () => bool("IMAGE_REQUIRE_LICENSE", true),
    timeoutMs: () => num("IMAGE_TIMEOUT_MS", 10000, 1000, 30000),
  },

  admin: {
    email: () => str("ADMIN_EMAIL"),
    password: () => str("ADMIN_PASSWORD"),
    sessionSecret: () => str("ADMIN_SESSION_SECRET"),
    sessionHours: () => num("ADMIN_SESSION_HOURS", 8, 1, 72),
  },

  cronSecret: () => str("CRON_SECRET"),

  gsc: {
    siteUrl: () => str("GSC_SITE_URL"),
    serviceAccountJson: () => str("GSC_SERVICE_ACCOUNT_JSON"),
    inspectionsPerRun: () => num("GSC_INSPECTIONS_PER_RUN", 50, 1, 500),
  },

  analytics: {
    externalId: () => str("NEXT_PUBLIC_ANALYTICS_ID"),
    minImpressionsForCtr: () => num("ANALYTICS_MIN_IMPRESSIONS", 100, 1, 1_000_000),
  },

  sponsored: {
    enabled: () => bool("FEATURE_SPONSORED_PLACEMENTS", false),
  },

  csv: {
    maxBytes: () => num("CSV_MAX_BYTES", 1_000_000, 1024, 10_000_000),
    maxRows: () => num("CSV_MAX_ROWS", 5000, 1, 50_000),
  },

  /** Apify Web Scraper: the source of genuine editorial reviews (server-side token only). */
  apify: {
    token: () => str("APIFY_API_TOKEN"),
    actorId: () => str("APIFY_ACTOR_ID") ?? "apify/web-scraper",
    /** Overridable only so tests can point at a local stub. */
    baseUrl: () => (str("APIFY_API_BASE_URL") ?? "https://api.apify.com/v2").replace(/\/+$/, ""),
    runTimeoutSecs: () => num("APIFY_RUN_TIMEOUT_SECS", 1800, 60, 7200),
    memoryMb: () => num("APIFY_MEMORY_MB", 2048, 256, 8192),
    maxItemsPerCollect: () => num("APIFY_MAX_ITEMS_PER_COLLECT", 100, 1, 1000),
    /** Hard monthly cap (USD, UTC month) for review-scraping runs (lib/pipeline/review-budget.ts). */
    reviewMonthlyBudgetUsd: () => num("REVIEW_SCRAPE_MONTHLY_BUDGET_USD", 10, 0, 10_000),
    /** Expected cost of one review run, counted for runs whose usage Apify has not reported yet. */
    reviewRunEstimateUsd: () => num("REVIEW_SCRAPE_RUN_ESTIMATE_USD", 0.5, 0.01, 1_000),
    /**
     * Expected cost of one commerce (product/deal) run, counted for in-flight runs whose usage Apify
     * has not reported yet (lib/commerce/pipeline.ts commerceBudget). Without this floor, a cold start
     * or a long pause (no run has ever reported a cost yet) lets commerceBudget's in-flight estimate
     * sit at $0 regardless of how many runs are actually running, so a burst of starts in one slot is
     * not budget-gated until the first few settle. Tune this from the Apify console's real per-run cost.
     */
    commerceRunEstimateUsd: () => num("COMMERCE_RUN_ESTIMATE_USD", 0.1, 0.01, 1_000),
    /**
     * The most one run may charge (sent as maxTotalChargeUsd) and what is reserved from the daily
     * limit when it starts: one brand's commerce run; one review source's run (never below the review
     * estimate); and a run covering many brands.
     */
    commerceRunMaxUsd: () => num("APIFY_COMMERCE_RUN_MAX_USD", 0.25, 0.05, 2),
    reviewRunMaxUsd: () => Math.min(2, Math.max(num("APIFY_REVIEW_RUN_MAX_USD", 0.5, 0.05, 2), num("REVIEW_SCRAPE_RUN_ESTIMATE_USD", 0.5, 0.01, 1_000))),
    largeRunMaxUsd: () => num("APIFY_LARGE_RUN_MAX_USD", 1, 0.05, 2),
    /** Price of one compute unit (1 GB for 1 hour), used to shorten a run's timeout to what its maximum pays for. */
    usdPerComputeUnit: () => num("APIFY_USD_PER_COMPUTE_UNIT", 0.4, 0.4, 100),
  },

  /**
   * Content rewrite (lib/pipeline/rewrite.ts): a server-side Claude API call that rewrites one
   * EXCERPT-rights review's body in original wording (every factual claim preserved, no copied
   * phrasing), so it can be shown in full as Made4Buyers' own content with no third-party
   * attribution. A rewrite too similar to the original (REWRITE_MAX_SIMILARITY_PCT) is rejected,
   * not stored, and retried later (up to REWRITE_MAX_ATTEMPTS).
   */
  rewrite: {
    /** OpenRouter (OpenAI-compatible chat completions); used first when set. */
    openRouterKey: () => str("OPENROUTER_API_KEY"),
    openRouterModel: () => str("OPENROUTER_MODEL") ?? "openai/gpt-4o",
    /** Overridable only so tests can point at a local stub. */
    openRouterBaseUrl: () => (str("OPENROUTER_API_BASE_URL") ?? "https://openrouter.ai/api/v1").replace(/\/+$/, ""),
    apiKey: () => str("ANTHROPIC_API_KEY"),
    baseUrl: () => (str("ANTHROPIC_API_BASE_URL") ?? "https://api.anthropic.com").replace(/\/+$/, ""),
    model: () => str("REWRITE_MODEL") ?? "claude-sonnet-5-5",
    monthlyBudgetUsd: () => num("REWRITE_MONTHLY_BUDGET_USD", 10, 1, 1_000),
    runEstimateUsd: () => num("REWRITE_RUN_ESTIMATE_USD", 0.02, 0.001, 10),
    perRunLimit: () => num("REWRITE_PER_RUN_LIMIT", 10, 1, 200),
    maxAttempts: () => num("REWRITE_MAX_ATTEMPTS", 3, 1, 10),
    /** A rewrite sharing more than this fraction of 5-word shingles with the original is too similar: rejected. */
    maxSimilarityPct: () => num("REWRITE_MAX_SIMILARITY_PCT", 35, 1, 100) / 100,
  },

  /** Test-only escape hatch so integration/E2E suites can verify links against loopback stubs. */
  allowLoopbackForTests: () =>
    bool("UNSAFE_ALLOW_LOOPBACK_FOR_TESTS", false) && process.env.VERCEL_ENV !== "production",
};

export type IntegrationState = "READY" | typeof BLOCKED_BY_ENVIRONMENT;

export function integrationStatus() {
  const state = (ok: boolean): IntegrationState => (ok ? "READY" : BLOCKED_BY_ENVIRONMENT);
  return {
    database: state(Boolean(str("DATABASE_URL"))),
    contentApi: state(Boolean(config.contentApi.url())),
    apify: state(Boolean(config.apify.token())),
    priceSearch: state(Boolean(config.priceSearch.url())),
    productFeed: state(Boolean(config.productFeed.key())),
    aiGuides: state(Boolean(config.aiGuides.url() && config.aiGuides.key())),
    imageProvider: state(Boolean(config.images.enrichmentUrl() || config.images.pexelsKey())),
    imageCdn: state(Boolean(config.images.cdnTemplate())),
    gsc: state(Boolean(config.gsc.siteUrl() && config.gsc.serviceAccountJson())),
    admin: state(Boolean(config.admin.email() && config.admin.password() && config.admin.sessionSecret())),
    cron: state(Boolean(config.cronSecret())),
    externalAnalytics: state(Boolean(config.analytics.externalId())),
  };
}

export function releaseInfo() {
  return {
    version: process.env.npm_package_version ?? "1.0.0",
    commit: str("VERCEL_GIT_COMMIT_SHA") ?? str("GIT_COMMIT_SHA") ?? null,
    environment: str("VERCEL_ENV") ?? process.env.NODE_ENV ?? "development",
  };
}

/** The public price window in words, for page copy: "8 days", or "36 hours" when it is not whole days. */
export function priceWindowLabel(hours: number = config.commerce.priceMaxAgeHours()): string {
  if (hours >= 48 && hours % 24 === 0) return `${hours / 24} days`;
  return hours === 1 ? "1 hour" : `${hours} hours`;
}
