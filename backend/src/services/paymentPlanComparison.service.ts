import { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";
import { ApiError } from "../lib/apiError";
import { resolveBusinessToday, utcAddDays, utcDateKey, utcDaysInMonth, utcStartOfMonth } from "../lib/dates";
import {
  buildPaymentPlans, installmentOptions, INFLOW_SUGGESTION_WEEKS, projectPaymentPlans, recommendApproach, weeklyInflowSuggestion,
  type PaymentPlanTerms, type ScheduledBill,
} from "../lib/paymentPlanComparison";
import { RUNTIME_DETECTION_CONFIG } from "./anomalyDetection/config";
import { advancedDueDate, comparisonIdentity } from "./anomalyDetection/recurring.service";
import { calculateAvailableFundsForOwnedBusiness, COUNTED, COUNTED_EXPENSE, FINAL_SALES_SOURCE } from "./financialPosition.service";
import { requireOwnedBusinessContext } from "./ownedBusinessContext.service";
import { getCurrentBudgetForOwnedBusiness } from "./budgetData.service";
import { paymentBudgetPreview } from "./paymentBudgetPreview";
import type { BudgetAvailability } from "./budgetAvailability.service";

function cycleWindow(
  schedule: { nextDueDate: Date; intervalDays: number; lastRecordedDate: Date | null; createdAt: Date },
  timezone: string,
) {
  const cycleStart = utcAddDays(schedule.nextDueDate, -schedule.intervalDays);
  const { lastRecordedDate } = schedule;
  const untrackedAfter = lastRecordedDate && lastRecordedDate > cycleStart ? lastRecordedDate : cycleStart;
  const declaredOn = resolveBusinessToday(timezone, schedule.createdAt);
  return schedule.nextDueDate >= declaredOn && declaredOn > untrackedAfter
    ? { floor: declaredOn, sameDayAfter: schedule.createdAt }
    : { floor: untrackedAfter, sameDayAfter: null };
}

async function listUnpaidSchedules(businessProfileId: number, timezone: string, today: Date, end: Date, db: Prisma.TransactionClient) {
  const schedules = await db.recurringSchedule.findMany({
    where: { businessProfileId, isActive: true },
    select: {
      id: true, categoryId: true, label: true, vendor: true, intervalDays: true, expectedAmount: true,
      nextDueDate: true, lastRecordedDate: true, createdAt: true,
    },
  });
  if (schedules.length === 0) return [];

  const schedulesPerIdentity = new Map<string, number>();
  const identified = schedules.map((schedule) => {
    const identity = comparisonIdentity(schedule.categoryId, schedule.vendor, schedule.label);
    schedulesPerIdentity.set(identity, (schedulesPerIdentity.get(identity) ?? 0) + 1);
    return { schedule, identity };
  });
  const cycles = identified
    .filter(({ schedule }) => schedule.nextDueDate <= end)
    .map(({ schedule, identity }) => ({ schedule, identity, ...cycleWindow(schedule, timezone) }));
  const unambiguous = cycles.filter((cycle) => schedulesPerIdentity.get(cycle.identity) === 1);
  const earliest = unambiguous.reduce<Date | null>((floor, cycle) => !floor || cycle.floor < floor ? cycle.floor : floor, null);
  const records = earliest && earliest <= today ? await db.expenseRecord.findMany({
    where: {
      ...COUNTED_EXPENSE,
      businessProfileId,
      categoryId: { in: [...new Set(unambiguous.map(({ schedule }) => schedule.categoryId))] },
      date: { gte: earliest, lte: today },
    },
    select: { categoryId: true, vendor: true, description: true, date: true, createdAt: true },
  }) : [];
  const latestPaidByIdentity = new Map<string, { date: Date; createdAt: Date }>();
  for (const record of records) {
    const identity = comparisonIdentity(record.categoryId, record.vendor, record.description);
    if (schedulesPerIdentity.get(identity) !== 1) continue;
    const last = latestPaidByIdentity.get(identity);
    if (!last || record.date > last.date || (record.date.getTime() === last.date.getTime() && record.createdAt > last.createdAt)) {
      latestPaidByIdentity.set(identity, record);
    }
  }

  return cycles.map(({ schedule, identity, floor, sameDayAfter }) => {
    const latest = latestPaidByIdentity.get(identity);
    const { nextDueDate, lastRecordedDate, intervalDays, expectedAmount } = schedule;
    const newer = latest && (latest.date > floor || (latest.date.getTime() === floor.getTime() && sameDayAfter && latest.createdAt > sameDayAfter));
    const tracked = lastRecordedDate && lastRecordedDate >= nextDueDate ? lastRecordedDate : null;
    const paidOn = newer ? latest.date : tracked;
    return {
      scheduleId: schedule.id,
      intervalDays,
      label: schedule.label,
      expectedAmount: Number(expectedAmount),
      nextDueDate: paidOn && intervalDays > 0 ? advancedDueDate(nextDueDate, intervalDays, paidOn) : nextDueDate,
    };
  });
}

function reconcileCurrentMonth(
  schedules: Awaited<ReturnType<typeof listUnpaidSchedules>> | null,
  availability: BudgetAvailability | null,
  today: Date,
): ScheduledBill[] | null {
  if (!schedules || !availability || availability.billCoverage === "unavailable" ||
      availability.billCoverage === "disabled") return schedules;
  const end = utcAddDays(utcStartOfMonth(today), utcDaysInMonth(today) - 1);
  const uncertain = new Set(availability.bills.filter(b => b.needsReview).map(b => b.scheduleId));
  const result: ScheduledBill[] = [];
  for (const schedule of schedules) {
    if (uncertain.has(schedule.scheduleId) || schedule.nextDueDate > end) {
      result.push(schedule);
    } else if (schedule.intervalDays > 0) {
      result.push({ ...schedule, nextDueDate: advancedDueDate(schedule.nextDueDate, schedule.intervalDays, end) });
    }
  }
  // A partial payment reduces only its own occurrence. Later cycles stay at full price.
  for (const bill of availability.bills) {
    if (!uncertain.has(bill.scheduleId)) {
      result.push({ nextDueDate: new Date(bill.dueDate), intervalDays: 0, expectedAmount: bill.amount, label: bill.label });
    }
  }
  return result;
}

export async function comparePaymentPlans(userId: number, input: PaymentPlanTerms & { businessProfileId: number; categoryId?: number }) {
  const context = await requireOwnedBusinessContext(userId, input.businessProfileId);
  if (context.profile.archivedAt !== null) throw new ApiError(404, "Business profile not found");
  const today = resolveBusinessToday(context.profile.timezone);
  const plan = buildPaymentPlans(input, today);
  const longest = input.includeInstallmentOptions
    ? buildPaymentPlans({ purchaseAmount: input.purchaseAmount, installmentTerm: 24 }, today).end
    : plan.end;
  const scheduleEnd = longest > plan.end ? longest : plan.end;
  const includeSchedules = RUNTIME_DETECTION_CONFIG.featureFlags.recurring;
  const [availableFunds, unpaidSchedules, budget] = await prisma.$transaction(
    (db) => Promise.all([
      calculateAvailableFundsForOwnedBusiness(context, today, db),
      includeSchedules ? listUnpaidSchedules(context.profile.id, context.profile.timezone, today, scheduleEnd, db) : null,
      getCurrentBudgetForOwnedBusiness(context, today, db),
    ]),
    // One connection runs the budget, funds and bill reads in turn; from a laptop to the hosted DB that took up to 25 s.
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 30_000 },
  );
  const schedules = reconcileCurrentMonth(unpaidSchedules, budget.availability, today);
  const result = projectPaymentPlans(plan, availableFunds.calculatedAmount, schedules, input.includeInstallmentOptions);
  return {
    ...result,
    ...(input.includeInstallmentOptions ? {
      installmentOptions: installmentOptions(input, today, availableFunds.calculatedAmount, schedules),
    } : {
      recommendation: recommendApproach(input, today, availableFunds.calculatedAmount, schedules, result.suggestedLaterDate),
    }),
    scenarios: result.scenarios.map((scenario) => ({
      ...scenario,
      budgetPreview: paymentBudgetPreview(budget, scenario, input.categoryId),
    })),
  };
}

/**
 * A suggested weekly inflow from the last 8 full weeks of records: counted
 * sales minus counted expenses that are not scheduled bills (those are
 * projected on their own dates already). Only a suggestion; the projection
 * uses it once the owner accepts it.
 */
export async function suggestWeeklyInflow(userId: number, businessProfileId: number) {
  const context = await requireOwnedBusinessContext(userId, businessProfileId);
  if (context.profile.archivedAt !== null) throw new ApiError(404, "Business profile not found");
  const { id: profileId, timezone } = context.profile;
  const today = resolveBusinessToday(timezone);
  const from = utcAddDays(today, -7 * INFLOW_SUGGESTION_WEEKS);
  const range = { gte: from, lt: today };
  const [sales, expenses, schedules] = await prisma.$transaction(
    (db) => Promise.all([
      db.salesReferenceRecord.findMany({
        where: { businessProfileId: profileId, ...COUNTED, ...FINAL_SALES_SOURCE, date: range },
        select: { date: true, amount: true },
      }),
      db.expenseRecord.findMany({
        where: { businessProfileId: profileId, ...COUNTED_EXPENSE, date: range },
        select: { date: true, amount: true, categoryId: true, vendor: true, description: true },
      }),
      db.recurringSchedule.findMany({
        where: { businessProfileId: profileId, isActive: true },
        select: { categoryId: true, vendor: true, label: true },
      }),
    ]),
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
  );

  const bills = new Set(schedules.map((schedule) => comparisonIdentity(schedule.categoryId, schedule.vendor, schedule.label)));
  const weeks: (Prisma.Decimal | null)[] = Array.from({ length: INFLOW_SUGGESTION_WEEKS }, () => null);
  const add = (date: Date, amount: Prisma.Decimal) => {
    const week = Math.floor((date.getTime() - from.getTime()) / (7 * 86_400_000));
    weeks[week] = (weeks[week] ?? new Prisma.Decimal(0)).add(amount);
  };
  for (const sale of sales) add(sale.date, sale.amount);
  for (const expense of expenses) {
    if (bills.has(comparisonIdentity(expense.categoryId, expense.vendor, expense.description))) continue;
    add(expense.date, expense.amount.negated());
  }

  return {
    from: utcDateKey(from),
    to: utcDateKey(utcAddDays(today, -1)),
    weeks: INFLOW_SUGGESTION_WEEKS,
    ...weeklyInflowSuggestion(weeks.map((week) => (week === null ? null : week.toNumber()))),
  };
}
