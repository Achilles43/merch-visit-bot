import "dotenv/config";

function list(v: string | undefined): string[] {
  return (v ?? "").split(",").map((s) => s.trim()).filter(Boolean);
}

export type MultiDayMode = "both" | "either";

const multiDay = (process.env.MULTI_DAY_MODE ?? "both").trim().toLowerCase();
if (multiDay !== "both" && multiDay !== "either") {
  throw new Error(`MULTI_DAY_MODE must be "both" or "either", got "${multiDay}"`);
}

/** Product name shown to users (bot, Mini App, admin, reports). */
export const PRODUCT_NAME = "CheckShelf";

export const config = {
  env: process.env.NODE_ENV ?? "development",
  port: Number(process.env.PORT ?? 3000),
  publicBaseUrl: (process.env.PUBLIC_BASE_URL ?? "").replace(/\/+$/, ""),
  telegramToken: process.env.TELEGRAM_BOT_TOKEN ?? "",
  anthropicKey: process.env.ANTHROPIC_API_KEY ?? "",
  /** Master AI switch. AI_ENABLED=false turns all AI off even if a key is set. */
  aiEnabled: (process.env.AI_ENABLED ?? "true").trim().toLowerCase() !== "false" && Boolean(process.env.ANTHROPIC_API_KEY),
  databaseUrl: process.env.DATABASE_URL ?? "postgres://merch:merch@localhost:5432/merch",
  adminPassword: process.env.ADMIN_PASSWORD ?? "",
  multiDayMode: multiDay as MultiDayMode,
  reportChatIds: list(process.env.REPORT_CHAT_IDS),
  tz: process.env.TZ_NAME ?? "Asia/Tbilisi",
  aiConcurrency: Number(process.env.AI_CONCURRENCY ?? 3),
  /**
   * Detailed shelf analysis (Sonnet, the expensive part): "all" visits, "off", or a percentage
   * of visits picked at random, e.g. "20". Screening (Haiku, cheap) always runs when AI is on.
   */
  aiShelfPct: (() => {
    const v = (process.env.AI_SHELF_ANALYSIS ?? "all").trim().toLowerCase();
    if (v === "all") return 100;
    if (v === "off") return 0;
    const n = Number(v.replace("%", ""));
    return Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : 100;
  })(),
  devAuthBypass: process.env.DEV_AUTH_BYPASS === "1" && process.env.NODE_ENV !== "production",
  s3: {
    endpoint: process.env.S3_ENDPOINT ?? "",
    region: process.env.S3_REGION ?? "auto",
    bucket: process.env.S3_BUCKET ?? "",
    accessKeyId: process.env.S3_ACCESS_KEY_ID ?? "",
    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY ?? "",
  },
  models: {
    screening: "claude-haiku-5-5",
    shelf: "claude-sonnet-5-5",
  },
  /** Verification thresholds (spec §6). Kept in one place so they are easy to tune. */
  rules: {
    pinClusterRadiusM: 150,
    pinSamplesToLock: 3,
    maxDistanceM: { small: 100, large: 250 },
    minMinutesOnSite: { small: 10, large: 20 },
    lowAccuracyM: 200,
    maxSpeedKmh: 80,
    phashMaxDistance: 6,
    phashWindowDays: 90,
    photoMaxAgeSec: 120,
  },
} as const;

export type StoreFormat = "small" | "large";
