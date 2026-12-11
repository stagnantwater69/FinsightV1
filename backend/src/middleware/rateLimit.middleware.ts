import { createHash } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";
import { logger } from "../config/logger";
import { env } from "../config/env";
import { reportError } from "../config/errorReporting";
import { requestContext, securityEvent } from "../lib/securityLog";
import { timeSpan } from "../lib/requestTiming";

/**
 * A burst guard for the endpoints that spend real money.
 *
 * WHY THIS EXISTS. Uploading a receipt runs OCR and can call a vision model
 * and the categoriser; asking FinSight a question calls Gemini or OpenRouter.
 * Every one of those is billed per request, and before this there was nothing
 * server-side stopping the same call repeating forever. The realistic failure
 * is not an attacker — it is a retry loop in a client, or a `useEffect` with a
 * wrong dependency array firing an upload on every render. Either can spend a
 * lot of money in the minutes before anyone notices.
 *
 * WHAT IT IS AND IS NOT. This is a burst guard, deliberately, not a quota. The
 * limits are set so that no human working normally can reach them, and a loop
 * reaches them within seconds. It is NOT a defence against a determined
 * attacker with a valid account — that needs a sustained-usage budget and
 * alerting, which is a different piece of work. Saying so here so nobody reads
 * this file and assumes the cost problem is fully solved.
 *
 * KEYED PER USER, not per IP. These routes all sit behind requireAuth, and
 * several owners sharing one shop's connection is a normal case in this market
 * — an IP-keyed limiter would have them throttling each other. The IP fallback
 * only matters if this is ever mounted before auth.
 *
 * DURABLE, in Postgres, for every deployed process: the `ApiRateLimit` table
 * (one upsert per request, see the `durableRateLimitMiddleware` branch below)
 * so a limit survives restarts and applies once across every replica — the
 * repo's "never in-memory" non-negotiable. The in-memory `buckets` Map further
 * down is the NODE_ENV=test stub only, kept so the ordinary unit suites need
 * no database; tests/integration/rateLimitDurability.test.ts pins the deployed
 * branch explicitly.
 */

interface Bucket {
  count: number;
  /** Epoch ms at which this bucket resets. */
  resetAt: number;
}

const buckets = new Map<string, Bucket>();

/**
 * Drops buckets that have already expired.
 *
 * Without this the Map grows once per user per limiter and never shrinks —
 * small, but it is a leak, and a leak in a process meant to run for weeks.
 * `unref()` so this timer never by itself keeps the process (or a test runner)
 * alive.
 */
const SWEEP_INTERVAL_MS = 5 * 60 * 1000;
const sweepTimer = setInterval(() => {
  const now = Date.now();
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(key);
  }
}, SWEEP_INTERVAL_MS);
sweepTimer.unref();

export interface RateLimitOptions {
  /** Distinguishes limiters so two on one route do not share a bucket. */
  name: string;
  /** Requests allowed per window. */
  limit: number;
  windowMs: number;
  /**
   * What to count per, when "the signed-in user, else their IP" is wrong.
   *
   * The unauthenticated auth routes are exactly that case. Keyed on IP alone
   * they are either useless or dangerous: a whole market town behind one
   * cellular NAT shares a bucket, while an attacker with a phone tether has as
   * many buckets as they care to reconnect for. Keyed additionally on the
   * address being attacked, one account cannot be sprayed no matter where the
   * requests come from, and one person's typos cannot lock out their
   * neighbours.
   *
   * Returning `undefined` skips the limiter for that request — used when the
   * field this keys on is absent, which means the body is malformed and Zod is
   * about to reject it anyway.
   */
  identify?: (req: Request) => string | undefined;
  /** Error codes that prove the guarded operation never received a verdict. */
  refundOnErrorCodes?: readonly string[];
  /**
   * The 429 body, when "you sent too many requests" is the wrong thing to say.
   * A shared budget refuses people who sent one request, so it needs its own
   * code and words.
   */
  refusal?: { code: string; message: (retryAfter: string) => string };
  /**
   * Report the first refusal of each window to the logs and Sentry. For the
   * shared budgets, where running out means the product stopped working for
   * everyone and somebody should find out before the owners tell them.
   */
  alertWhenExhausted?: boolean;
  /**
   * Report the first refusal of each window per owner. For the per-owner daily
   * caps: one owner reaching a whole day's allowance is either the heaviest
   * real day anyone has had or a script, and either is worth a look. Only
   * meaningful on a limiter keyed per signed-in user.
   */
  reportOwnerWhenExhausted?: boolean;
}

function refusalBody(refusal: RateLimitOptions["refusal"], resetSeconds: number) {
  const retryAfter = humanRetryAfter(resetSeconds);
  return {
    code: refusal?.code ?? "RATE_LIMITED",
    retryAfterSeconds: resetSeconds,
    error: refusal
      ? refusal.message(retryAfter)
      : `Too many requests in a short time. Please wait about ${retryAfter} and try again.`,
  };
}

/**
 * Reports a limiter crossing a line worth knowing about. Called with every
 * count a limiter returns; each line is crossed exactly once per window
 * because counts only ever rise by one, so this needs no state of its own.
 *
 *   - A shared budget at USAGE_ALERT_SHARE of its ceiling: a warning while
 *     there is still time to raise it, rather than only once it has stopped
 *     the product for everyone.
 *   - A shared budget exhausted.
 *   - One owner exhausting a daily cap. The numeric user id is the only thing
 *     about them that leaves the process.
 */
export function reportUsageMilestones(options: RateLimitOptions, identity: string, count: number): void {
  const { name, limit } = options;
  if (options.alertWhenExhausted) {
    if (count === Math.ceil(limit * env.USAGE_ALERT_SHARE) && count <= limit) {
      logger.warn({ limiter: name, limit, count }, "shared rate-limit budget nearing its ceiling");
      reportError(new Error(`Shared rate-limit budget "${name}" reached ${count} of ${limit}`), {
        level: "warning",
        limiter: name,
        fingerprint: ["shared-budget-nearing", name],
      });
    }
    if (count === limit + 1) {
      logger.error({ limiter: name, limit }, "shared rate-limit budget exhausted");
      reportError(new Error(`Shared rate-limit budget "${name}" exhausted at ${limit}`), {
        level: "warning",
        limiter: name,
        fingerprint: ["shared-budget-exhausted", name],
      });
    }
  }
  const ownerId = /^u(\d+)$/.exec(identity)?.[1];
  if (options.reportOwnerWhenExhausted && ownerId && count === limit + 1) {
    logger.warn({ limiter: name, limit, ownerId }, "owner reached a daily cap");
    reportError(new Error(`Owner reached daily cap "${name}" (${limit})`), {
      level: "warning",
      limiter: name,
      ownerId,
      fingerprint: ["owner-daily-cap", name, ownerId],
    });
  }
}

interface RateLimitRefund {
  errorCodes: readonly string[];
  refund: () => Promise<void>;
}

type RefundLocals = Record<string, unknown> & { rateLimitRefunds?: RateLimitRefund[] };

function registerRefund(
  res: Response,
  errorCodes: readonly string[] | undefined,
  refund: () => Promise<void>,
): void {
  if (!errorCodes || errorCodes.length === 0) return;
  const locals = res.locals as RefundLocals;
  (locals.rateLimitRefunds ??= []).push({ errorCodes, refund });
}

/** Runs matching one-shot refunds before the error response is committed. */
export function refundRateLimitsForError(res: Response, errorCode: string): Promise<void> | null {
  if (!res.locals) return null;
  const locals = res.locals as RefundLocals;
  const registered = locals.rateLimitRefunds ?? [];
  const matching = registered.filter((item) => item.errorCodes.includes(errorCode));
  if (matching.length === 0) return null;
  locals.rateLimitRefunds = registered.filter((item) => !matching.includes(item));
  return Promise.all(
    matching.map((item) => item.refund().catch((error) => {
      logger.error({ err: error }, "Could not refund a rate-limit attempt after an unavailable dependency");
    })),
  ).then(() => undefined);
}

/**
 * Keys a limiter on the request's email field, so one account cannot be sprayed.
 *
 * HASHED, NOT RAW, for two reasons. The identity becomes the primary key of a
 * varchar(255) row in ApiRateLimit, and this limiter runs BEFORE Zod — so an
 * attacker could post a kilobyte-long "address" and turn a rate-limit check
 * into a database error, which is a 500 on the login route from an unvalidated
 * body. A digest is fixed-length, so no input can overflow the column. It also
 * keeps the address itself out of that table: the limiter only ever needs to
 * know that two requests name the SAME account, never which one.
 *
 * Normalisation (trim + lowercase) happens before hashing, so "Owner@Shop.PH"
 * and "owner@shop.ph" still land in one bucket — otherwise the limit is
 * bypassed by holding down shift. The `e` prefix is kept so an email-keyed
 * identity can never collide with the `u`/`ip` ones.
 */
export function byEmail(req: Request): string | undefined {
  const email = (req.body as { email?: unknown } | undefined)?.email;
  if (typeof email !== "string" || !email.trim()) return undefined;
  // 128 bits of a SHA-256 is far past any collision concern for a bucket key,
  // and keeps the stored key short enough to read in a query result.
  return `e${createHash("sha256").update(email.trim().toLowerCase()).digest("hex").slice(0, 32)}`;
}

/** Exported for tests, so a suite can start from a known state. */
export function resetRateLimits() {
  buckets.clear();
}

export async function cleanUpExpiredRateLimits(): Promise<number> {
  const deleted = await prisma.apiRateLimit.deleteMany({ where: { expiresAt: { lt: new Date() } } });
  return deleted.count;
}

/**
 * Who this request counts against.
 *
 * The IP branch is only as good as `app.set("trust proxy", …)` in app.ts. With
 * that unset behind a reverse proxy, `req.ip` is the proxy's own address for
 * every caller on earth and this returns one identity for all of them — which
 * is why env.ts refuses to boot a production process that has not stated its
 * proxy depth.
 */
function identityFor(req: Request, identify?: RateLimitOptions["identify"]): string | undefined {
  if (identify) return identify(req);
  return req.user?.id !== undefined ? `u${req.user.id}` : `ip${req.ip ?? "unknown"}`;
}

/**
 * How long to wait, in words a shop owner reads rather than a number they have
 * to divide.
 *
 * The 429 body used to interpolate raw seconds, which on the hour-long auth
 * buckets produced "Please wait about 2275 seconds and try again." Nobody
 * converts that in their head; it reads as a system fault rather than as a
 * wait, and the honest answer — "about 38 minutes" — is the same fact stated
 * usefully. Rounded UP, so the message never expires later than it promises.
 *
 * `Retry-After` keeps carrying the exact seconds: that header is for machines,
 * and this string is for people.
 */
export function humanRetryAfter(seconds: number): string {
  if (seconds < 60) return `${seconds} second${seconds === 1 ? "" : "s"}`;

  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"}`;

  const hours = Math.round(minutes / 60);
  // 90+ minutes reads better as "about an hour and a half" than "2 hours", but
  // the buckets here top out at an hour, so a plain hour count is enough and
  // an extra branch would be dead code.
  return `${hours} hour${hours === 1 ? "" : "s"}`;
}

interface ActiveLimiter {
  options: RateLimitOptions;
  identity: string;
  key: string;
}

/** The limiters that apply to this request, in mount order, with their bucket keys. */
function activeLimiters(req: Request, limiters: readonly RateLimitOptions[]): ActiveLimiter[] {
  const active: ActiveLimiter[] = [];
  for (const options of limiters) {
    const identity = identityFor(req, options.identify);
    if (identity !== undefined) active.push({ options, identity, key: `${options.name}:${identity}` });
  }
  return active;
}

function setRateLimitHeaders(res: Response, limit: number, count: number, resetSeconds: number) {
  res.setHeader("RateLimit-Limit", String(limit));
  res.setHeader("RateLimit-Remaining", String(Math.max(0, limit - count)));
  res.setHeader("RateLimit-Reset", String(resetSeconds));
}

interface DurableBucket {
  count: number;
  expiresAt: Date;
  windowToken: string;
}

/*
 * EVERY LIMITER ON A ROUTE, COUNTED IN ONE STATEMENT.
 *
 * The billed routes carry four limiters (burst, hourly, daily, shared). As
 * separate middleware that was four sequential round trips to a database that
 * sits an ocean away from the owners, on exactly the requests they wait on.
 *
 * Each limiter is one data-modifying CTE, and each CTE after the first only
 * inserts when the one before it came back within its limit. That keeps the
 * old chain's rule: a request one limiter refuses never counts against the
 * limiters after it — above all, never against a shared daily budget.
 *
 * Mount order is therefore also row-lock order. Keep shared budgets (one row
 * for every owner) LAST, and keep the relative order of any two limiters the
 * same on every route, so two statements never wait on each other's rows.
 */
function durableCountStatement(active: readonly ActiveLimiter[]): Prisma.Sql {
  const ctes = active.map(({ options, key }, index) => {
    const expiresAt = Prisma.sql`CURRENT_TIMESTAMP + (${options.windowMs} * INTERVAL '1 millisecond')`;
    const previous = Prisma.raw(`l${index - 1}`);
    const source = index === 0
      ? Prisma.sql`VALUES (${key}, CURRENT_TIMESTAMP, 1, ${expiresAt})`
      // The WHERE is also what lets Postgres parse ON CONFLICT after a SELECT.
      : Prisma.sql`SELECT ${key}, CURRENT_TIMESTAMP, 1, ${expiresAt}
          FROM ${previous} WHERE ${previous}.count <= ${active[index - 1]!.options.limit}`;
    return Prisma.sql`${Prisma.raw(`l${index}`)} AS (
      INSERT INTO "ApiRateLimit" (
        "ApiRateLimit_Key", "ApiRateLimit_WindowStart", "ApiRateLimit_Count", "ApiRateLimit_ExpiresAt"
      ) ${source}
      ON CONFLICT ("ApiRateLimit_Key") DO UPDATE SET
        "ApiRateLimit_WindowStart" = CASE
          WHEN "ApiRateLimit"."ApiRateLimit_ExpiresAt" <= CURRENT_TIMESTAMP THEN CURRENT_TIMESTAMP
          ELSE "ApiRateLimit"."ApiRateLimit_WindowStart" END,
        "ApiRateLimit_Count" = CASE
          WHEN "ApiRateLimit"."ApiRateLimit_ExpiresAt" <= CURRENT_TIMESTAMP THEN 1
          ELSE "ApiRateLimit"."ApiRateLimit_Count" + 1 END,
        "ApiRateLimit_ExpiresAt" = CASE
          WHEN "ApiRateLimit"."ApiRateLimit_ExpiresAt" <= CURRENT_TIMESTAMP THEN ${expiresAt}
          ELSE "ApiRateLimit"."ApiRateLimit_ExpiresAt" END
      RETURNING
        "ApiRateLimit_Count" AS count,
        "ApiRateLimit_ExpiresAt" AS "expiresAt",
        (EXTRACT(EPOCH FROM "ApiRateLimit_ExpiresAt") * 1000)::bigint::text AS "windowToken"
    )`;
  });
  const results = active.map((_, index) => Prisma.sql`
    SELECT ${Prisma.raw(String(index))} AS ordinal, count, "expiresAt", "windowToken" FROM ${Prisma.raw(`l${index}`)}
  `);
  return Prisma.sql`WITH ${Prisma.join(ctes, ", ")} ${Prisma.join(results, " UNION ALL ")} ORDER BY ordinal`;
}

/**
 * Several limiters as one middleware, checked in the order given; the first to
 * refuse answers 429 and the ones after it are not counted.
 */
export function rateLimits(...limiters: RateLimitOptions[]) {
  if (limiters.length === 0) throw new Error("rateLimits needs at least one limiter");
  if (new Set(limiters.map((limiter) => limiter.name)).size !== limiters.length) {
    throw new Error("rateLimits was given the same limiter twice");
  }

  // Unit tests deliberately exercise the deterministic clock-based backend.
  // Deployed processes use Postgres below, making the same limit survive
  // restarts and apply once across every replica.
  if (process.env.NODE_ENV !== "test") {
    return async function durableRateLimitMiddleware(req: Request, res: Response, next: NextFunction) {
      const active = activeLimiters(req, limiters);
      if (active.length === 0) return next();
      try {
        const rows = await timeSpan("ratelimit", () => prisma.$queryRaw<DurableBucket[]>(durableCountStatement(active)));
        for (const [index, bucket] of rows.entries()) {
          const { options, identity, key } = active[index]!;
          const resetSeconds = Math.max(1, Math.ceil((bucket.expiresAt.getTime() - Date.now()) / 1000));
          setRateLimitHeaders(res, options.limit, bucket.count, resetSeconds);
          reportUsageMilestones(options, identity, bucket.count);
          if (bucket.count > options.limit) {
            res.setHeader("Retry-After", String(resetSeconds));
            securityEvent("ratelimit.exhausted", { ...requestContext(req), limiter: options.name });
            return res.status(429).json(refusalBody(options.refusal, resetSeconds));
          }
          registerRefund(res, options.refundOnErrorCodes, async () => {
            const affected = await prisma.$executeRaw`
              UPDATE "ApiRateLimit"
              SET "ApiRateLimit_Count" = GREATEST("ApiRateLimit_Count" - 1, 0)
              WHERE "ApiRateLimit_Key" = ${key}
                AND (EXTRACT(EPOCH FROM "ApiRateLimit_ExpiresAt") * 1000)::bigint::text = ${bucket.windowToken}
                AND "ApiRateLimit_Count" > 0
            `;
            if (affected !== 1) {
              logger.info(
                { limiter: options.name, affected },
                "rate-limit refund skipped because the original window is no longer active",
              );
            }
          });
        }
        return next();
      } catch (error) {
        return next(error);
      }
    };
  }

  return function rateLimitMiddleware(req: Request, res: Response, next: NextFunction) {
    for (const { options, identity, key } of activeLimiters(req, limiters)) {
      const now = Date.now();
      let bucket = buckets.get(key);
      if (!bucket || bucket.resetAt <= now) {
        bucket = { count: 0, resetAt: now + options.windowMs };
        buckets.set(key, bucket);
      }

      bucket.count++;

      const resetSeconds = Math.ceil((bucket.resetAt - now) / 1000);
      setRateLimitHeaders(res, options.limit, bucket.count, resetSeconds);
      reportUsageMilestones(options, identity, bucket.count);

      if (bucket.count > options.limit) {
        res.setHeader("Retry-After", String(resetSeconds));
        /*
         * Answered here rather than by throwing ApiError, so the response can
         * carry Retry-After — and worded for the owner, not the developer. They
         * did nothing wrong and there is nothing for them to fix; the honest
         * message is "wait a moment and it will work".
         */
        return res.status(429).json(refusalBody(options.refusal, resetSeconds));
      }

      const counted = bucket;
      registerRefund(res, options.refundOnErrorCodes, async () => {
        const current = buckets.get(key);
        if (current === counted && current.count > 0) current.count -= 1;
      });
    }

    return next();
  };
}

export function rateLimit(options: RateLimitOptions) {
  return rateLimits(options);
}

/**
 * The limits themselves, in one place so they can be read together.
 *
 * Each is set from what a person can physically do, not from a cost target:
 *
 *   - SCAN_RECEIPT: every scan needs a photograph, a look at the review screen
 *     and a confirm. Fifteen of those inside one minute is not a person.
 *   - ASK: a question has to be typed and its answer read. Twenty a minute is
 *     not a person either.
 *   - SUGGEST_CATEGORY: the exception, and the reason the limits are not all
 *     the same — this one fires from a 500 ms debounce while an owner types a
 *     description, so it is legitimately the chattiest AI call in the product.
 *     Sized well above what continuous typing produces.
 *
 * Hourly caps sit alongside the per-minute ones on the two costliest routes.
 * A minute window alone would let a loop that is slow enough to stay under it
 * run all day; the hour window bounds that without punishing a genuine burst,
 * because someone entering a month of receipts in one sitting still fits.
 */
const DAY_MS = 24 * 60 * 60_000;

export const LIMITS = {
  // Shared across authenticated writes; allows tour advances and bulk review without an unbounded retry loop.
  AUTHENTICATED_WRITE: { name: "authenticated-write", limit: 120, windowMs: 60_000 },
  PROVIDER_CONSENT_WRITE: { name: "provider-consent-write", limit: 20, windowMs: 60_000 },
  // Suspending or reactivating an account needs a reason typed each time; ten a minute is already a lot.
  ADMIN_WRITE: { name: "admin-write", limit: 10, windowMs: 60_000 },
  SCAN_RECEIPT_BURST: { name: "scan-receipt-burst", limit: 15, windowMs: 60_000 },
  SCAN_RECEIPT_HOURLY: { name: "scan-receipt-hourly", limit: 200, windowMs: 60 * 60_000 },
  RECEIPT_DELETE_WRITE: { name: "receipt-delete-write", limit: 10, windowMs: 60_000 },
  // Confirm takes the profile-wide duplicate write gate and rewrites the
  // candidate set on every call, so a stuck retry loop would hold that gate
  // against the worker. Sized apart from SCAN_RECEIPT_BURST because a batch
  // of receipts is uploaded and then confirmed in the same minute.
  RECEIPT_CONFIRM_WRITE: { name: "receipt-confirm-write", limit: 30, windowMs: 60_000 },
  // Once per Ask FinSight open, and clients cache it; each read runs the expense and recovery analytics.
  ASK_STARTERS_READ: { name: "ai-starters-read", limit: 30, windowMs: 60_000 },
  // Read once per review screen plus a page per 50 candidates; not polled.
  RECEIPT_DUPLICATE_READ: { name: "receipt-duplicate-read", limit: 60, windowMs: 60_000 },
  // Each export reads up to MAX_EXPORT_ROWS in one request; an owner exports a few times, not dozens.
  RECORDS_EXPORT: { name: "records-export", limit: 10, windowMs: 60_000 },
  RECORDS_EXPORT_HOURLY: { name: "records-export-hourly", limit: 60, windowMs: 60 * 60_000 },
  // Generous relative to SCAN_RECEIPT_BURST: this fires once per SHUTTER
  // PRESS during a multi-page capture session (up to MAX_PAGES photos, plus
  // retakes), not once per submitted receipt — a real session can call this
  // several times before a single scan-receipt call ever happens.
  QUALITY_CHECK_BURST: { name: "quality-check-burst", limit: 40, windowMs: 60_000 },
  // Its own bucket rather than sharing QUALITY_CHECK_BURST, even though the
  // two fire on the same shutter press: they are called CONCURRENTLY, so one
  // shared 40/minute limit would be reached in twenty presses instead of
  // forty, and the first thing to break would be the blur warning rather than
  // the edge detection nobody depends on. Same size, same reasoning — one
  // pass over an image already in memory, no OCR, no write.
  EDGE_DETECT_BURST: { name: "edge-detect-burst", limit: 40, windowMs: 60_000 },
  /*
   * Perspective correction. Its own bucket for the reason given just above —
   * it fires in the SAME capture session as edge detection, so sharing that
   * bucket would spend one allowance twice and the first thing to break would
   * be the crop the owner just confirmed. Smaller than either neighbour
   * because it is the only one of the three that resamples every pixel of the
   * image on a worker thread rather than one downscaled pass: a session
   * corrects a page once (plus a retake or two), it does not fire per shutter
   * press.
   */
  TRANSFORM_BURST: { name: "receipt-transform-burst", limit: 20, windowMs: 60_000 },
  /*
   * CSV import. Both endpoints parse an up-to-5MB file in memory, and confirm
   * additionally writes to Storage and can enqueue tens of thousands of rows —
   * the second-most expensive request in the product after a receipt scan, and
   * previously the only expensive one with no limit at all.
   *
   * Preview is the looser of the two because it is genuinely iterative: an
   * owner re-uploads while sorting out which column is which, and that is the
   * flow working as intended. Confirm is the one that writes, and nobody
   * legitimately confirms ten imports a minute.
   */
  CSV_PREVIEW_BURST: { name: "csv-preview-burst", limit: 20, windowMs: 60_000 },
  CSV_STAGE_UPLOAD_BURST: { name: "csv-stage-upload-burst", limit: 6, windowMs: 60_000 },
  CSV_CONFIRM_BURST: { name: "csv-confirm-burst", limit: 10, windowMs: 60_000 },
  CSV_CONFIRM_HOURLY: { name: "csv-confirm-hourly", limit: 60, windowMs: 60 * 60_000 },
  PHOTO_UPLOAD: { name: "photo-upload", limit: 20, windowMs: 60_000 },
  // A manual payment is a few a month at most; this only stops a stuck retry loop.
  PAYMENT_SUBMIT: { name: "payment-submit", limit: 5, windowMs: 60 * 60_000 },
  SUBSCRIPTION_SANDBOX: { name: "subscription-sandbox", limit: 30, windowMs: 60 * 60_000 },
  SUBSCRIPTION_CANCEL: { name: "subscription-cancel", limit: 30, windowMs: 60 * 60_000 },
  SUPPORT_TICKET: { name: "support-ticket", limit: 5, windowMs: 60 * 60_000 },
  SUPPORT_MESSAGE: { name: "support-message", limit: 20, windowMs: 60 * 60_000 },
  ASK_BURST: { name: "ai-ask-burst", limit: 20, windowMs: 60_000 },
  ASK_HOURLY: { name: "ai-ask-hourly", limit: 200, windowMs: 60 * 60_000 },
  SUGGEST_CATEGORY: { name: "ai-suggest-category", limit: 60, windowMs: 60_000 },
  SUGGEST_CATEGORY_HOURLY: { name: "ai-suggest-category-hourly", limit: 1_000, windowMs: 60 * 60_000 },
  /*
   * Daily caps per owner on every billed call. The hourly caps reset 24 times
   * a day, so on their own one account could run 4,800 questions and 4,800
   * scans a day. These sit well above a heavy day of real use (a month of
   * backlog receipts entered in one sitting still fits) and far below that.
   */
  SCAN_RECEIPT_DAILY: { name: "scan-receipt-daily", limit: 500, windowMs: DAY_MS, reportOwnerWhenExhausted: true },
  ASK_DAILY: { name: "ai-ask-daily", limit: 600, windowMs: DAY_MS, reportOwnerWhenExhausted: true },
  SUGGEST_CATEGORY_DAILY: {
    name: "ai-suggest-category-daily",
    limit: 4_000,
    windowMs: DAY_MS,
    reportOwnerWhenExhausted: true,
  },
  PURCHASE_REVIEW_DAILY: {
    name: "ai-purchase-review-daily",
    limit: 400,
    windowMs: DAY_MS,
    reportOwnerWhenExhausted: true,
  },
  /*
   * PURCHASE_REVIEW: Spending Impact's "what is this thing, and what should I
   * be asking about it" call. Pressed deliberately, one item at a time, and
   * read before the next one — so it is nowhere near as chatty as
   * SUGGEST_CATEGORY, which fires from a typing debounce. Sized for someone
   * comparing a handful of options in one sitting, with an hourly cap because
   * it is a billed model call and the button is easy to hold down.
   */
  PURCHASE_REVIEW_BURST: { name: "ai-purchase-review-burst", limit: 12, windowMs: 60_000 },
  PURCHASE_REVIEW_HOURLY: { name: "ai-purchase-review-hourly", limit: 120, windowMs: 60 * 60_000 },
  /*
   * THE AUTH LIMITS COME IN PAIRS, and the pairing is the point.
   *
   * The IP half bounds how much one origin can attempt. The EMAIL half bounds
   * how much one account can be attacked, from anywhere. Neither works alone:
   * IP-only lets a rotating tether spray a single owner's account, and
   * email-only lets one origin walk a list of addresses trying "password123"
   * against each. Both are mounted on the same route; whichever runs out first
   * answers 429.
   *
   * The email buckets are deliberately tighter than the IP ones. Ten failures
   * against ONE address is already unlike a person who has forgotten their
   * password — they try their two or three usual passwords and then use the
   * reset link.
   */
  AUTH_LOGIN: { name: "auth-login", limit: 10, windowMs: 15 * 60_000 },
  AUTH_LOGIN_EMAIL: { name: "auth-login-email", limit: 6, windowMs: 15 * 60_000, identify: byEmail },
  AUTH_REGISTER: { name: "auth-register", limit: 5, windowMs: 60 * 60_000 },
  AUTH_REGISTER_EMAIL: { name: "auth-register-email", limit: 3, windowMs: 60 * 60_000, identify: byEmail },
  /*
   * PASSWORD RECOVERY — and the shape here matters more than the numbers.
   *
   * WHY THE IP HALF IS NOT TIGHT. It was 5 an hour, which reads prudent and is
   * wrong for this market. Carrier-grade NAT puts thousands of mobile
   * subscribers behind one address, and a mall or co-working connection does
   * the same for everyone in the building — so a per-IP recovery budget of 5 is
   * not "five attempts by one person", it is five attempts by an entire
   * carrier's customers, after which the sixth real owner who forgot their
   * password is refused for reasons that have nothing to do with them. The
   * precise control against a single account is the EMAIL half below; this one
   * exists to stop a spray across many addresses, and 20 an hour still does
   * that while leaving a shared address usable.
   *
   * WHY THE EMAIL HALF KEEPS ITS COUNT BUT LOSES ITS WINDOW. Three per HOUR
   * meant one bad run cost the rest of the hour — and the person paying that
   * price is almost never an attacker. It is someone whose first email went to
   * spam or was slow, who pressed "send again" twice, and who is now locked out
   * of account recovery for fifty-five minutes at the exact moment they are
   * already stuck. Three per fifteen minutes is the same burst protection: an
   * attacker still cannot hammer one address, and a mistake costs a quarter of
   * an hour instead of an afternoon. It also puts this in step with
   * AUTH_LOGIN_EMAIL, which was four times more forgiving than recovery —
   * backwards, given recovery is where people arrive when already locked out.
   */
  AUTH_RECOVERY: { name: "auth-recovery", limit: 20, windowMs: 60 * 60_000 },
  AUTH_RECOVERY_EMAIL: { name: "auth-recovery-email", limit: 3, windowMs: 15 * 60_000, identify: byEmail },
  /*
   * Re-authentication: changing a password, deleting an account, and resending
   * a verification email.
   *
   * The first two verify the CURRENT password server-side, which makes each an
   * oracle — a stolen access token could otherwise guess a password at network
   * speed, and the prize for guessing right is deleting the owner's records.
   * Keyed per user, because that is who is being attacked. Five in fifteen
   * minutes is far more than someone changing their own password needs.
   */
  AUTH_REAUTH: {
    name: "auth-reauth",
    limit: 5,
    windowMs: 15 * 60_000,
    refundOnErrorCodes: ["AUTH_PROVIDER_UNAVAILABLE"],
  },
  // Logout intentionally accepts an expired/invalid token so the client can
  // always clear itself. Its IP gate bounds anonymous provider calls without
  // turning a dead session into a reason the owner cannot leave the app.
  AUTH_LOGOUT: { name: "auth-logout", limit: 30, windowMs: 60_000 },
  /*
   * The same reasoning as AUTH_RECOVERY_EMAIL, for the same reason: this is the
   * button someone presses when the confirmation email has not arrived, so the
   * person hitting the limit is by definition someone the system has already
   * failed once. An hour-long penalty for that is the wrong trade.
   */
  AUTH_RESEND_VERIFICATION: { name: "auth-resend-verification", limit: 3, windowMs: 15 * 60_000, identify: byEmail },
  /*
   * The web → mobile session handoff.
   *
   * Issuing is already behind a valid access token, so this bounds a
   * compromised token rather than an anonymous caller; a handful per quarter
   * hour covers "I pressed it, nothing happened, I pressed it again" and
   * nothing beyond that.
   *
   * EXCHANGING IS THE ONE THAT MATTERS. It is unauthenticated by construction —
   * the code IS the credential — so it is the only endpoint in this file where
   * an attacker can pick their own input and try again. The code is 256 bits,
   * which makes guessing hopeless on arithmetic alone; the limit is here so
   * that a bug which ever shortens it does not silently become brute-forceable.
   */
  AUTH_HANDOFF_ISSUE: { name: "auth-handoff-issue", limit: 10, windowMs: 15 * 60_000 },
  AUTH_HANDOFF_EXCHANGE: { name: "auth-handoff-exchange", limit: 10, windowMs: 15 * 60_000 },
} as const;

/** The per-owner daily caps on billed calls — what the sustained-usage sweep watches. */
export const OWNER_DAILY_CAPS: readonly RateLimitOptions[] = Object.values(LIMITS).filter(
  (limiter: RateLimitOptions) => limiter.reportOwnerWhenExhausted === true,
);

/*
 * THE SPEND CEILING: one bucket for all owners together, per kind of billed
 * call. The per-owner caps above bound one account; they do nothing about many
 * accounts, and Google sign-in makes an account out of any verified Gmail. So
 * the provider bill has a hard daily maximum here, set in env.ts, and reaching
 * it is reported to Sentry.
 *
 * Pass these LAST to rateLimits(), after the per-owner limiters. A request one
 * owner's own cap already refused never spends the shared budget, and the one
 * row every owner shares is locked last and for the shortest time.
 */
/** Refund codes errorHandler uses for refusals that carry no code of their own. */
export const REFUND_VALIDATION_FAILED = "VALIDATION_FAILED";
export const REFUND_NOT_FOUND = "NOT_FOUND";

const sharedBudget = (name: string, limit: number, message: (retryAfter: string) => string): RateLimitOptions => ({
  name,
  limit,
  windowMs: DAY_MS,
  identify: () => "all",
  refusal: { code: "DAILY_CAPACITY_REACHED", message },
  alertWhenExhausted: true,
  // Input validation and ownership 404s happen before any provider call, so
  // one owner's bad requests cannot drain everyone's budget. The per-owner
  // limiters above still count them.
  refundOnErrorCodes: [REFUND_VALIDATION_FAILED, REFUND_NOT_FOUND],
});

export const SHARED_BUDGETS = {
  AI_ANSWERS: sharedBudget(
    "shared-ai-answers-daily",
    env.SHARED_DAILY_AI_ANSWERS,
    (wait) => `FinSight AI has reached its limit for today. Your records are safe. Try again in about ${wait}.`,
  ),
  CATEGORY_SUGGESTIONS: sharedBudget(
    "shared-category-suggestions-daily",
    env.SHARED_DAILY_CATEGORY_SUGGESTIONS,
    (wait) => `Category suggestions are paused for today. Choose a category yourself, or try again in about ${wait}.`,
  ),
  RECEIPT_SCANS: sharedBudget(
    "shared-receipt-scans-daily",
    env.SHARED_DAILY_RECEIPT_SCANS,
    (wait) => `Receipt scanning has reached its limit for today. You can still add the expense by hand, or try again in about ${wait}.`,
  ),
};

const authenticatedWriteLimiter = rateLimit(LIMITS.AUTHENTICATED_WRITE);
const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export function limitAuthenticatedWrites(req: Request, res: Response, next: NextFunction) {
  if (!req.user || !WRITE_METHODS.has(req.method)) return next();
  return authenticatedWriteLimiter(req, res, next);
}
