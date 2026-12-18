import type { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";
import { ApiError } from "../lib/apiError";
import { resolveBusinessToday, utcAddDays, utcDateKey, utcMonthKey } from "../lib/dates";
import { effectiveCostType } from "../lib/expenseCostBehavior";
import { addMonths, computeBudget, type BudgetInput } from "./budget.service";
import { getBudgetAvailability } from "./budgetAvailability.service";
import { buildBudgetSeries, summarizeBudgetMonth } from "./budgetHistorySeries";
import { COUNTED, COUNTED_EXPENSE, FINAL_SALES_SOURCE } from "./financialPosition.service";
import { resolveOperatingCalendar } from "./operatingCalendar.service";
import { requireOwnedBusinessContext } from "./ownedBusinessContext.service";

interface HistoryQuery {
  months?: number;
  month?: string;
  categoryId?: number;
}

const firstDay = (month: string) => new Date(month + "-01T00:00:00Z");
const cents = (amount: unknown) => Math.round(Number(amount) * 100);

async function readSnapshots(db: Prisma.TransactionClient, businessProfileId: number, gte: Date, lt: Date) {
  // Fetch at most two sets of lines per month even when a budget has many edits.
  const range = await db.budgetRevision.groupBy({
    by: ["month"], where: { businessProfileId, month: { gte, lt } },
    _min: { revision: true }, _max: { revision: true },
  });
  if (!range.length) return [];
  return db.budgetRevision.findMany({
    where: {
      businessProfileId,
      OR: range.map(row => ({ month: row.month, revision: { in: [row._min.revision!, row._max.revision!] } })),
    },
    select: { month: true, revision: true, lines: { select: { categoryId: true, name: true, amount: true } } },
    orderBy: [{ month: "asc" }, { revision: "asc" }],
  });
}

export async function getBudgetHistory(userId: number, businessProfileId: number, query: HistoryQuery = {}) {
  const context = await requireOwnedBusinessContext(userId, businessProfileId);
  const { profile } = context;
  if (profile.archivedAt) throw new ApiError(404, "Business profile not found");
  const today = utcDateKey(resolveBusinessToday(profile.timezone));
  const current = today.slice(0, 7);
  const month = query.month ?? current;
  const count = query.months ?? 6;
  if (![3, 6, 12].includes(count)) throw new ApiError(400, "Choose 3, 6 or 12 months.");
  const start = addMonths(current, 1 - count);
  if (month < start || month > current) throw new ApiError(400, "Choose a month in the selected range.");
  const end = firstDay(addMonths(current, 1));
  const date = { gte: firstDay(addMonths(start, -12)), lte: new Date(today) };
  const include = (categoryId: number) => query.categoryId === undefined || query.categoryId === categoryId;

  return prisma.$transaction(async db => {
    const [categories, expenses, sales, overrides, revisions, openDays] = await Promise.all([
      db.expenseCategory.findMany({
        where: { businessProfileId }, select: { id: true, name: true, costBehavior: true, costBehaviorIsManual: true }, orderBy: { name: "asc" },
      }),
      db.expenseRecord.groupBy({
        by: ["categoryId", "date"], where: { businessProfileId, ...COUNTED_EXPENSE, date },
        _sum: { amount: true }, _max: { amount: true },
      }),
      db.salesReferenceRecord.groupBy({
        by: ["date"], where: { businessProfileId, ...COUNTED, ...FINAL_SALES_SOURCE, date }, _sum: { amount: true },
      }),
      db.categoryBudget.findMany({
        where: { businessProfileId, month: { gte: firstDay(start), lt: end } },
        select: { categoryId: true, month: true, amount: true },
      }),
      readSnapshots(db, businessProfileId, firstDay(start), end),
      resolveOperatingCalendar(businessProfileId, firstDay(month), utcAddDays(firstDay(addMonths(month, 1)), -1), db),
    ]);

    const names = new Map(categories.map(c => [c.id, c.name]));
    for (const revision of revisions) {
      for (const line of revision.lines) {
        if (utcMonthKey(revision.month) === month || !names.has(line.categoryId)) names.set(line.categoryId, line.name);
      }
    }
    if (query.categoryId !== undefined && !names.has(query.categoryId)) throw new ApiError(404, "Category not found");
    const byMonth = new Map<string, Map<number, number>>();
    const byDay = new Map<string, number>();
    const largest = new Map<number, BudgetInput["largestRecords"][number]>();
    for (const row of expenses) {
      const key = utcMonthKey(row.date);
      const amount = cents(row._sum.amount);
      const sums = byMonth.get(key) ?? new Map<number, number>();
      sums.set(row.categoryId, (sums.get(row.categoryId) ?? 0) + amount);
      byMonth.set(key, sums);
      if (key !== month) continue;
      const day = utcDateKey(row.date);
      if (include(row.categoryId)) byDay.set(day, (byDay.get(day) ?? 0) + amount);
      const max = Number(row._max.amount);
      if (max > (largest.get(row.categoryId)?.amount ?? 0)) {
        largest.set(row.categoryId, { categoryId: row.categoryId, date: day, amount: max });
      }
    }
    const monthlySales = new Map<string, number>();
    for (const row of sales) {
      const key = utcMonthKey(row.date);
      monthlySales.set(key, (monthlySales.get(key) ?? 0) + cents(row._sum.amount));
    }

    const pastExpenses = [...byMonth].flatMap(([key, sums]) =>
      [...sums].map(([categoryId, amount]) => ({ month: key, categoryId, amount: amount / 100 })));
    const pastSales = [...monthlySales].map(([key, amount]) => ({ month: key, amount: amount / 100 }));
    const inputs = categories.map(c => ({ id: c.id, name: c.name, costBehavior: effectiveCostType(c.costBehavior, c.name, profile.type, c.costBehaviorIsManual) }));
    const periods = Array.from({ length: count }, (_, offset) => {
      const key = addMonths(start, offset);
      const from = addMonths(key, -12);
      const spent = pastExpenses.filter(row => row.month === key);
      const budget = computeBudget({
        month: key, today, categories: inputs, spent,
        pastExpenses: pastExpenses.filter(row => row.month >= from && row.month < key),
        pastSales: pastSales.filter(row => row.month >= from && row.month < key),
        salesThisMonth: (monthlySales.get(key) ?? 0) / 100,
        largestRecords: key === month ? [...largest.values()] : [],
        overrides: overrides.filter(o => utcMonthKey(o.month) === key).map(o => ({ categoryId: o.categoryId, amount: Number(o.amount) })),
        nextOverrides: [],
      });
      const snapshots = revisions.filter(row => utcMonthKey(row.month) === key).map(row => ({
        revision: row.revision,
        lines: row.lines.filter(l => include(l.categoryId)).map(l => ({ categoryId: l.categoryId, amount: Number(l.amount) })),
      }));
      const lines = budget.categories.filter(c => include(c.categoryId));
      const estimate = lines.reduce((sum, c) => sum + cents(c.budget), 0) / 100;
      const actual = spent.reduce((sum, row) => sum + (include(row.categoryId) ? cents(row.amount) : 0), 0) / 100;
      const latest = snapshots.at(-1);
      // Unedited categories still follow recommendations while the month is open.
      const live = lines.map(c => ({ categoryId: c.categoryId, amount: c.budget }));
      const allocations = key === current ? live : latest?.lines ?? live;
      const summary = summarizeBudgetMonth(key, actual, estimate, snapshots[0],
        latest && { revision: latest.revision, lines: allocations });
      const projection = lines.reduce((sum, c) => sum + cents(c.projected), 0) / 100;
      return { summary, budget, allocations, projection };
    });
    const selected = periods.find(p => p.summary.month === month)!;
    const availability = await getBudgetAvailability(context, selected.budget, today, db);
    const days = buildBudgetSeries({
      month, today, openDays, allocations: selected.allocations,
      actuals: new Map([...byDay].map(([day, amount]) => [day, amount / 100])),
      bills: availability?.bills.filter(b => !b.needsReview && include(b.categoryId)) ?? [],
      projection: month === current && (selected.summary.actual || selected.summary.revised) ? selected.projection : null,
    });
    return {
      months: periods.map(p => p.summary), month, days,
      categories: [...names].map(([categoryId, name]) => ({ categoryId, name })),
    };
  }, { isolationLevel: "RepeatableRead", timeout: 10000 });
}
