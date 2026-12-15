import "dotenv/config";
import { tmpdir } from "node:os";
import { isAbsolute, normalize, resolve } from "node:path";
import { z } from "zod";
import { workerLanesSchema } from "./workerLanes";

const DEFAULT_TESSERACT_LANG_PATH = resolve(__dirname, "../..");
const DEFAULT_RECEIPT_UPLOAD_TEMP_ROOT = resolve(tmpdir(), "finsight-receipt-uploads");

const envSchema = z.object({
  DATABASE_URL: z.string().min(1),
  DIRECT_URL: z.string().min(1),
  SUPABASE_URL: z.string().url(),
  SUPABASE_ANON_KEY: z.string().min(1),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),
  SUPABASE_STORAGE_BUCKET: z.string().default("receipts"),
  CSV_SOURCE_RETENTION_DAYS: z.coerce.number().int().min(30).max(365).default(90),
  PORT: z.coerce.number().default(4000),
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  CORS_ORIGIN: z.string().default("http://localhost:5173"),
  /**
   * How many reverse proxies sit in front of this process.
   *
   * This is a NUMBER OF HOPS, not a boolean, and the difference is the whole
   * point. `trust proxy: true` tells Express to believe the left-most entry in
   * `X-Forwarded-For` — which any client can write — so a rate limiter keyed on
   * `req.ip` becomes trivially evadable. A hop count makes Express take the
   * n-th address from the RIGHT, i.e. the one our own nginx appended, which a
   * client cannot forge.
   *
   * Left unset it is 0 (trust nothing), which is right for `npm run dev` where
   * the process is the edge. Deployed behind the nginx in docker-compose it is
   * 1. It has NO DEFAULT IN PRODUCTION on purpose — see the assertion below.
   */
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(10).optional(),
  /**
   * Shared secret for the detailed half of the readiness probe.
   *
   * `/health/ready` returns queue depths and the stalled-deletion count. Each
   * is minor alone; together they are a live load-and-backlog readout for an
   * unauthenticated caller. The plain ready/not-ready verdict stays public
   * because that is what a load balancer needs — the numbers do not.
   *
   * Unset in production means the numbers are simply never returned, so a
   * forgotten variable fails closed rather than open. Outside production they
   * are always returned, because a probe you have to authenticate to read is a
   * probe nobody uses while developing.
   */
  HEALTH_DETAIL_TOKEN: z.string().optional(),
  /**
   * Daily ceilings on billed calls across ALL owners together; see
   * SHARED_BUDGETS in rateLimit.middleware.ts. Size them from what you are
   * willing to spend in a day, not from expected use. There is no "off": a
   * ceiling you forgot to set should still be a ceiling.
   */
  SHARED_DAILY_AI_ANSWERS: z.coerce.number().int().min(1).default(5_000),
  SHARED_DAILY_CATEGORY_SUGGESTIONS: z.coerce.number().int().min(1).default(30_000),
  SHARED_DAILY_RECEIPT_SCANS: z.coerce.number().int().min(1).default(3_000),
  /**
   * When usage is worth a warning, as a share of a daily cap. A shared budget
   * reaching it warns once per day, before the product stops for everyone; an
   * owner reaching it on USAGE_ALERT_DAYS separate days within one day more
   * than that is reported as sustained use (services/usageAlerts.service.ts).
   * Reports only — nothing is ever refused because of these two.
   */
  USAGE_ALERT_SHARE: z.coerce.number().gt(0).lt(1).default(0.8),
  USAGE_ALERT_DAYS: z.coerce.number().int().min(2).max(14).default(3),
  /** Sentry project DSN. Empty means no error reports are sent anywhere. */
  SENTRY_DSN: z.string().optional().default(""),
  /** Where the web client is served, for auth email redirect links. */
  WEB_APP_URL: z.string().url().default("http://localhost:5173"),
  /** The mobile app's deep-link scheme root, for auth email redirect links. */
  MOBILE_APP_URL: z.string().default("finsight://"),
  GOOGLE_GEMINI_API_KEY: z.string().optional().default(""),
  // Tried only when the main key answers 429 or 5xx (e.g. a free-tier key behind a paid one).
  GOOGLE_GEMINI_FALLBACK_API_KEY: z.string().optional().default(""),
  OPENROUTER_API_KEY: z.string().optional().default(""),
  /**
   * Lets Ask FinSight spend one extra Gemini call to pick lookups (ranking,
   * filters, comparisons) before answering. Off in tests regardless; turn off
   * here if the free-tier quota runs short.
   */
  ASK_FINSIGHT_TOOLS_ENABLED: z.enum(["true", "false"]).default("true").transform((value) => value === "true"),
  /** Veryfi credentials are inert unless the unified receipt dispatch gate approves a call. */
  VERYFI_CLIENT_ID: z.string().optional().default(""),
  VERYFI_CLIENT_SECRET: z.string().optional().default(""),
  VERYFI_USERNAME: z.string().optional().default(""),
  VERYFI_API_KEY: z.string().optional().default(""),
  TESSERACT_LANG: z
    .string()
    .regex(/^[A-Za-z0-9_]+(?:\+[A-Za-z0-9_]+)*$/, "use Tesseract language codes joined by +")
    .default("eng"),
  TESSERACT_LANG_PATH: z
    .string()
    .trim()
    .min(1)
    .default(DEFAULT_TESSERACT_LANG_PATH)
    .transform((value) => resolve(value)),
  RECEIPT_UPLOAD_TEMP_ROOT: z
    .string()
    .trim()
    .min(1)
    .default(DEFAULT_RECEIPT_UPLOAD_TEMP_ROOT)
    .refine((value) => isAbsolute(value) && normalize(value) === value, {
      message: "must be an absolute normalized path without parent traversal",
    })
    .transform((value) => resolve(value)),
  ANOMALY_NEAR_DUPLICATE_ENABLED: z.enum(["true", "false"]).default("false").transform((value) => value === "true"),
  ANOMALY_VELOCITY_ENABLED: z.enum(["true", "false"]).default("false").transform((value) => value === "true"),
  ANOMALY_TRENDS_ENABLED: z.enum(["true", "false"]).default("false").transform((value) => value === "true"),
  ANOMALY_BEHAVIORAL_NOVELTY_ENABLED: z.enum(["true", "false"]).default("false").transform((value) => value === "true"),
  ANOMALY_RECURRING_ENABLED: z.enum(["true", "false"]).default("false").transform((value) => value === "true"),
  /**
   * Isolation Forest (shadow mode). Unlike the other detector flags, enabling
   * this produces SHADOW-status findings only — nothing owner-visible — and it
   * additionally requires the ML worker at ML_WORKER_URL to be running. If the
   * worker is down the analysis job still completes on the deterministic
   * detectors (fail open).
   */
  ANOMALY_ISOLATION_FOREST_ENABLED: z.enum(["true", "false"]).default("false").transform((value) => value === "true"),
  /** The Python scoring sidecar (ml/worker/server.py). Local-only by default. */
  ML_WORKER_URL: z.string().url().default("http://127.0.0.1:8321"),
  WORKER_LANES: workerLanesSchema,
  /**
   * How long the worker sleeps after a pass that claimed nothing.
   *
   * The default trades idle database load for pickup latency: an upload waits
   * at most one interval to be claimed, and a pass that claimed something is
   * followed immediately, so this only governs an idle replica. At 1s that is
   * roughly half a million queries a day per idle replica — cheap on one
   * local Postgres, not cheap across several replicas on a metered hosted
   * one. An operator who needs to back it off should not need a rebuild.
   *
   * Clamped rather than rejected, and unparseable/empty/zero falls back to the
   * default: this is a tuning knob, and refusing to boot the queue consumers
   * over a mistyped poll interval would cost more than the mistype does. The
   * floor keeps a typo like `1` from turning the loop into a busy spin; the
   * ceiling keeps an upload from waiting minutes to be claimed.
   */
  RECEIPT_WORKER_IDLE_POLL_MS: z
    .preprocess((raw) => {
      const value = Number(raw);
      return Number.isFinite(value) && value > 0 ? value : 1_000;
    }, z.number())
    .transform((value) => Math.min(60_000, Math.max(250, Math.round(value)))),
  /**
   * Plan pricing and allowances, read only by config/plans.ts. Provisional
   * defaults until the price and limits are decided; unset uses them.
   */
  PLUS_BILLING_MODE: z.enum(["sandbox", "manual"]).optional(),
  PLUS_PRICE_PESOS: z.coerce.number().int().min(1).max(100_000).default(99),
  PLUS_PERIOD_DAYS: z.coerce.number().int().min(1).max(366).default(30),
  PLAN_FREE_RECEIPT_SCANS: z.coerce.number().int().min(0).default(15),
  PLAN_PLUS_RECEIPT_SCANS: z.coerce.number().int().min(0).default(150),
  PLAN_FREE_AI_CREDITS: z.coerce.number().int().min(0).default(10),
  PLAN_PLUS_AI_CREDITS: z.coerce.number().int().min(0).default(100),
  PLAN_FREE_CSV_IMPORTS: z.coerce.number().int().min(0).default(2),
  PLAN_PLUS_CSV_IMPORTS: z.coerce.number().int().min(0).default(30),
  PLAN_FREE_BUSINESS_PROFILES: z.coerce.number().int().min(1).default(1),
  PLAN_PLUS_BUSINESS_PROFILES: z.coerce.number().int().min(1).default(3),
  /** Comma-separated user ids that skip plan allowances (test accounts). Usage is still counted. */
  PLAN_UNLIMITED_USER_IDS: z
    .string()
    .default("")
    .refine((value) => /^\s*(\d+\s*(,\s*\d+\s*)*)?$/.test(value), "a comma-separated list of user ids")
    .transform((value) => value.split(",").map((id) => id.trim()).filter(Boolean).map(Number)),
  /**
   * Where owners send a manual Plus payment. Empty shows "not configured" to
   * owners and admins; never fill these with an example number.
   */
  PAYMENT_GOTYME_NAME: z.string().trim().max(80).default(""),
  PAYMENT_GOTYME_NUMBER: z.string().trim().max(30).default(""),
  PAYMENT_MAYA_NAME: z.string().trim().max(80).default(""),
  PAYMENT_MAYA_NUMBER: z.string().trim().max(30).default(""),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  /*
   * The one place `console.error` is deliberate rather than an oversight.
   *
   * This runs before the process is configured at all, and pino is disabled
   * under NODE_ENV=test — so routing this through the logger would make a
   * misconfigured environment fail SILENTLY in exactly the situation where the
   * message is the only thing that explains the crash. Everything after boot
   * uses the logger.
   */
  console.error("Invalid environment variables:", parsed.error.flatten().fieldErrors);
  throw new Error("Invalid environment variables — check backend/.env against .env.example");
}

/*
 * A production process behind a proxy that has not been told so keys every
 * rate limit on the proxy's own address — one bucket for the entire internet,
 * which turns a single wrong password into a site-wide lockout. A production
 * process NOT behind a proxy that claims to be is the mirror failure: clients
 * spoof `X-Forwarded-For` and every limit becomes optional.
 *
 * Neither is detectable at runtime, and both are silent. So production must
 * state which it is rather than inherit a default that is wrong half the time.
 */
if (parsed.data.NODE_ENV === "production" && parsed.data.TRUST_PROXY_HOPS === undefined) {
  throw new Error(
    "TRUST_PROXY_HOPS must be set explicitly in production. Use 1 behind the bundled nginx, " +
      "or 0 if the Node process is itself the public edge. See backend/.env.example.",
  );
}

export const env = {
  ...parsed.data,
  TRUST_PROXY_HOPS: parsed.data.TRUST_PROXY_HOPS ?? 0,
  // Simulated checkout everywhere unless manual review is asked for explicitly.
  PLUS_BILLING_MODE: parsed.data.PLUS_BILLING_MODE ?? "sandbox",
};
