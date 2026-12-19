import { prisma } from "../config/prisma";
import { ApiError } from "../lib/apiError";
import { resolveBusinessToday, utcAddDays, utcDateKey, utcDaysInMonth } from "../lib/dates";
import { effectiveCostType, needsCategory, type CostType } from "../lib/expenseCostBehavior";
import { computeRecovery, recoveryHistoryRow, recoveryInsights, salesTargetFigures, type RecoveryMonthFigures } from "../lib/recoveryTarget";
import { RUNTIME_DETECTION_CONFIG } from "./anomalyDetection/config";
import { addMonths } from "./budget.service";
import { loadBills } from "./budgetAvailability.service";
import { COUNTED, COUNTED_EXPENSE, FINAL_EXPENSE_SOURCE, FINAL_SALES_SOURCE } from "./financialPosition.service";
import { businessUseOf } from "../lib/itemCategoriser";
import { recoveryTreatment } from "../lib/recoveryTreatment";
import { operatingPeriod } from "./operatingCalendar.service";
import { saveWeeklySchedule } from "./businessOperatingSchedule.service";
import { logSalesTargetChange } from "./activity.service";
import { requireOwnedBusinessContext } from "./ownedBusinessContext.service";

const monthStart = (key: string) => new Date(`${key}-01T00:00:00.000Z`);

const weekdays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export async function setSalesTarget(
  userId: number, businessProfileId: number, month: string, desiredProfit: number | null, openWeekdays?: number[],
) {
  const { profile } = await requireOwnedBusinessContext(userId, businessProfileId);
  if (profile.archivedAt) throw new ApiError(404, "Business profile not found");
  if (month !== utcDateKey(resolveBusinessToday(profile.timezone)).slice(0, 7)) {
    throw new ApiError(409, "The month has changed. Refresh Recovery Target before saving.");
  }
  const key = { businessProfileId, month };
  await prisma.$transaction(async tx => {
    // Serialize even the first save, when the target row does not exist yet.
    const locked = await tx.$queryRaw<{ id: number }[]>`
      SELECT "BusinessProfile_ID" AS id FROM "BusinessProfile"
      WHERE "BusinessProfile_ID" = ${businessProfileId} AND "User_ID" = ${userId}
        AND "BusinessProfile_ArchivedAt" IS NULL FOR UPDATE`;
    if (!locked.length) throw new ApiError(404, "Business profile not found");
    const where = { businessProfileId_month: key };
    const current = await tx.salesTarget.findUnique({ where, select: { desiredProfit: true } });
    const before = current ? Number(current.desiredProfit) : null;
    let schedule: { from: string; to: string } | undefined;
    if (desiredProfit !== null && openWeekdays) {
      const existing = await tx.businessOperatingDay.findMany({
        where: { businessProfileId }, select: { weekday: true, isOpen: true },
      });
      const entries = weekdays.map((_, i) => ({ weekday: i + 1, isOpen: openWeekdays.includes(i + 1) }));
      const oldDays = weekdays.filter((_, i) => existing.some(d => d.weekday === i + 1 && d.isOpen));
      const newDays = weekdays.filter((_, i) => entries[i]!.isOpen);
      if (!existing.length || oldDays.join() !== newDays.join()) {
        await saveWeeklySchedule(tx, businessProfileId, entries);
        schedule = {
          from: existing.length ? oldDays.join(", ") || "Closed" : "Monthly estimate",
          to: newDays.join(", "),
        };
      }
    }
    if (before !== desiredProfit) {
      if (desiredProfit === null) await tx.salesTarget.deleteMany({ where: key });
      else await tx.salesTarget.upsert({ where, create: { ...key, desiredProfit }, update: { desiredProfit } });
    }
    await logSalesTargetChange(tx, businessProfileId, month, before, desiredProfit, schedule);
  });
  return { month, desiredProfit };
}

/** This month's recovery target, its cost breakdown, monthly history and insights, for one owned business. */
export async function getRecoveryTarget(
  userId: number, businessProfileId: number,
  range: 3 | 6 | 12 | { startMonth: string; endMonth: string } = 6,
  options: { includeAnalysisBasis?: boolean } = {},
) {
  const context = await requireOwnedBusinessContext(userId, businessProfileId);
  const { profile } = context;
  if (profile.archivedAt) throw new ApiError(404, "Business profile not found");

  const today = utcDateKey(resolveBusinessToday(profile.timezone));
  const month = today.slice(0, 7);
  const start = monthStart(month);
  const monthEnd = utcAddDays(start, utcDaysInMonth(start) - 1);
  const { startMonth, endMonth } = typeof range === "number"
    ? { startMonth: addMonths(month, 1 - range), endMonth: month } : range;
  if (startMonth > endMonth || endMonth > month || endMonth > addMonths(startMonth, 35)) {
    throw new ApiError(400, "Choose up to 36 consecutive months ending this month or earlier.");
  }
  const keys: string[] = [];
  for (let key = startMonth; key <= endMonth; key = addMonths(key, 1)) keys.push(key);

  // Keep the current summary independent of the selected history, without loading the intervening years.
  const previousKey = addMonths(month, -1);
  const cutoff = utcAddDays(new Date(today), 1);
  const scope = {
    businessProfileId,
    AND: [{ OR: [
      { date: { gte: monthStart(previousKey), lt: cutoff } },
      { date: { gte: monthStart(startMonth), lt: endMonth === month ? cutoff : monthStart(addMonths(endMonth, 1)) } },
    ] }],
  };
  const allowsZeroVariable = businessUseOf(profile.type).specialty === "professional";

  return prisma.$transaction(async (db) => {
    const [categories, expenses, salesDays, pendingDays, bills, goal, { calendar, week }] = await Promise.all([
      db.expenseCategory.findMany({ where: { businessProfileId }, select: { id: true, name: true, costBehavior: true, costBehaviorIsManual: true } }),
      db.expenseRecord.findMany({
        where: { ...scope, ...COUNTED_EXPENSE },
        select: { categoryId: true, costBehaviorSnapshot: true, date: true, description: true, amount: true },
      }),
      db.salesReferenceRecord.groupBy({
        by: ["date"],
        where: { ...scope, ...COUNTED, ...FINAL_SALES_SOURCE },
        _sum: { amount: true },
        _count: true,
      }),
      db.expenseRecord.groupBy({
        by: ["date"],
        where: { ...scope, ...COUNTED, ...FINAL_EXPENSE_SOURCE, reviewStatus: "Needs Review" },
        _sum: { amount: true },
        _count: true,
      }),
      RUNTIME_DETECTION_CONFIG.featureFlags.recurring ? loadBills(db, context, start, monthEnd, today) : [],
      db.salesTarget.findUnique({
        where: { businessProfileId_month: { businessProfileId, month } }, select: { desiredProfit: true },
      }),
      operatingPeriod(businessProfileId, start, monthEnd, db),
    ]);

    const costType = new Map(categories.map((c) => [c.id, effectiveCostType(c.costBehavior, c.name, profile.type, c.costBehaviorIsManual)]));
    const names = new Map(categories.map((c) => [c.id, c.name]));
    const figures = new Map<string, RecoveryMonthFigures>();
    const monthOf = (key: string) => {
      let row = figures.get(key);
      if (!row) figures.set(key, (row = { month: key, sales: 0, variableCosts: 0, fixedCosts: 0 }));
      return row;
    };
    const byCategory = new Map<string, { categoryId: number; name: string; costType: Exclude<CostType, "UNCLASSIFIED">; amount: number }>();
    const excluded = { count: 0, amount: 0 };
    const basis = { expenseRecords: 0, salesRecords: 0 };
    for (const row of expenses) {
      const key = utcDateKey(row.date).slice(0, 7);
      const amount = Number(row.amount);
      const name = names.get(row.categoryId) ?? "";
      if (needsCategory(name)) {
        const pending = monthOf(key).undetermined ??= { count: 0, amount: 0 };
        pending.count++;
        pending.amount += amount;
        continue;
      }
      const treatment = recoveryTreatment(name, row.description);
      if (treatment === "excluded") {
        if (key === month) {
          excluded.amount += amount;
          excluded.count++;
        }
        continue;
      }
      const target = monthOf(key);
      const type = row.costBehaviorSnapshot ?? costType.get(row.categoryId);
      if (type !== "FIXED" && type !== "VARIABLE") {
        const pending = target.undeterminedCost ??= { count: 0, amount: 0 };
        pending.count++;
        pending.amount += amount;
        continue;
      }
      if (treatment === "review") target.uncertain = true;
      if (treatment === "bulk") target.bulk = true;
      if (type === "FIXED") target.fixedCosts += amount;
      else target.variableCosts += amount;
      if (key === month) {
        basis.expenseRecords++;
        const group = `${row.categoryId}:${type}`;
        const entry = byCategory.get(group) ?? { categoryId: row.categoryId, name, costType: type, amount: 0 };
        entry.amount += amount;
        byCategory.set(group, entry);
      }
    }
    for (const row of salesDays) {
      const key = utcDateKey(row.date).slice(0, 7);
      monthOf(key).sales += Number(row._sum.amount ?? 0);
      if (key === month) basis.salesRecords += row._count;
    }
    for (const row of pendingDays) {
      const target = monthOf(utcDateKey(row.date).slice(0, 7));
      const pending = target.pending ??= { count: 0, amount: 0 };
      pending.count += row._count;
      pending.amount += Number(row._sum.amount ?? 0);
    }

    const current = monthOf(month);
    const expected = bills.filter((b) => {
      if (needsCategory(names.get(b.categoryId)) || costType.get(b.categoryId) !== "FIXED") return false;
      const treatment = recoveryTreatment(names.get(b.categoryId) ?? "", b.label);
      if (treatment === "excluded") return false;
      if (b.needsReview || treatment !== "operating") {
        current.uncertain = true;
        return false;
      }
      return true;
    });
    const previous = figures.get(previousKey) ?? null;
    const summary = computeRecovery({
      current: { ...current, expectedBills: expected.reduce((sum, b) => sum + b.amount, 0) },
      previous,
      pending: current.pending ?? { count: 0, amount: 0 },
      dayOfMonth: Number(today.slice(-2)),
      excluded,
      allowsZeroVariable,
    });

    const history = keys.map((key) => key === month
      ? summary.status === "needs_review"
        ? { month, sales: summary.sales, target: null, status: "needs_review" as const }
        : { month, sales: summary.sales, target: summary.target, status: "in_progress" as const }
      : recoveryHistoryRow(monthOf(key), false, allowsZeroVariable));

    return {
      asOf: today,
      month,
      basis,
      ...(options.includeAnalysisBasis ? {
        analysisBasis: {
          openDaysAfterToday: calendar ? [...calendar].filter(([day, open]) => open && day > today).length : null,
          previous: previous && !previous.pending?.count && history.some(row =>
            row.month === previousKey && (row.status === "below_target" || row.status === "reached"))
            ? { sales: previous.sales, variableCosts: previous.variableCosts } : null,
        },
      } : {}),
      ...summary,
      salesTarget: {
        ...salesTargetFigures(summary, goal ? Number(goal.desiredProfit) : null, calendar, profile.operatingDays, utcDaysInMonth(start)),
        week,
      },
      categories: [...byCategory.values()]
        .filter(({ amount }) => amount > 0)
        .map(entry => ({ ...entry, amount: Math.round(entry.amount * 100) / 100 }))
        .sort((a, b) => b.amount - a.amount),
      expectedBills: expected.map((b) => ({ label: b.label, dueDate: b.dueDate, amount: b.amount })),
      history,
      insights: recoveryInsights(summary, current, previous),
    };
  }, { isolationLevel: "RepeatableRead", timeout: 10000 });
}
