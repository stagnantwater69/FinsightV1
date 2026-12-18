import { createHash, randomUUID } from "node:crypto";
import { PlanCode, Prisma, UsageFeature, UsageReservationStatus } from "@prisma/client";
import { env } from "../config/env";
import { prisma } from "../config/prisma";
import {
  BUSINESS_PROFILE_LIMITS,
  LEGACY_PLUS,
  MONTHLY_LIMITS,
  planCatalogue,
  USAGE_CYCLE_TIMEZONE,
} from "../config/plans";
import { ApiError } from "../lib/apiError";
import { resolveBusinessToday, utcDateKey, utcStartOfMonth } from "../lib/dates";

/*
 * Plan allowances. A metered action takes one unit as a reservation, then the
 * reservation is committed (the owner got the result) or refunded (they got a
 * local fallback, or the action was refused before any work), at most once.
 *
 * Concurrency: reserving is a single conditional UPDATE on the owner's usage
 * row, so concurrent requests serialise on that row and can never take more
 * units than the limit. Lock order everywhere is reservation row, then usage
 * row. The durable ApiRateLimit caps are separate abuse rails and stay.
 */

type Db = Prisma.TransactionClient;

export const PLAN_LIMIT_REACHED = "PLAN_LIMIT_REACHED";
export type LimitedFeature = UsageFeature | "BUSINESS_PROFILES";

/** Midnight on the 1st of this month and of next month, in the cycle timezone. */
export function usageCycle(now: Date = new Date()): { cycleStart: Date; resetsAt: Date } {
  const cycleStart = utcStartOfMonth(resolveBusinessToday(USAGE_CYCLE_TIMEZONE, now));
  const next = new Date(Date.UTC(cycleStart.getUTCFullYear(), cycleStart.getUTCMonth() + 1, 1));
  return { cycleStart, resetsAt: usageCycleDateToInstant(next) };
}

export function usageCycleDateToInstant(date: Date): Date {
  return new Date(date.getTime() - zoneOffsetMs(date));
}

/** How far the cycle timezone's wall clock is ahead of UTC at `at` (Manila: 8 hours). */
function zoneOffsetMs(at: Date): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: USAGE_CYCLE_TIMEZONE,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    }).formatToParts(at).map((part) => [part.type, part.value]),
  );
  const wall = Date.UTC(+parts.year!, +parts.month! - 1, +parts.day!, +parts.hour!, +parts.minute!, +parts.second!);
  return wall - Math.floor(at.getTime() / 1000) * 1000;
}

/** Far above any real month, and still a plain integer for the SQL comparison. */
export const UNLIMITED_ALLOWANCE = 1_000_000;

/** The plan's allowance, or effectively none for a listed test account. */
function allowance(userId: number, planLimit: number): number {
  return env.PLAN_UNLIMITED_USER_IDS.includes(userId) ? UNLIMITED_ALLOWANCE : planLimit;
}

export function eligibleSubscriptions() {
  return env.PLUS_BILLING_MODE === "sandbox" ? {} : { isSimulated: false };
}

type PlanPeriod = { startsAt: Date | null; endsAt: Date | null; isSimulated: boolean };

// Early renewal extends endsAt in place. Only protect the original purchased
// days in the current continuous period. Batch the lookup for admin totals.
export async function activePlanLimits(db: Db, periods: Array<PlanPeriod & { userId: number }>, now: Date) {
  const limits = new Map(periods.map(({ userId }) => [userId, MONTHLY_LIMITS.PLUS]));
  const starts = new Map<number, Date>();
  for (const { userId, startsAt, isSimulated } of periods) {
    if (!isSimulated && startsAt) starts.set(userId, startsAt);
  }
  if (!starts.size) return limits;

  const payments = await db.paymentSubmission.findMany({
    where: {
      userId: { in: [...starts.keys()] },
      status: "APPROVED",
      priceCentavos: LEGACY_PLUS.priceCentavos,
      decidedAt: { lte: now },
    },
    select: { userId: true, decidedAt: true, periodDays: true },
  });
  const days = new Map<number, number>();
  for (const { userId, decidedAt, periodDays } of payments) {
    const start = starts.get(userId);
    if (start && decidedAt && decidedAt >= start) days.set(userId, (days.get(userId) ?? 0) + periodDays);
  }
  for (const [userId, paidDays] of days) {
    const protectedUntil = starts.get(userId)!.getTime() + paidDays * 86_400_000;
    if (now.getTime() < protectedUntil) {
      limits.set(userId, {
        ...MONTHLY_LIMITS.PLUS,
        RECEIPT_SCAN: Math.max(LEGACY_PLUS.RECEIPT_SCAN, MONTHLY_LIMITS.PLUS.RECEIPT_SCAN),
        AI_CREDIT: Math.max(LEGACY_PLUS.AI_CREDIT, MONTHLY_LIMITS.PLUS.AI_CREDIT),
      });
    }
  }
  return limits;
}

export async function monthlyLimitsFor(db: Db, userId: number, period: PlanPeriod, now: Date) {
  if (!period.endsAt || period.endsAt <= now) return MONTHLY_LIMITS.FREE;
  return (await activePlanLimits(db, [{ ...period, userId }], now)).get(userId)!;
}

export async function effectivePlan(db: Db, userId: number, now: Date = new Date()) {
  const subscription = await db.subscription.findUnique({
    where: { userId, ...eligibleSubscriptions() },
    select: { startsAt: true, endsAt: true, isSimulated: true },
  });
  const plan: PlanCode = subscription && subscription.endsAt > now ? PlanCode.PLUS : PlanCode.FREE;
  return {
    plan,
    startsAt: subscription?.startsAt ?? null,
    endsAt: subscription?.endsAt ?? null,
    isSimulated: plan === PlanCode.PLUS && !!subscription?.isSimulated,
  };
}

const FEATURE_WORDS: Record<LimitedFeature, string> = {
  RECEIPT_SCAN: "receipt scans",
  AI_CREDIT: "AI credits",
  CSV_IMPORT: "CSV imports",
  BUSINESS_PROFILES: "business profiles",
};

function resetDay(resetsAt: Date): string {
  return new Intl.DateTimeFormat("en-PH", { timeZone: USAGE_CYCLE_TIMEZONE, month: "long", day: "numeric" }).format(resetsAt);
}

export function planLimitError(input: {
  feature: LimitedFeature;
  plan: PlanCode;
  limit: number;
  used: number;
  resetsAt: Date | null;
}): ApiError {
  const words = FEATURE_WORDS[input.feature];
  const message = input.resetsAt
    ? `You've used all ${input.limit} ${words} for this month. They reset on ${resetDay(input.resetsAt)}.`
    : `Your plan includes ${input.limit} ${words}, and this account already has ${input.used}.`;
  return new ApiError(402, message, {
    code: PLAN_LIMIT_REACHED,
    responseDetails: {
      limit: {
        feature: input.feature,
        plan: input.plan,
        limit: input.limit,
        used: input.used,
        resetsAt: input.resetsAt?.toISOString() ?? null,
      },
    },
  });
}

function sha256(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export interface UsageAction {
  userId: number;
  feature: UsageFeature;
  /** What the owner did, e.g. "chat.append"; part of the key, so one client key cannot cover two actions. */
  action: string;
  /** The caller's idempotency key for this action. Omit for a one-off action that cannot be retried. */
  key?: string;
  /** The validated request payload; a reused key with a different payload is refused. */
  input?: unknown;
}

export function reservationKeyHash(action: Pick<UsageAction, "userId" | "feature" | "action"> & { key: string }) {
  return sha256(["usage-reservation-v1", action.userId, action.feature, action.action, action.key]);
}

async function usageRow(db: Db, userId: number, cycleStart: Date, feature: UsageFeature) {
  const cycleKey = utcDateKey(cycleStart);
  const rows = await db.$queryRaw<{ used: number; reserved: number }[]>`
    SELECT "SubscriptionUsage_Used" AS used, "SubscriptionUsage_Reserved" AS reserved
    FROM "SubscriptionUsage"
    WHERE "User_ID" = ${userId} AND "SubscriptionUsage_CycleStart" = ${cycleKey}::date
      AND "SubscriptionUsage_Feature" = ${feature}::"UsageFeature"`;
  return rows[0] ?? { used: 0, reserved: 0 };
}

/**
 * Takes one unit, or finds the reservation this key already took. Must run in
 * the caller's transaction: a refused reservation throws, rolling back
 * whatever the caller wrote with it.
 */
export async function reserveUsage(tx: Db, action: UsageAction, now: Date = new Date()): Promise<{ id: number; reused: boolean }> {
  const keyHash = reservationKeyHash({ ...action, key: action.key ?? `once:${randomUUID()}` });
  const inputHash = sha256(["usage-input-v1", action.input ?? null]);
  const { cycleStart, resetsAt } = usageCycle(now);
  // Dates go to SQL as YYYY-MM-DD, so the session timezone cannot shift the cycle.
  const cycleKey = utcDateKey(cycleStart);

  const inserted = await tx.$queryRaw<{ id: number }[]>`
    INSERT INTO "UsageReservation" (
      "UsageReservation_KeyHash", "UsageReservation_InputHash", "User_ID",
      "UsageReservation_Feature", "UsageReservation_CycleStart"
    ) VALUES (${keyHash}, ${inputHash}, ${action.userId}, ${action.feature}::"UsageFeature", ${cycleKey}::date)
    ON CONFLICT ("UsageReservation_KeyHash") DO NOTHING
    RETURNING "UsageReservation_ID" AS id`;
  if (inserted.length === 0) {
    const existing = await tx.usageReservation.findUniqueOrThrow({ where: { keyHash }, select: { id: true, inputHash: true } });
    if (existing.inputHash !== inputHash) {
      throw new ApiError(409, "This request key was already used for a different request. Start again.", {
        code: "USAGE_KEY_CONFLICT",
      });
    }
    return { id: existing.id, reused: true };
  }

  const period = await effectivePlan(tx, action.userId, now);
  const { plan } = period;
  const limits = await monthlyLimitsFor(tx, action.userId, period, now);
  const limit = allowance(action.userId, limits[action.feature]);
  await tx.$executeRaw`
    INSERT INTO "SubscriptionUsage" ("User_ID", "SubscriptionUsage_CycleStart", "SubscriptionUsage_Feature", "SubscriptionUsage_UpdatedAt")
    VALUES (${action.userId}, ${cycleKey}::date, ${action.feature}::"UsageFeature", now())
    ON CONFLICT ("User_ID", "SubscriptionUsage_CycleStart", "SubscriptionUsage_Feature") DO NOTHING`;
  const taken = await tx.$executeRaw`
    UPDATE "SubscriptionUsage"
    SET "SubscriptionUsage_Reserved" = "SubscriptionUsage_Reserved" + 1, "SubscriptionUsage_UpdatedAt" = now()
    WHERE "User_ID" = ${action.userId} AND "SubscriptionUsage_CycleStart" = ${cycleKey}::date
      AND "SubscriptionUsage_Feature" = ${action.feature}::"UsageFeature"
      AND "SubscriptionUsage_Used" + "SubscriptionUsage_Reserved" + 1 <= ${limit}`;
  if (taken !== 1) {
    const row = await usageRow(tx, action.userId, cycleStart, action.feature);
    throw planLimitError({ feature: action.feature, plan, limit, used: row.used + row.reserved, resetsAt });
  }
  return { id: inserted[0]!.id, reused: false };
}

export type UsageOutcome = "commit" | "refund";

/**
 * Moves a RESERVED unit to used (commit) or back (refund). A reservation that
 * is already settled is left alone, so settling twice is harmless.
 * Returns whether this call settled it.
 */
export async function settleUsage(tx: Db, reservationId: number, outcome: UsageOutcome, reason: string): Promise<boolean> {
  const status = outcome === "commit" ? UsageReservationStatus.COMMITTED : UsageReservationStatus.REFUNDED;
  // One statement: the reservation's own cycle row moves with it, whatever month it is now.
  const settled = await tx.$executeRaw`
    WITH settled AS (
      UPDATE "UsageReservation"
      SET "UsageReservation_Status" = ${status}::"UsageReservationStatus",
          "UsageReservation_SettleReason" = ${reason.slice(0, 40)},
          "UsageReservation_SettledAt" = now()
      WHERE "UsageReservation_ID" = ${reservationId}
        AND "UsageReservation_Status" = 'RESERVED'::"UsageReservationStatus"
      RETURNING "User_ID", "UsageReservation_Feature", "UsageReservation_CycleStart"
    )
    UPDATE "SubscriptionUsage" u
    SET "SubscriptionUsage_Reserved" = u."SubscriptionUsage_Reserved" - 1,
        "SubscriptionUsage_Used" = u."SubscriptionUsage_Used" + ${outcome === "commit" ? 1 : 0},
        "SubscriptionUsage_UpdatedAt" = now()
    FROM settled s
    WHERE u."User_ID" = s."User_ID" AND u."SubscriptionUsage_CycleStart" = s."UsageReservation_CycleStart"
      AND u."SubscriptionUsage_Feature" = s."UsageReservation_Feature"`;
  if (settled !== 1) return false;
  return true;
}

/** Settles the reservation a keyed action took, if it took one. */
export async function settleUsageByKey(
  tx: Db,
  action: Pick<UsageAction, "userId" | "feature" | "action"> & { key: string },
  outcome: UsageOutcome,
  reason: string,
): Promise<boolean> {
  const reservation = await tx.usageReservation.findUnique({ where: { keyHash: reservationKeyHash(action) }, select: { id: true } });
  return reservation ? settleUsage(tx, reservation.id, outcome, reason) : false;
}

/** Reserve and commit at once, for an action whose result is written in this same transaction. */
export async function consumeUsage(tx: Db, action: UsageAction, now: Date = new Date()): Promise<void> {
  const reservation = await reserveUsage(tx, action, now);
  if (!reservation.reused) await settleUsage(tx, reservation.id, "commit", "consumed");
}

/** A request-scoped action: reserve in its own transaction, so the unit is held while the work runs. */
export function reserveUsageNow(action: UsageAction) {
  return prisma.$transaction((tx) => reserveUsage(tx, action));
}

export function settleUsageNow(reservationId: number, outcome: UsageOutcome, reason: string) {
  return prisma.$transaction((tx) => settleUsage(tx, reservationId, outcome, reason));
}

/**
 * A read-only early refusal, so an owner at the limit is told before their
 * photos are uploaded. Not a guarantee: reserveUsage decides.
 */
export async function assertUsageAvailable(userId: number, feature: UsageFeature, now: Date = new Date()): Promise<void> {
  const { cycleStart, resetsAt } = usageCycle(now);
  const period = await effectivePlan(prisma, userId, now);
  const { plan } = period;
  const limits = await monthlyLimitsFor(prisma, userId, period, now);
  const limit = allowance(userId, limits[feature]);
  const row = await usageRow(prisma, userId, cycleStart, feature);
  if (row.used + row.reserved >= limit) {
    throw planLimitError({ feature, plan, limit, used: row.used + row.reserved, resetsAt });
  }
}

/**
 * Refuses a new (or restored) business profile beyond the plan's total.
 * Locks the owner's row first, so two creations cannot both see room.
 * Archived profiles count; existing profiles stay usable whatever the count.
 */
export async function assertBusinessProfileCapacity(tx: Db, userId: number, mode: "create" | "restore"): Promise<void> {
  await tx.$queryRaw`SELECT 1 FROM "User" WHERE "User_ID" = ${userId} FOR UPDATE`;
  const { plan } = await effectivePlan(tx, userId);
  const limit = allowance(userId, BUSINESS_PROFILE_LIMITS[plan]);
  const count = await tx.businessProfile.count({ where: { userId } });
  const allowed = mode === "create" ? count + 1 <= limit : count <= limit;
  if (!allowed) throw planLimitError({ feature: "BUSINESS_PROFILES", plan, limit, used: count, resetsAt: null });
}

/** The owner's plan and this cycle's counters, for GET /subscription. */
export async function ownerUsageSummary(userId: number, now: Date = new Date()) {
  const { cycleStart, resetsAt } = usageCycle(now);
  const [{ plan, startsAt, endsAt, isSimulated }, rows, profileCount] = await Promise.all([
    effectivePlan(prisma, userId, now),
    prisma.subscriptionUsage.findMany({
      where: { userId, cycleStart },
      select: { feature: true, used: true, reserved: true },
    }),
    prisma.businessProfile.count({ where: { userId } }),
  ]);
  const limits = await monthlyLimitsFor(prisma, userId, { startsAt, endsAt, isSimulated }, now);
  const byFeature = new Map(rows.map((row) => [row.feature, row]));
  const features = Object.values(UsageFeature).map((feature) => {
    const row = byFeature.get(feature);
    return { feature, used: (row?.used ?? 0) + (row?.reserved ?? 0), limit: allowance(userId, limits[feature]) };
  });
  return {
    plan,
    isSimulated,
    unlimited: env.PLAN_UNLIMITED_USER_IDS.includes(userId),
    startsAt: plan === PlanCode.PLUS ? startsAt?.toISOString() ?? null : null,
    // Shown only while it matters: a lapsed end date is history, not a plan.
    endsAt: plan === PlanCode.PLUS ? endsAt!.toISOString() : null,
    lapsedAt: plan === PlanCode.FREE && endsAt ? endsAt.toISOString() : null,
    cycle: { start: cycleStart.toISOString().slice(0, 10), resetsAt: resetsAt.toISOString() },
    features,
    businessProfiles: { used: profileCount, limit: allowance(userId, BUSINESS_PROFILE_LIMITS[plan]) },
    catalogue: planCatalogue(),
  };
}
