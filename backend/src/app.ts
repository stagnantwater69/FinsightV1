import "./lib/zodErrors";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import pinoHttp from "pino-http";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { env } from "./config/env";
import { createCorsOptions } from "./config/cors";
import { prisma } from "./config/prisma";
import { logger } from "./config/logger";
import { authRouter } from "./routes/auth.routes";
import { businessProfileRouter } from "./routes/businessProfile.routes";
import { aiRouter } from "./routes/ai.routes";
import { expenseCategoryRouter } from "./routes/expenseCategory.routes";
import { expenseRecordRouter } from "./routes/expenseRecord.routes";
import { salesRecordRouter } from "./routes/salesRecord.routes";
import { recordsRouter } from "./routes/records.routes";
import { receiptRouter } from "./routes/receipt.routes";
import { receiptCaptureBatchRouter } from "./routes/receiptCaptureBatch.routes";
import { csvImportRouter } from "./routes/csvImport.routes";
import { dashboardRouter } from "./routes/dashboard.routes";
import { notificationRouter } from "./routes/notification.routes";
import { insightsRouter } from "./routes/insights.routes";
import { errorHandler, notFoundHandler } from "./middleware/error.middleware";
import { requestTiming } from "./lib/requestTiming";
import { readinessDetail } from "./services/systemStatus.service";
import { adminRouter } from "./routes/admin.routes";
import { subscriptionRouter } from "./routes/subscription.routes";
import { supportRouter } from "./routes/support.routes";
import { activityRouter } from "./routes/activity.routes";

export const app = express();

/*
 * WHO THE CLIENT IS, as far as every IP-keyed rate limit is concerned.
 *
 * A hop count, never `true`. With `true`, Express believes the LEFT-most
 * `X-Forwarded-For` entry — a header the client writes — so anyone could mint a
 * fresh rate-limit bucket per request. With a count, Express takes the n-th
 * address from the right: the one our own nginx appended, which the client
 * cannot reach past.
 *
 * With this left at 0 behind a proxy, `req.ip` is nginx's container address for
 * every request on earth, the auth limiters collapse to a single global bucket,
 * and the product's real login limit becomes ten attempts per fifteen minutes
 * for all users combined. env.ts refuses to start a production process that has
 * not chosen a value, because both mistakes are silent.
 */
app.set("trust proxy", env.TRUST_PROXY_HOPS);

app.disable("x-powered-by");
app.use(helmet({ crossOriginResourcePolicy: { policy: "cross-origin" } }));
app.use(
  pinoHttp({
    logger,
    genReqId(req, res) {
      const supplied = req.headers["x-request-id"];
      const id = typeof supplied === "string" && /^[a-zA-Z0-9._:-]{1,100}$/.test(supplied) ? supplied : randomUUID();
      res.setHeader("x-request-id", id);
      return id;
    },
    customLogLevel(_req, res, error) {
      if (error || res.statusCode >= 500) return "error";
      if (res.statusCode >= 400) return "warn";
      return "info";
    },
  }),
);
app.use(cors(createCorsOptions(env.CORS_ORIGIN, env.NODE_ENV)));
app.use(express.json());
// After the body parser: its stream callbacks run outside the request's async
// context, so spans recorded under it would be dropped.
app.use(requestTiming);

app.get("/api/v1/health/live", (_req, res) => {
  res.status(200).json({ status: "ok", uptimeSeconds: Math.floor(process.uptime()) });
});

/**
 * Whether this caller may see the operational counters, not just the verdict.
 *
 * Outside production, always — a probe you must authenticate to read is a probe
 * nobody looks at while developing. In production, only with the configured
 * token, and an unset token means never: a variable someone forgot to set has
 * to fail closed.
 */
function maySeeHealthDetail(req: express.Request): boolean {
  if (env.NODE_ENV !== "production") return true;
  const supplied = req.headers["x-health-token"];
  if (!env.HEALTH_DETAIL_TOKEN || typeof supplied !== "string") return false;
  // Compared as fixed-length digests in constant time, so response timing
  // says nothing about how much of a guess was right.
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(supplied), digest(env.HEALTH_DETAIL_TOKEN));
}

/*
 * The bare verdict, shared for a moment. This route is public and needs no
 * token, so without this every request to it — a monitor, a load balancer, or
 * anyone looping on it — is a database round trip. Within the window, callers
 * share one check (and one in flight), so the database sees at most one probe
 * every READY_VERDICT_TTL_MS however hard the route is hit. A failure is shared
 * the same way, which keeps a struggling database from being probed harder.
 */
const READY_VERDICT_TTL_MS = 2_000;
let readyVerdict: { checkedAt: number; ready: Promise<boolean> } | undefined;

export function resetReadyVerdictCache(): void {
  readyVerdict = undefined;
}

function databaseReady(): Promise<boolean> {
  const now = Date.now();
  if (readyVerdict && now - readyVerdict.checkedAt < READY_VERDICT_TTL_MS) return readyVerdict.ready;
  const ready = prisma.$queryRaw`SELECT 1`.then(
    () => true,
    (error: unknown) => {
      logger.error({ err: error }, "readiness check failed");
      return false;
    },
  );
  readyVerdict = { checkedAt: now, ready };
  return ready;
}

app.get(["/api/v1/health", "/api/v1/health/ready"], async (req, res) => {
  // The counters below are about twenty queries and only feed the detail.
  // A caller who may not see it (every unauthenticated production probe)
  // gets the verdict alone, from the shared check above.
  if (!maySeeHealthDetail(req)) {
    if (await databaseReady()) {
      res.status(200).json({ status: "ready", database: "ok" });
    } else {
      res.status(503).json({ status: "not-ready", database: "unavailable" });
    }
    return;
  }
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.status(200).json({ status: "ready", database: "ok", ...(await readinessDetail()) });
  } catch (error) {
    logger.error({ err: error }, "readiness check failed");
    res.status(503).json({ status: "not-ready", database: "unavailable" });
  }
});

app.use("/api/v1/auth", authRouter);
app.use("/api/v1/business-profiles", businessProfileRouter);
app.use("/api/v1/ai", aiRouter);
app.use("/api/v1/records/categories", expenseCategoryRouter);
app.use("/api/v1/records/expenses", expenseRecordRouter);
app.use("/api/v1/records/sales", salesRecordRouter);
app.use("/api/v1/records/receipts", receiptRouter);
app.use("/api/v1/records/receipt-batches", receiptCaptureBatchRouter);
app.use("/api/v1/records/csv-imports", csvImportRouter);
app.use("/api/v1/records", recordsRouter);
app.use("/api/v1/dashboard", dashboardRouter);
app.use("/api/v1/notifications", notificationRouter);
app.use("/api/v1/insights", insightsRouter);
app.use("/api/v1/admin", adminRouter);
app.use("/api/v1/subscription", subscriptionRouter);
app.use("/api/v1/support", supportRouter);
app.use("/api/v1/activity-history", activityRouter);

app.use(notFoundHandler);
app.use(errorHandler);
