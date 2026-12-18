import { PaymentChannel, PaymentStatus, PlanCode, Prisma, UsageFeature } from "@prisma/client";
import { env } from "../config/env";
import { prisma } from "../config/prisma";
import { logger } from "../config/logger";
import {
  MONTHLY_LIMITS,
  PAYMENT_PROOF_RETENTION_DAYS,
  PLUS_PERIOD_DAYS,
  PLUS_PRICE_CENTAVOS,
  USAGE_CYCLE_TIMEZONE,
  ESTIMATED_COST_CENTAVOS,
} from "../config/plans";
import { ApiError } from "../lib/apiError";
import { writeAudit } from "./admin.service";
import { deletePaymentProof, signedPaymentProofUrl, uploadPaymentProof } from "./storage.service";
import { activePlanLimits, effectivePlan, eligibleSubscriptions, ownerUsageSummary, usageCycle } from "./usage.service";

const DAY_MS = 86_400_000;
export const PAYMENT_PAGE_SIZE = 25;
/** Pro may be set at most this far ahead by an adjustment. */
const MAX_ADJUST_AHEAD_MS = 2 * 366 * DAY_MS;

/** Uppercase with spaces and dashes removed: "0123 456-789" and "0123456789" are one reference. */
export function normalizeReference(reference: string): string {
  return reference.trim().toUpperCase().replace(/[\s-]+/g, "");
}

/** The type the bytes really are, whatever the upload claimed. */
export function sniffProofImage(buffer: Buffer): "image/jpeg" | "image/png" | "image/webp" | null {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "image/jpeg";
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return "image/png";
  }
  if (buffer.length >= 12 && buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP") {
    return "image/webp";
  }
  return null;
}

/** Today's date in Manila as YYYY-MM-DD. */
function manilaToday(now: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: USAGE_CYCLE_TIMEZONE }).format(now);
}

/** Locks the owner's row: payment submission, approval and plan adjustment for one owner run one at a time. */
async function lockOwner(tx: Prisma.TransactionClient, userId: number): Promise<string> {
  const rows = await tx.$queryRaw<{ status: string }[]>`
    SELECT "User_Status"::text AS status FROM "User" WHERE "User_ID" = ${userId} FOR UPDATE`;
  if (rows.length === 0) throw new ApiError(404, "No account with that id.");
  return rows[0]!.status;
}

function isUniqueViolation(error: unknown) {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

function referenceUsed() {
  return new ApiError(409, "This reference number has already been sent. Check it against your receipt.", {
    code: "PAYMENT_REFERENCE_USED",
  });
}

export async function setSandboxSubscription(userId: number, enabled: boolean) {
  if (env.PLUS_BILLING_MODE !== "sandbox") {
    throw new ApiError(403, "Subscription Sandbox mode is disabled.");
  }
  await prisma.$transaction(async (tx) => {
    if ((await lockOwner(tx, userId)) !== "ACTIVE") throw new ApiError(403, "This account can't change its plan.");
    if (!enabled) {
      await tx.subscription.deleteMany({ where: { userId, isSimulated: true } });
      return;
    }
    const startsAt = new Date();
    const current = await tx.subscription.findUnique({ where: { userId }, select: { endsAt: true } });
    if (current && current.endsAt > startsAt) return;

    const period = { plan: PlanCode.PLUS, startsAt, endsAt: new Date(startsAt.getTime() + PLUS_PERIOD_DAYS * DAY_MS), isSimulated: true };
    await tx.subscription.upsert({ where: { userId }, create: { userId, ...period }, update: period });
  });
}

export async function cancelOwnSubscription(input: { userId: number; endsAt: Date; isSimulated: boolean; requestId?: string }) {
  await prisma.$transaction(async (tx) => {
    if ((await lockOwner(tx, input.userId)) !== "ACTIVE") throw new ApiError(403, "This account can't change its plan.");
    const current = await tx.subscription.findUnique({
      where: { userId: input.userId, ...eligibleSubscriptions() },
      select: { startsAt: true, endsAt: true, isSimulated: true },
    });
    const now = new Date();
    if (!current || current.endsAt <= now) return;
    if (current.endsAt.getTime() !== input.endsAt.getTime() || current.isSimulated !== input.isSimulated) {
      throw new ApiError(409, "Your Pro period changed. Reload the page to review it before cancelling.");
    }
    if (current.isSimulated) {
      await tx.subscription.delete({ where: { userId: input.userId } });
      return;
    }
    if (current.startsAt >= now) throw new ApiError(409, "Your Pro period has just started. Try again in a moment.");

    await tx.subscription.update({ where: { userId: input.userId }, data: { endsAt: now } });
    await writeAudit(tx, {
      actorId: input.userId,
      action: "subscription.cancelled",
      targetType: "user",
      targetId: String(input.userId),
      reason: "Owner cancelled Pro",
      requestId: input.requestId,
      before: { plusEndsAt: current.endsAt.toISOString() },
      after: { plusEndsAt: now.toISOString() },
    });
  });
}

/* ------------------------------------------------------------------ owner */

/** What an owner sees of their own payments. No reviewer, no proof key. */
const OWNER_PAYMENT_SELECT = {
  id: true,
  channel: true,
  reference: true,
  amountCentavos: true,
  paidOn: true,
  status: true,
  rejectReason: true,
  createdAt: true,
  decidedAt: true,
} satisfies Prisma.PaymentSubmissionSelect;

type OwnerPaymentRow = Prisma.PaymentSubmissionGetPayload<{ select: typeof OWNER_PAYMENT_SELECT }>;

function toOwnerPayment(row: OwnerPaymentRow) {
  return { ...row, paidOn: row.paidOn.toISOString().slice(0, 10) };
}

export async function listOwnPayments(userId: number) {
  const rows = await prisma.paymentSubmission.findMany({
    where: { userId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 10,
    select: OWNER_PAYMENT_SELECT,
  });
  return rows.map(toOwnerPayment);
}

export interface PaymentInput {
  channel: PaymentChannel;
  reference: string;
  amountCentavos: number;
  /** YYYY-MM-DD, Manila. */
  paidOn: string;
  proof: { buffer: Buffer; mimetype: string };
}

export async function submitPayment(userId: number, input: PaymentInput, now: Date = new Date()) {
  const reference = input.reference.trim();
  const referenceNormalized = normalizeReference(reference);
  if (!/^[A-Z0-9]{6,30}$/.test(referenceNormalized)) {
    throw new ApiError(400, "Enter the reference number from your transfer receipt: 6 to 30 letters and digits.");
  }
  const parsedPaidOn = new Date(`${input.paidOn}T00:00:00Z`);
  if (Number.isNaN(parsedPaidOn.getTime()) || parsedPaidOn.toISOString().slice(0, 10) !== input.paidOn) {
    throw new ApiError(400, "Enter the date you paid.");
  }
  const today = manilaToday(now);
  const earliest = manilaToday(new Date(now.getTime() - 366 * DAY_MS));
  if (input.paidOn > today) throw new ApiError(400, "The payment date can't be in the future.");
  if (input.paidOn < earliest) throw new ApiError(400, "That payment date is more than a year ago.");
  const mime = sniffProofImage(input.proof.buffer);
  if (!mime) throw new ApiError(400, "The proof must be a JPEG, PNG or WebP image.");

  // Refused before the upload so a doomed submission stores nothing.
  const [pending, taken] = await Promise.all([
    prisma.paymentSubmission.count({ where: { userId, status: PaymentStatus.PENDING } }),
    prisma.paymentSubmission.count({
      where: { channel: input.channel, referenceNormalized, status: { in: [PaymentStatus.PENDING, PaymentStatus.APPROVED] } },
    }),
  ]);
  if (pending > 0) throw alreadyPending();
  if (taken > 0) throw referenceUsed();

  const proofKey = await uploadPaymentProof(userId, input.proof.buffer, mime);
  try {
    const created = await prisma.$transaction(async (tx) => {
      // An account being deleted may already have had its files cleared; a proof stored now would outlive it.
      if ((await lockOwner(tx, userId)) !== "ACTIVE") throw new ApiError(403, "This account can't send payments.");
      // Checked again under the lock: two submissions at once must not both be pending.
      if ((await tx.paymentSubmission.count({ where: { userId, status: PaymentStatus.PENDING } })) > 0) throw alreadyPending();
      return tx.paymentSubmission.create({
        data: {
          userId,
          plan: PlanCode.PLUS,
          priceCentavos: PLUS_PRICE_CENTAVOS,
          periodDays: PLUS_PERIOD_DAYS,
          amountCentavos: input.amountCentavos,
          channel: input.channel,
          reference,
          referenceNormalized,
          paidOn: parsedPaidOn,
          proofKey,
          proofMime: mime,
        },
        select: OWNER_PAYMENT_SELECT,
      });
    });
    return toOwnerPayment(created);
  } catch (error) {
    await deletePaymentProof(proofKey).catch((cleanupError: unknown) =>
      logger.error({ err: cleanupError }, "Could not remove the proof of a refused payment submission"),
    );
    if (isUniqueViolation(error)) throw referenceUsed();
    throw error;
  }
}

function alreadyPending() {
  return new ApiError(409, "You already have a payment waiting for review. We'll check it before you send another.", {
    code: "PAYMENT_ALREADY_PENDING",
  });
}

/* ------------------------------------------------------------------ admin */

/*
 * THE PRIVACY BOUNDARY, continued. Payment amounts and the plan price are the
 * only money values an administrator sees (tests/contract/adminResponses.test.ts).
 */
const ADMIN_PAYMENT_SELECT = {
  id: true,
  userId: true,
  channel: true,
  reference: true,
  amountCentavos: true,
  priceCentavos: true,
  periodDays: true,
  paidOn: true,
  status: true,
  rejectReason: true,
  reviewerId: true,
  createdAt: true,
  decidedAt: true,
  proofKey: true,
  proofPurgedAt: true,
  user: { select: { id: true, firstName: true, lastName: true, email: true } },
} satisfies Prisma.PaymentSubmissionSelect;

type AdminPaymentRow = Prisma.PaymentSubmissionGetPayload<{ select: typeof ADMIN_PAYMENT_SELECT }>;

function toAdminPayment({ proofKey, ...row }: AdminPaymentRow) {
  return { ...row, paidOn: row.paidOn.toISOString().slice(0, 10), hasProof: proofKey !== null };
}

export async function listPayments(query: { status: PaymentStatus; cursor?: number }) {
  // The queue is first come, first served; decided payments read newest first.
  const oldestFirst = query.status === PaymentStatus.PENDING;
  const rows = await prisma.paymentSubmission.findMany({
    where: {
      status: query.status,
      ...(query.cursor ? { id: oldestFirst ? { gt: query.cursor } : { lt: query.cursor } } : {}),
    },
    orderBy: { id: oldestFirst ? "asc" : "desc" },
    take: PAYMENT_PAGE_SIZE + 1,
    select: ADMIN_PAYMENT_SELECT,
  });
  const page = rows.slice(0, PAYMENT_PAGE_SIZE);
  return { payments: page.map(toAdminPayment), nextCursor: rows.length > PAYMENT_PAGE_SIZE ? page.at(-1)!.id : null };
}

const AUDIT_SELECT = {
  id: true,
  actorId: true,
  action: true,
  targetType: true,
  targetId: true,
  reason: true,
  requestId: true,
  before: true,
  after: true,
  createdAt: true,
} satisfies Prisma.AdminAuditLogSelect;

export async function getPayment(id: number) {
  const row = await prisma.paymentSubmission.findUnique({ where: { id }, select: ADMIN_PAYMENT_SELECT });
  if (!row) throw new ApiError(404, "No payment with that id.");
  const [plan, history, reviewer] = await Promise.all([
    effectivePlan(prisma, row.userId),
    prisma.adminAuditLog.findMany({
      where: { targetType: "payment", targetId: String(id) },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 50,
      select: AUDIT_SELECT,
    }),
    row.reviewerId === null
      ? null
      : prisma.user.findUnique({ where: { id: row.reviewerId }, select: { id: true, firstName: true, lastName: true, email: true } }),
  ]);
  return {
    ...toAdminPayment(row),
    reviewer,
    ownerPlan: { plan: plan.plan, endsAt: plan.endsAt?.toISOString() ?? null },
    history,
  };
}

/** A 5-minute link to the proof. Every view is written to the audit log first. */
export async function paymentProofUrl(input: { actorId: number; paymentId: number; requestId?: string }) {
  const row = await prisma.paymentSubmission.findUnique({ where: { id: input.paymentId }, select: { proofKey: true, userId: true } });
  if (!row) throw new ApiError(404, "No payment with that id.");
  if (!row.proofKey) throw new ApiError(410, "This proof was removed under the retention rule.", { code: "PROOF_PURGED" });
  await prisma.$transaction((tx) =>
    writeAudit(tx, {
      actorId: input.actorId,
      action: "payment.proof_viewed",
      targetType: "payment",
      targetId: String(input.paymentId),
      reason: "Viewed the payment proof",
      requestId: input.requestId,
    }),
  );
  const url = await signedPaymentProofUrl(row.proofKey);
  if (!url) throw new ApiError(503, "The proof image couldn't be opened right now. Try again in a moment.");
  return { url };
}

export interface ApprovalChecks {
  reference: boolean;
  amount: boolean;
  recipient: boolean;
  date: boolean;
}

/**
 * Pro runs `periodDays` from the later of now and the current end, so paying
 * early never loses days. Under the owner lock, and only if still PENDING: a
 * second approval of the same payment changes nothing and is refused.
 */
export async function approvePayment(input: { actorId: number; paymentId: number; checks: ApprovalChecks; requestId?: string }) {
  if (!Object.values(input.checks).every(Boolean)) {
    throw new ApiError(400, "Tick each check against the proof before approving.");
  }
  const found = await prisma.paymentSubmission.findUnique({ where: { id: input.paymentId }, select: { userId: true } });
  if (!found) throw new ApiError(404, "No payment with that id.");
  await prisma.$transaction(async (tx) => {
    await lockOwner(tx, found.userId);
    const now = new Date();
    const payment = await tx.paymentSubmission.findUniqueOrThrow({
      where: { id: input.paymentId },
      select: { periodDays: true, channel: true, reference: true, amountCentavos: true },
    });
    const decided = await tx.paymentSubmission.updateMany({
      where: { id: input.paymentId, status: PaymentStatus.PENDING },
      data: { status: PaymentStatus.APPROVED, reviewerId: input.actorId, decidedAt: now },
    });
    if (decided.count === 0) throw alreadyDecided();
    const current = await tx.subscription.findUnique({ where: { userId: found.userId }, select: { endsAt: true, isSimulated: true } });
    const active = current !== null && !current.isSimulated && current.endsAt > now;
    const endsAt = new Date((active ? current.endsAt : now).getTime() + payment.periodDays * DAY_MS);
    await tx.subscription.upsert({
      where: { userId: found.userId },
      create: { userId: found.userId, plan: PlanCode.PLUS, startsAt: now, endsAt },
      update: { plan: PlanCode.PLUS, isSimulated: false, endsAt, ...(active ? {} : { startsAt: now }) },
    });
    await writeAudit(tx, {
      actorId: input.actorId,
      action: "payment.approved",
      targetType: "payment",
      targetId: String(input.paymentId),
      reason: `Approved ${payment.channel} ${payment.reference}`,
      requestId: input.requestId,
      before: { status: PaymentStatus.PENDING, plusEndsAt: current?.endsAt.toISOString() ?? null },
      after: {
        status: PaymentStatus.APPROVED,
        plusEndsAt: endsAt.toISOString(),
        userId: found.userId,
        amountCentavos: payment.amountCentavos,
        checks: { ...input.checks },
      },
    });
  });
  return getPayment(input.paymentId);
}

function alreadyDecided() {
  return new ApiError(409, "Another administrator has already decided this payment.", { code: "PAYMENT_ALREADY_DECIDED" });
}

export async function rejectPayment(input: { actorId: number; paymentId: number; reason: string; requestId?: string }) {
  await prisma.$transaction(async (tx) => {
    const decided = await tx.paymentSubmission.updateMany({
      where: { id: input.paymentId, status: PaymentStatus.PENDING },
      data: { status: PaymentStatus.REJECTED, reviewerId: input.actorId, decidedAt: new Date(), rejectReason: input.reason },
    });
    if (decided.count === 0) {
      const exists = await tx.paymentSubmission.count({ where: { id: input.paymentId } });
      throw exists ? alreadyDecided() : new ApiError(404, "No payment with that id.");
    }
    await writeAudit(tx, {
      actorId: input.actorId,
      action: "payment.rejected",
      targetType: "payment",
      targetId: String(input.paymentId),
      reason: input.reason,
      requestId: input.requestId,
      before: { status: PaymentStatus.PENDING },
      after: { status: PaymentStatus.REJECTED },
    });
  });
  return getPayment(input.paymentId);
}

/** Moves the end of an owner's Pro period. Ending it now is an end date of now. */
export async function adjustSubscription(input: { actorId: number; userId: number; endsAt: Date; reason: string; requestId?: string }) {
  const now = new Date();
  if (input.endsAt.getTime() > now.getTime() + MAX_ADJUST_AHEAD_MS) {
    throw new ApiError(400, "Pro can be set at most two years ahead.");
  }
  await prisma.$transaction(async (tx) => {
    await lockOwner(tx, input.userId);
    const current = await tx.subscription.findUnique({
      where: { userId: input.userId, ...eligibleSubscriptions() },
      select: { startsAt: true, endsAt: true, isSimulated: true },
    });
    const active = current !== null && current.endsAt > now;
    if (!active && input.endsAt <= now) throw new ApiError(409, "This account has no Pro period to end.");
    // A lapsed or missing period restarts today; an active one keeps its start.
    const startsAt = active ? current.startsAt : now;
    if (input.endsAt <= startsAt) {
      throw new ApiError(400, "The end date must be after this Pro period started.");
    }
    await tx.subscription.upsert({
      where: { userId: input.userId },
      create: { userId: input.userId, plan: PlanCode.PLUS, startsAt, endsAt: input.endsAt },
      update: { plan: PlanCode.PLUS, startsAt, endsAt: input.endsAt, isSimulated: active && current.isSimulated },
    });
    await writeAudit(tx, {
      actorId: input.actorId,
      action: "subscription.adjusted",
      targetType: "user",
      targetId: String(input.userId),
      reason: input.reason,
      requestId: input.requestId,
      before: { plusEndsAt: current?.endsAt.toISOString() ?? null },
      after: { plusEndsAt: input.endsAt.toISOString() },
    });
  });
  return adminPlanUsage(input.userId);
}

/** The drawer's "Plan & usage" tab: counts and the owner's payments, never their books. */
export async function adminPlanUsage(userId: number) {
  const exists = await prisma.user.count({ where: { id: userId } });
  if (!exists) throw new ApiError(404, "No account with that id.");
  const [{ plan, endsAt, lapsedAt, cycle, features, businessProfiles }, payments] = await Promise.all([
    ownerUsageSummary(userId),
    prisma.paymentSubmission.findMany({
      where: { userId },
      orderBy: { id: "desc" },
      take: 20,
      select: ADMIN_PAYMENT_SELECT,
    }),
  ]);
  return { plan, endsAt, lapsedAt, cycle, features, businessProfiles, payments: payments.map(toAdminPayment) };
}

/** Owners at a monthly limit this cycle, per feature: used + reserved against their effective plan. */
async function ownersAtLimitByFeature(cycleStart: Date, now: Date) {
  const rows = await prisma.subscriptionUsage.findMany({
    where: { cycleStart },
    select: { userId: true, feature: true, used: true, reserved: true },
  });
  // Free limits are the lower ones, so these are every row that could be at a limit.
  const candidates = rows.filter((row) => row.used + row.reserved >= MONTHLY_LIMITS.FREE[row.feature]);
  const active = await prisma.subscription.findMany({
    where: { ...eligibleSubscriptions(), userId: { in: [...new Set(candidates.map((row) => row.userId))] }, endsAt: { gt: now } },
    select: { userId: true, startsAt: true, endsAt: true, isSimulated: true },
  });
  const limits = await activePlanLimits(prisma, active, now);
  const byFeature = new Map<UsageFeature, Set<number>>();
  for (const row of candidates) {
    if (env.PLAN_UNLIMITED_USER_IDS.includes(row.userId)) continue;
    if (row.used + row.reserved < (limits.get(row.userId) ?? MONTHLY_LIMITS.FREE)[row.feature]) continue;
    byFeature.set(row.feature, (byFeature.get(row.feature) ?? new Set()).add(row.userId));
  }
  return byFeature;
}

/** Overview figures: the queue, Pro periods ending this week, and owners who have hit a monthly limit. */
export async function subscriptionOverview(now: Date = new Date()) {
  const { cycleStart } = usageCycle(now);
  const weekAhead = new Date(now.getTime() + 7 * DAY_MS);
  const [pendingPayments, expiringSoon, atLimit] = await Promise.all([
    prisma.paymentSubmission.count({ where: { status: PaymentStatus.PENDING } }),
    prisma.subscription.count({ where: { ...eligibleSubscriptions(), endsAt: { gt: now, lte: weekAhead } } }),
    ownersAtLimitByFeature(cycleStart, now),
  ]);
  const owners = new Set([...atLimit.values()].flatMap((set) => [...set]));
  return { pendingPayments, expiringSoon, ownersAtLimit: owners.size };
}

/**
 * The admin Usage page: this cycle's totals across all owners, the shared provider budgets and
 * labelled cost estimates. Aggregates only: no owner ids, prompts, answers or receipts.
 */
export async function usageReport(now: Date = new Date()) {
  const { cycleStart, resetsAt } = usageCycle(now);
  const [totals, atLimit, budgets] = await Promise.all([
    prisma.subscriptionUsage.groupBy({ by: ["feature"], where: { cycleStart }, _sum: { used: true, reserved: true } }),
    ownersAtLimitByFeature(cycleStart, now),
    prisma.externalProviderBudget.findMany({
      where: { scope: "RESOURCE", businessProfileId: null, cycleStart: { lte: now }, cycleEnd: { gt: now } },
      orderBy: [{ provider: "asc" }, { unitType: "asc" }],
      select: { provider: true, unitType: true, cycleStart: true, cycleEnd: true, usedUnits: true, reservedUnits: true, limitUnits: true },
    }),
  ]);
  const features = Object.values(UsageFeature).map((feature) => {
    const row = totals.find((total) => total.feature === feature);
    const used = row?._sum.used ?? 0;
    const cost = ESTIMATED_COST_CENTAVOS[feature];
    return {
      feature,
      used,
      reserved: row?._sum.reserved ?? 0,
      ownersAtLimit: atLimit.get(feature)?.size ?? 0,
      estimate: cost ? { lowCentavos: used * cost.low, highCentavos: used * cost.high } : null,
    };
  });
  return {
    cycle: { start: cycleStart.toISOString().slice(0, 10), resetsAt: resetsAt.toISOString(), timezone: USAGE_CYCLE_TIMEZONE },
    features,
    providerBudgets: budgets.map((budget) => ({
      ...budget,
      cycleStart: budget.cycleStart.toISOString().slice(0, 10),
      cycleEnd: budget.cycleEnd.toISOString().slice(0, 10),
    })),
  };
}

/* ------------------------------------------------------------------ purge */

/**
 * Removes proof images a year after the decision. The row stays (amount,
 * reference, decision) for the record; only the image goes. A failed delete
 * leaves the key in place and the next sweep tries again.
 */
export async function sweepPaymentProofs(now: Date = new Date(), batch = 50) {
  const cutoff = new Date(now.getTime() - PAYMENT_PROOF_RETENTION_DAYS * DAY_MS);
  const due = await prisma.paymentSubmission.findMany({
    where: { proofKey: { not: null }, decidedAt: { lt: cutoff } },
    // A failed delete is touched below, which moves it behind the others: one stuck object never blocks the rest.
    orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
    take: batch,
    select: { id: true, proofKey: true },
  });
  let purged = 0;
  for (const row of due) {
    if (!(await deletePaymentProof(row.proofKey!))) {
      await prisma.paymentSubmission.updateMany({ where: { id: row.id, proofKey: row.proofKey }, data: { updatedAt: now } });
      continue;
    }
    const cleared = await prisma.paymentSubmission.updateMany({
      where: { id: row.id, proofKey: row.proofKey },
      data: { proofKey: null, proofPurgedAt: now },
    });
    purged += cleared.count;
  }
  return { due: due.length, purged };
}
