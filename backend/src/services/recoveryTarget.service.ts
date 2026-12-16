import { prisma } from "../config/prisma";
import { ApiError } from "../lib/apiError";
import { resolveBusinessToday, utcAddDays, utcDateKey, utcDaysInMonth } from "../lib/dates";
import { effectiveCostType } from "../lib/expenseCostBehavior";
import { computeRecovery, recoveryHistoryRow, recoveryInsights, type RecoveryMonthFigures } from "../lib/recoveryTarget";
import { RUNTIME_DETECTION_CONFIG } from "./anomalyDetection/config";
import { addMonths } from "./budget.service";
import { loadBills } from "./budgetAvailability.service";
import { COUNTED, COUNTED_EXPENSE, FINAL_EXPENSE_SOURCE, FINAL_SALES_SOURCE } from "./financialPosition.service";
import { businessUseOf } from "../lib/itemCategoriser";
import { recoveryTreatment } from "../lib/recoveryTreatment";
import { requireOwnedBusinessContext } from "./ownedBusinessContext.service";

const monthStart = (key: string) => new Date(`${key}-01T00:00:00.000Z`);

/** This month's recovery target, its cost breakdown, monthly history and insights, for one owned business. */
export async function getRecoveryTarget(userId: number, businessProfileId: number, range: 3 | 6 | 12 | { startMonth: string; endMonth: string } = 6) {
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
    const [categories, expenses, salesDays, pendingDays, bills] = await Promise.all([
      db.expenseCategory.findMany({ where: { businessProfileId }, select: { id: true, name: true, costBehavior: true } }),
      db.expenseRecord.findMany({
        where: { ...scope, ...COUNTED_EXPENSE },
        select: { categoryId: true, date: true, description: true, amount: true },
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
    ]);

    const costType = new Map(categories.map((c) => [c.id, effectiveCostType(c.costBehavior, c.name, profile.type)]));
    const names = new Map(categories.map((c) => [c.id, c.name]));
    const figures = new Map<string, RecoveryMonthFigures>();
    const monthOf = (key: string) => {
      let row = figures.get(key);
      if (!row) figures.set(key, (row = { month: key, sales: 0, variableCosts: 0, fixedCosts: 0 }));
      return row;
    };
    const byCategory = new Map<number, number>();
    const excluded = { count: 0, amount: 0 };
    const basis = { expenseRecords: 0, salesRecords: 0 };
    for (const row of expenses) {
      const key = utcDateKey(row.date).slice(0, 7);
      const amount = Number(row.amount);
      const treatment = recoveryTreatment(names.get(row.categoryId) ?? "", row.description);
      if (treatment === "excluded") {
        if (key === month) {
          excluded.amount += amount;
          excluded.count++;
        }
        continue;
      }
      const target = monthOf(key);
      if (treatment === "review") target.uncertain = true;
      if (treatment === "bulk") target.bulk = true;
      if (costType.get(row.categoryId) === "FIXED") target.fixedCosts += amount;
      else target.variableCosts += amount;
      if (key === month) {
        basis.expenseRecords++;
        byCategory.set(row.categoryId, (byCategory.get(row.categoryId) ?? 0) + amount);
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
      if (costType.get(b.categoryId) !== "FIXED") return false;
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
      ? { month, sales: summary.sales, target: summary.target, status: "in_progress" as const }
      : recoveryHistoryRow(monthOf(key), false, allowsZeroVariable));

    return {
      asOf: today,
      month,
      basis,
      ...summary,
      categories: [...byCategory]
        .filter(([, amount]) => amount > 0)
        .map(([categoryId, amount]) => ({
          categoryId, name: names.get(categoryId) ?? "Other", costType: costType.get(categoryId) ?? "VARIABLE",
          amount: Math.round(amount * 100) / 100,
        }))
        .sort((a, b) => b.amount - a.amount),
      expectedBills: expected.map((b) => ({ label: b.label, dueDate: b.dueDate, amount: b.amount })),
      history,
      insights: recoveryInsights(summary, current, previous),
    };
  }, { isolationLevel: "RepeatableRead", timeout: 10000 });
}
