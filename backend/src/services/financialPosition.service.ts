import { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";
import { resolveBusinessToday, utcDateKey, utcEndOfDay, utcStartOfMonth } from "../lib/dates";
import { comparisonIdentity } from "./anomalyDetection/recurring.service";
import {
  requireOwnedBusinessContext,
  type OwnedBusinessContext,
} from "./ownedBusinessContext.service";

type FinancialDb = Prisma.TransactionClient | typeof prisma;

export const FINAL_EXPENSE_SOURCE = {
  OR: [
    { source: "MANUAL_ENTRY" },
    {
      source: "CSV_UPLOAD",
      importBatch: { is: { processingStatus: "COMPLETE" } },
    },
    {
      source: "RECEIPT_SCAN",
      receiptScan: { is: { confirmationStatus: "Confirmed" } },
    },
  ],
} satisfies Prisma.ExpenseRecordWhereInput;

export const FINAL_SALES_SOURCE = {
  OR: [
    { source: "MANUAL_ENTRY" },
    {
      source: "CSV_UPLOAD",
      importBatch: { is: { processingStatus: "COMPLETE" } },
    },
  ],
} satisfies Prisma.SalesReferenceRecordWhereInput;

function monthKey(date: Date): string {
  return date.toISOString().slice(0, 7);
}

function previousMonthStart(targetMonth: Date): Date {
  return new Date(Date.UTC(targetMonth.getUTCFullYear(), targetMonth.getUTCMonth() - 1, 1));
}

export interface AvailableFundsCalculation {
  calculatedAmount: number;
  baselineAmount: number;
  baselineAt: string;
  baselineDate: string;
  confirmedSalesAdded: number;
  ownerFundsAdded?: number;
  confirmedExpensesDeducted: number;
  confirmedSalesRecordCount: number;
  confirmedExpenseRecordCount: number;
  asOfDate: string;
}

export type MonthlyExpenseBasis = {
  amount: number;
  source: "owner_estimate" | "previous_complete_month";
  sourceMonth: string | null;
  ownerEstimate: number;
  recordsCompleteThroughMonth: string | null;
  recordsCompleteThroughConfirmedAt: string | null;
  eligibleRecordCount: number;
};

/** What the month before this one holds, so the owner can judge it before marking it complete. */
export interface PreviousMonthExpenses {
  month: string;
  recordedAmount: number;
  recordCount: number;
  /** Records in the month that still need confirmation or are possible duplicates. */
  awaitingReviewCount: number;
  /** Factual reminders only: never a verdict, never a block. */
  missingBills: MissingBill[];
}

export interface MissingBill {
  label: string;
  /** How many months in a row before this one it was recorded. */
  monthsRecorded: number;
}

/** A month's records that must be settled before it can be marked complete. */
export function heldExpenseWhere(businessProfileId: number, monthStart: Date, monthEnd: Date): Prisma.ExpenseRecordWhereInput {
  return {
    businessProfileId,
    date: { gte: monthStart, lt: monthEnd },
    OR: [{ reviewStatus: { not: "Reviewed" } }, { duplicateStatus: "Flagged" }],
  };
}

export function nextMonthStart(monthStart: Date): Date {
  return new Date(Date.UTC(monthStart.getUTCFullYear(), monthStart.getUTCMonth() + 1, 1));
}

/** Lookback for the missing-bill reminder. */
const MISSING_BILL_MONTHS = 3;

/**
 * Monthly schedules the owner set up, recorded in each of the last three months
 * but not in `monthStart`'s month. Same identity rule the recurring detector uses.
 */
async function findMissingBills(businessProfileId: number, monthStart: Date, db: FinancialDb): Promise<MissingBill[]> {
  const schedules = await db.recurringSchedule.findMany({
    where: { businessProfileId, isActive: true, intervalDays: { gte: 27, lte: 32 } },
    select: { label: true, vendor: true, categoryId: true },
  });
  if (schedules.length === 0) return [];
  let windowStart = monthStart;
  for (let i = 0; i < MISSING_BILL_MONTHS; i += 1) windowStart = previousMonthStart(windowStart);
  const records = await db.expenseRecord.findMany({
    where: {
      businessProfileId,
      categoryId: { in: [...new Set(schedules.map((s) => s.categoryId))] },
      date: { gte: windowStart, lt: nextMonthStart(monthStart) },
      ...COUNTED_EXPENSE,
    },
    select: { categoryId: true, vendor: true, description: true, date: true },
  });
  const monthsByIdentity = new Map<string, Set<string>>();
  for (const r of records) {
    const identity = comparisonIdentity(r.categoryId, r.vendor, r.description);
    const months = monthsByIdentity.get(identity) ?? new Set<string>();
    months.add(monthKey(r.date));
    monthsByIdentity.set(identity, months);
  }
  const target = monthKey(monthStart);
  const earlier: string[] = [];
  for (let m = previousMonthStart(monthStart), i = 0; i < MISSING_BILL_MONTHS; i += 1, m = previousMonthStart(m)) earlier.push(monthKey(m));
  return schedules
    .filter((s) => {
      const months = monthsByIdentity.get(comparisonIdentity(s.categoryId, s.vendor, s.label));
      return months !== undefined && !months.has(target) && earlier.every((m) => months.has(m));
    })
    .map((s) => ({ label: s.label, monthsRecorded: MISSING_BILL_MONTHS }));
}

export interface FinancialPosition {
  asOfDate: string;
  availableFunds: AvailableFundsCalculation;
  monthlyExpenseBasis: MonthlyExpenseBasis;
  previousMonth: PreviousMonthExpenses;
  /** The owner's own estimate and where it came from: typed, or a month's confirmed expenses. */
  ownerEstimate: { amount: number | null; sourceMonth: string | null };
  /** The latest finished month with confirmed expenses, offered as the estimate. Null when none. */
  estimateCandidate: EstimateCandidate | null;
}

export interface EstimateCandidate {
  month: string;
  /** Confirmed expenses in the month, by the same rule as every financial total. */
  amount: number;
  recordCount: number;
  /** Records still on hold in the month; the offer waits until this is 0. */
  heldCount: number;
}

/** A finished month's confirmed expense total and holds, as the estimate offer and its save both read it. */
export async function monthExpenseFacts(businessProfileId: number, monthStart: Date, db: FinancialDb = prisma) {
  const monthEnd = nextMonthStart(monthStart);
  const [counted, heldCount] = await Promise.all([
    db.expenseRecord.aggregate({
      where: { businessProfileId, date: { gte: monthStart, lt: monthEnd }, ...COUNTED_EXPENSE },
      _sum: { amount: true },
      _count: { _all: true },
    }),
    db.expenseRecord.count({ where: heldExpenseWhere(businessProfileId, monthStart, monthEnd) }),
  ]);
  return { amount: Number(counted._sum.amount ?? 0), recordCount: counted._count._all, heldCount };
}

/** Latest month before `targetMonth` holding a confirmed expense, with its facts. */
async function findEstimateCandidate(businessProfileId: number, targetMonth: Date, db: FinancialDb): Promise<EstimateCandidate | null> {
  const latest = await db.expenseRecord.findFirst({
    where: { businessProfileId, date: { lt: targetMonth }, ...COUNTED_EXPENSE },
    orderBy: { date: "desc" },
    select: { date: true },
  });
  if (!latest) return null;
  const month = utcStartOfMonth(latest.date);
  return { month: monthKey(month), ...(await monthExpenseFacts(businessProfileId, month, db)) };
}

/** The rows recorded on the baseline day that count: their explicit anchor classification, or the legacy fallback. */
function baselineDayDelta(profile: OwnedBusinessContext["profile"]) {
  return {
    date: profile.availableFundsBaselineDate,
    OR: [
      {
        includedInAvailableFundsBaseline: false,
        availableFundsDeltaBaselineAt: profile.availableFundsBaselineAt,
      },
      {
        includedInAvailableFundsBaseline: null,
        availableFundsDeltaBaselineAt: null,
        createdAt: { gt: profile.availableFundsBaselineAt },
      },
    ],
  };
}

export const COUNTED = {
  reviewStatus: "Reviewed",
  duplicateStatus: "Not a Duplicate",
  duplicateOfRecordId: null,
} as const;

/** The expenses every money total counts: reviewed, not a duplicate, and final. */
export const COUNTED_EXPENSE = { ...COUNTED, ...FINAL_EXPENSE_SOURCE } satisfies Prisma.ExpenseRecordWhereInput;

async function ownerDeposits(
  db: FinancialDb,
  profile: OwnedBusinessContext["profile"],
  asOfDate: Date,
) {
  // A new opening balance already includes earlier deposits, even on the same business day.
  const { _sum } = await db.businessActivity.aggregate({
    where: {
      businessProfileId: profile.id,
      entityType: "FUND",
      entityId: profile.id,
      action: "FUNDS_ADDED",
      AND: [
        { details: { path: ["baselineAt"], equals: profile.availableFundsBaselineAt.toISOString() } },
        { details: { path: ["date"], lte: utcDateKey(asOfDate) } },
      ],
    },
    _sum: { amount: true },
  });
  return _sum.amount ?? new Prisma.Decimal(0);
}

function calculation(
  profile: OwnedBusinessContext["profile"],
  asOfDate: Date,
  sales: { amount: Prisma.Decimal; count: number },
  expenses: { amount: Prisma.Decimal; count: number },
  ownerFundsAdded: Prisma.Decimal,
): AvailableFundsCalculation {
  const baselineAmount = new Prisma.Decimal(profile.availableFunds);
  return {
    calculatedAmount: Number(baselineAmount.add(ownerFundsAdded).add(sales.amount).sub(expenses.amount)),
    ...(!ownerFundsAdded.isZero() && { ownerFundsAdded: Number(ownerFundsAdded) }),
    baselineAmount: Number(baselineAmount),
    baselineAt: profile.availableFundsBaselineAt.toISOString(),
    baselineDate: utcDateKey(profile.availableFundsBaselineDate),
    confirmedSalesAdded: Number(sales.amount),
    confirmedExpensesDeducted: Number(expenses.amount),
    confirmedSalesRecordCount: sales.count,
    confirmedExpenseRecordCount: expenses.count,
    asOfDate: utcDateKey(asOfDate),
  };
}

/**
 * Computes the recorded balance without mutating the owner's baseline.
 *
 * Days after the baseline day come from AvailableFundsDailyTotal, which the
 * database keeps current on every write (see the model in schema.prisma), so
 * the cost follows the number of days since the baseline, not the number of
 * records. Summing every record since the baseline cost ~250 ms at 500,000
 * records. The baseline day itself is still read record by record: whether a
 * row on that day counts depends on the baseline's own timestamp, which the
 * daily totals cannot know.
 *
 * calculateAvailableFundsFromRecords is the same figure computed directly; the
 * tests hold the two equal.
 */
export async function calculateAvailableFundsForOwnedBusiness(
  context: OwnedBusinessContext,
  asOfDate: Date,
  db: FinancialDb = prisma,
): Promise<AvailableFundsCalculation> {
  const { profile } = context;
  const baselineCounts = profile.availableFundsBaselineDate <= asOfDate;
  const [deposits, days, baselineSales, baselineExpenses] = await Promise.all([
    ownerDeposits(db, profile, asOfDate),
    db.availableFundsDailyTotal.aggregate({
      where: {
        businessProfileId: profile.id,
        date: { gt: profile.availableFundsBaselineDate, lte: utcEndOfDay(asOfDate) },
      },
      _sum: { salesAmount: true, salesCount: true, expenseAmount: true, expenseCount: true },
    }),
    baselineCounts
      ? db.salesReferenceRecord.aggregate({
          where: { businessProfileId: profile.id, ...COUNTED, AND: [baselineDayDelta(profile)], ...FINAL_SALES_SOURCE },
          _sum: { amount: true },
          _count: { _all: true },
        })
      : null,
    baselineCounts
      ? db.expenseRecord.aggregate({
          where: { businessProfileId: profile.id, ...COUNTED, AND: [baselineDayDelta(profile)], ...FINAL_EXPENSE_SOURCE },
          _sum: { amount: true },
          _count: { _all: true },
        })
      : null,
  ]);

  const zero = new Prisma.Decimal(0);
  return calculation(
    profile,
    asOfDate,
    {
      amount: (days._sum.salesAmount ?? zero).add(baselineSales?._sum.amount ?? zero),
      count: (days._sum.salesCount ?? 0) + (baselineSales?._count._all ?? 0),
    },
    {
      amount: (days._sum.expenseAmount ?? zero).add(baselineExpenses?._sum.amount ?? zero),
      count: (days._sum.expenseCount ?? 0) + (baselineExpenses?._count._all ?? 0),
    },
    deposits,
  );
}

/**
 * The same balance summed record by record, the definition the daily totals
 * must agree with. Not for request paths: its cost grows with every record
 * since the baseline. Used by the tests and the reconciliation check.
 */
export async function calculateAvailableFundsFromRecords(
  context: OwnedBusinessContext,
  asOfDate: Date,
  db: FinancialDb = prisma,
): Promise<AvailableFundsCalculation> {
  const { profile } = context;
  const window = {
    businessProfileId: profile.id,
    ...COUNTED,
    date: {
      gte: profile.availableFundsBaselineDate,
      lte: utcEndOfDay(asOfDate),
    },
  } as const;
  const deltaWindow = {
    OR: [{ date: { gt: profile.availableFundsBaselineDate } }, baselineDayDelta(profile)],
  };

  const [deposits, sales, expenses] = await Promise.all([
    ownerDeposits(db, profile, asOfDate),
    db.salesReferenceRecord.aggregate({
      where: { ...window, AND: [deltaWindow], ...FINAL_SALES_SOURCE },
      _sum: { amount: true },
      _count: { _all: true },
    }),
    db.expenseRecord.aggregate({
      where: { ...window, AND: [deltaWindow], ...FINAL_EXPENSE_SOURCE },
      _sum: { amount: true },
      _count: { _all: true },
    }),
  ]);

  const zero = new Prisma.Decimal(0);
  return calculation(
    profile,
    asOfDate,
    { amount: sales._sum.amount ?? zero, count: sales._count._all },
    { amount: expenses._sum.amount ?? zero, count: expenses._count._all },
    deposits,
  );
}

/**
 * A completed marker makes exactly the preceding month authoritative for a
 * target month. A zero total remains record-derived rather than falling back.
 */
export async function resolveMonthlyExpenseBasisForOwnedBusiness(
  context: OwnedBusinessContext,
  targetMonth: Date,
  db: FinancialDb = prisma,
): Promise<MonthlyExpenseBasis> {
  const { profile } = context;
  const normalizedTargetMonth = utcStartOfMonth(targetMonth);
  const sourceMonth = previousMonthStart(normalizedTargetMonth);
  const completeThrough = profile.expenseRecordsCompleteThroughMonth;
  const canUseRecords = completeThrough !== null && sourceMonth <= completeThrough;

  const common = {
    ownerEstimate: Number(profile.expectedMonthlyExpenses),
    recordsCompleteThroughMonth: completeThrough ? monthKey(completeThrough) : null,
    recordsCompleteThroughConfirmedAt:
      profile.expenseRecordsCompleteThroughConfirmedAt?.toISOString() ?? null,
  };

  if (!canUseRecords) {
    return {
      amount: common.ownerEstimate,
      source: "owner_estimate",
      sourceMonth: null,
      eligibleRecordCount: 0,
      ...common,
    };
  }

  const expenses = await db.expenseRecord.aggregate({
    where: {
      businessProfileId: profile.id,
      reviewStatus: "Reviewed",
      duplicateStatus: "Not a Duplicate",
      duplicateOfRecordId: null,
      date: { gte: sourceMonth, lt: normalizedTargetMonth },
      ...FINAL_EXPENSE_SOURCE,
    },
    _sum: { amount: true },
    _count: { _all: true },
  });

  return {
    amount: Number(expenses._sum.amount ?? 0),
    source: "previous_complete_month",
    sourceMonth: monthKey(sourceMonth),
    eligibleRecordCount: expenses._count._all,
    ...common,
  };
}

export async function getFinancialPositionForOwnedBusiness(
  context: OwnedBusinessContext,
  now: Date = new Date(),
  db: FinancialDb = prisma,
): Promise<FinancialPosition> {
  const asOfDate = resolveBusinessToday(context.profile.timezone, now);
  const targetMonth = utcStartOfMonth(asOfDate);
  const sourceMonth = previousMonthStart(targetMonth);
  const monthWindow = {
    businessProfileId: context.profile.id,
    date: { gte: sourceMonth, lt: targetMonth },
  };
  const [availableFunds, monthlyExpenseBasis, recorded, awaitingReviewCount, missingBills, estimateCandidate] = await Promise.all([
    calculateAvailableFundsForOwnedBusiness(context, asOfDate, db),
    resolveMonthlyExpenseBasisForOwnedBusiness(context, targetMonth, db),
    db.expenseRecord.aggregate({
      where: { ...monthWindow, ...COUNTED_EXPENSE },
      _sum: { amount: true },
      _count: { _all: true },
    }),
    db.expenseRecord.count({ where: heldExpenseWhere(context.profile.id, sourceMonth, targetMonth) }),
    findMissingBills(context.profile.id, sourceMonth, db),
    findEstimateCandidate(context.profile.id, targetMonth, db),
  ]);
  const ownerSourceMonth = context.profile.expectedMonthlyExpensesSourceMonth;

  return {
    asOfDate: utcDateKey(asOfDate),
    availableFunds,
    monthlyExpenseBasis,
    previousMonth: {
      month: monthKey(sourceMonth),
      recordedAmount: Number(recorded._sum.amount ?? 0),
      recordCount: recorded._count._all,
      awaitingReviewCount,
      missingBills,
    },
    ownerEstimate: {
      amount: context.profile.expectedMonthlyExpenses === null ? null : Number(context.profile.expectedMonthlyExpenses),
      sourceMonth: ownerSourceMonth ? monthKey(ownerSourceMonth) : null,
    },
    estimateCandidate,
  };
}

export async function getFinancialPosition(
  userId: number,
  businessProfileId: number,
  now: Date = new Date(),
): Promise<FinancialPosition> {
  const context = await requireOwnedBusinessContext(userId, businessProfileId);
  return getFinancialPositionForOwnedBusiness(context, now);
}
