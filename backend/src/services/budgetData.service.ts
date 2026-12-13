import { prisma } from "../config/prisma";
import { effectiveCostType } from "../lib/expenseCostBehavior";
import { ApiError } from "../lib/apiError";
import { resolveBusinessToday, utcDateKey } from "../lib/dates";
import { COUNTED, COUNTED_EXPENSE, FINAL_SALES_SOURCE } from "./financialPosition.service";
import { requireOwnedBusinessContext } from "./ownedBusinessContext.service";
import { addMonths, computeBudget, type BudgetResult } from "./budget.service";

/** How far back to look for the 3 most recent months with expenses. */
const LOOKBACK_MONTHS = 12;

const monthStart = (key: string) => new Date(`${key}-01T00:00:00.000Z`);

function currentMonthKey(timezone: string): { today: string; month: string } {
  const today = utcDateKey(resolveBusinessToday(timezone));
  return { today, month: today.slice(0, 7) };
}

export async function getBudget(userId: number, businessProfileId: number, month?: string): Promise<BudgetResult> {
  const { profile } = await requireOwnedBusinessContext(userId, businessProfileId);
  const now = currentMonthKey(profile.timezone);
  const target = month ?? now.month;
  if (target > now.month) throw new ApiError(400, "month cannot be in the future");

  const from = monthStart(addMonths(target, -LOOKBACK_MONTHS));
  const start = monthStart(target);
  const end = monthStart(addMonths(target, 1));
  const nextEnd = monthStart(addMonths(target, 2));
  const scope = { businessProfileId };

  const [categories, pastExpenseDays, pastSalesDays, spent, sales, records, overrides] = await Promise.all([
    prisma.expenseCategory.findMany({ where: scope, select: { id: true, name: true, costBehavior: true }, orderBy: { id: "asc" } }),
    prisma.expenseRecord.groupBy({
      by: ["categoryId", "date"],
      where: { ...scope, ...COUNTED_EXPENSE, date: { gte: from, lt: start } },
      _sum: { amount: true },
    }),
    prisma.salesReferenceRecord.groupBy({
      by: ["date"],
      where: { ...scope, ...COUNTED, ...FINAL_SALES_SOURCE, date: { gte: from, lt: start } },
      _sum: { amount: true },
    }),
    prisma.expenseRecord.groupBy({
      by: ["categoryId"],
      where: { ...scope, ...COUNTED_EXPENSE, date: { gte: start, lt: end } },
      _sum: { amount: true },
    }),
    prisma.salesReferenceRecord.aggregate({
      where: { ...scope, ...COUNTED, ...FINAL_SALES_SOURCE, date: { gte: start, lt: end } },
      _sum: { amount: true },
    }),
    // Largest record per category this month; DISTINCT ON keeps one per category.
    prisma.expenseRecord.findMany({
      where: { ...scope, ...COUNTED_EXPENSE, date: { gte: start, lt: end } },
      distinct: ["categoryId"],
      orderBy: [{ categoryId: "asc" }, { amount: "desc" }, { date: "asc" }],
      select: { categoryId: true, amount: true, date: true },
    }),
    prisma.categoryBudget.findMany({
      where: { ...scope, month: { gte: start, lt: nextEnd } },
      select: { categoryId: true, month: true, amount: true },
    }),
  ]);

  const byMonth = new Map<string, number>();
  for (const row of pastExpenseDays) {
    const key = `${utcDateKey(row.date).slice(0, 7)}|${row.categoryId}`;
    byMonth.set(key, (byMonth.get(key) ?? 0) + Number(row._sum.amount ?? 0));
  }
  const salesByMonth = new Map<string, number>();
  for (const row of pastSalesDays) {
    const key = utcDateKey(row.date).slice(0, 7);
    salesByMonth.set(key, (salesByMonth.get(key) ?? 0) + Number(row._sum.amount ?? 0));
  }
  const override = (forMonth: string) =>
    overrides
      .filter((o) => utcDateKey(o.month).slice(0, 7) === forMonth)
      .map((o) => ({ categoryId: o.categoryId, amount: Number(o.amount) }));

  return computeBudget({
    month: target,
    today: now.today,
    // Rows not yet converted read as the type FinSight would set.
    categories: categories.map((c) => ({ ...c, costBehavior: effectiveCostType(c.costBehavior, c.name, profile.type) })),
    pastExpenses: [...byMonth].map(([key, amount]) => {
      const [m, id] = key.split("|");
      return { month: m!, categoryId: Number(id), amount };
    }),
    pastSales: [...salesByMonth].map(([m, amount]) => ({ month: m, amount })),
    spent: spent.map((s) => ({ categoryId: s.categoryId, amount: Number(s._sum.amount ?? 0) })),
    salesThisMonth: Number(sales._sum.amount ?? 0),
    largestRecords: records.map((r) => ({ categoryId: r.categoryId, amount: Number(r.amount), date: utcDateKey(r.date) })),
    overrides: override(target),
    nextOverrides: override(addMonths(target, 1)),
  });
}

export interface BudgetOverrideInput {
  categoryId: number;
  /** null clears the override, so the month goes back to the recommendation. */
  amount: number | null;
}

/** Saves owner overrides for the current month or the next one. */
export async function saveBudgets(
  userId: number,
  businessProfileId: number,
  month: string,
  categories: BudgetOverrideInput[],
): Promise<void> {
  const { profile } = await requireOwnedBusinessContext(userId, businessProfileId);
  const now = currentMonthKey(profile.timezone);
  if (month !== now.month && month !== addMonths(now.month, 1)) {
    throw new ApiError(400, "Budgets can be set only for this month and next month");
  }
  const ids = [...new Set(categories.map((c) => c.categoryId))];
  if (ids.length !== categories.length) throw new ApiError(400, "Each category can appear only once");
  const owned = await prisma.expenseCategory.count({ where: { businessProfileId, id: { in: ids } } });
  // Same 404 as a missing profile, so another owner's category ids can't be probed.
  if (owned !== ids.length) throw new ApiError(404, "Category not found");

  const date = monthStart(month);
  await prisma.$transaction(
    categories.map((c) => {
      const where = { businessProfileId_categoryId_month: { businessProfileId, categoryId: c.categoryId, month: date } };
      return c.amount === null
        ? prisma.categoryBudget.deleteMany({ where: { businessProfileId, categoryId: c.categoryId, month: date } })
        : prisma.categoryBudget.upsert({
          where,
          create: { businessProfileId, categoryId: c.categoryId, month: date, amount: c.amount },
          update: { amount: c.amount },
        });
    }),
  );
}
