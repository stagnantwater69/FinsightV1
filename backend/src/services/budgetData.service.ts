import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { availabilityAdvice, getBudgetAvailability } from "./budgetAvailability.service";
import { buildBudgetPlan, suggestBudgetTransfer, type BudgetPlanIntent } from "./budgetPlan.service";
import { evaluateBudgetAlerts } from "./budgetAlerts.service";
import { prisma } from "../config/prisma";
import { effectiveCostType } from "../lib/expenseCostBehavior";
import { ApiError } from "../lib/apiError";
import { resolveBusinessToday, utcAddDays, utcDateKey } from "../lib/dates";
import { COUNTED, COUNTED_EXPENSE, FINAL_SALES_SOURCE } from "./financialPosition.service";
import { requireOwnedBusinessContext, type OwnedBusinessContext } from "./ownedBusinessContext.service";
import { addMonths, computeBudget, type BudgetCategoryInput } from "./budget.service";

/** How far back to look for the 3 most recent months with expenses. */
const LOOKBACK_MONTHS = 12;

const monthStart = (key: string) => new Date(`${key}-01T00:00:00.000Z`);

function currentMonthKey(timezone: string): { today: string; month: string } {
  const today = utcDateKey(resolveBusinessToday(timezone));
  return { today, month: today.slice(0, 7) };
}

export async function getBudget(userId: number, businessProfileId: number, month?: string) {
  const context = await requireOwnedBusinessContext(userId, businessProfileId);
  const { profile } = context;
  if (profile.archivedAt) throw new ApiError(404, "Business profile not found");
  return prisma.$transaction(tx => loadBudget(tx, context, currentMonthKey(profile.timezone), month), {
    isolationLevel: "RepeatableRead", timeout: 10000,
  });
}

export function getCurrentBudgetForOwnedBusiness(context: OwnedBusinessContext, today: Date, db: Prisma.TransactionClient) {
  if (context.profile.archivedAt) throw new ApiError(404, "Business profile not found");
  const asOf = utcDateKey(today);
  return loadBudget(db, context, { today: asOf, month: asOf.slice(0, 7) });
}

async function loadBudget(
  db: Prisma.TransactionClient, context: OwnedBusinessContext, now: ReturnType<typeof currentMonthKey>, month?: string,
) {
  const { profile } = context;
  const businessProfileId = profile.id;
  const target = month ?? now.month;
  if (target > now.month) throw new ApiError(400, "month cannot be in the future");

  const from = monthStart(addMonths(target, -LOOKBACK_MONTHS));
  const start = monthStart(target);
  const end = monthStart(addMonths(target, 1));
  const cutoff = target === now.month ? utcAddDays(new Date(now.today), 1) : end;
  const nextEnd = monthStart(addMonths(target, 2));
  const scope = { businessProfileId };

  const versions = await db.budgetRevision.groupBy({
    by: ["month"], where: { ...scope, month: { gte: start, lt: nextEnd } }, _max: { revision: true },
  });
  const version = (date: Date) => versions.find(row => row.month.getTime() === date.getTime())?._max.revision ?? 0;
  const monthExpenses = { ...scope, ...COUNTED_EXPENSE, date: { gte: start, lt: cutoff } };
  const [categories, pastExpenseDays, pastSalesDays, spent, sales, largest, overrides] = await Promise.all([
    db.expenseCategory.findMany({ where: scope, select: { id: true, name: true, costBehavior: true, costBehaviorIsManual: true }, orderBy: { id: "asc" } }),
    db.expenseRecord.groupBy({
      by: ["categoryId", "date"],
      where: { ...scope, ...COUNTED_EXPENSE, date: { gte: from, lt: start } },
      _sum: { amount: true },
    }),
    db.salesReferenceRecord.groupBy({
      by: ["date"],
      where: { ...scope, ...COUNTED, ...FINAL_SALES_SOURCE, date: { gte: from, lt: start } },
      _sum: { amount: true },
    }),
    db.expenseRecord.groupBy({
      by: ["categoryId"],
      where: monthExpenses,
      _sum: { amount: true },
    }),
    db.salesReferenceRecord.aggregate({
      where: { ...scope, ...COUNTED, ...FINAL_SALES_SOURCE, date: { gte: start, lt: cutoff } },
      _sum: { amount: true },
    }),
    // Largest amount per category this month, computed in the database.
    db.expenseRecord.groupBy({ by: ["categoryId"], where: monthExpenses, _max: { amount: true } }),
    db.categoryBudget.findMany({
      where: { ...scope, month: { gte: start, lt: nextEnd } },
      select: { categoryId: true, month: true, amount: true },
    }),
  ]);

  // Fetch only the records at each category's largest amount; the earliest wins a tie.
  const tied = largest.length ? await db.expenseRecord.findMany({
    where: { ...monthExpenses, AND: [{ OR: largest.map(row => ({ categoryId: row.categoryId, amount: row._max.amount! })) }] },
    orderBy: [{ categoryId: "asc" }, { date: "asc" }],
    select: { categoryId: true, amount: true, date: true },
  }) : [];
  const records = tied.filter((row, i) => i === 0 || tied[i - 1]!.categoryId !== row.categoryId);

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

  const saved = target < now.month && version(start) > 0
    ? await db.budgetRevision.findFirst({
      where: { ...scope, month: start, revision: version(start) }, select: { lines: true },
    })
    : null;
  const effective = new Map<number, BudgetCategoryInput>(categories.map(c => [
    c.id, { id: c.id, name: c.name, costBehavior: effectiveCostType(c.costBehavior, c.name, profile.type, c.costBehaviorIsManual) },
  ]));
  for (const line of saved?.lines ?? []) {
    effective.set(line.categoryId, { id: line.categoryId, name: line.name, costBehavior: line.costBehavior });
  }
  const budget = computeBudget({
    month: target,
    today: now.today,
    categories: [...effective.values()],
    pastExpenses: [...byMonth].map(([key, amount]) => {
      const [m, id] = key.split("|");
      return { month: m!, categoryId: Number(id), amount };
    }),
    pastSales: [...salesByMonth].map(([m, amount]) => ({ month: m, amount })),
    spent: spent.map((s) => ({ categoryId: s.categoryId, amount: Number(s._sum.amount ?? 0) })),
    salesThisMonth: Number(sales._sum.amount ?? 0),
    largestRecords: records.map((r) => ({ categoryId: r.categoryId, amount: Number(r.amount), date: utcDateKey(r.date) })),
    // Only owner-set lines are overrides; the rest, and categories added later,
    // keep the recommendation so they read "no budget" rather than "over" at 0.
    overrides: saved
      ? saved.lines.filter(line => line.overridden).map(line => ({ categoryId: line.categoryId, amount: Number(line.amount) }))
      : override(target),
    nextOverrides: override(addMonths(target, 1)),
  });
  const availability = await getBudgetAvailability(context, budget, now.today, db);
  return {
    ...budget,
    revision: version(start),
    nextMonth: { ...budget.nextMonth, revision: version(end) },
    availability,
    suggestedTransfer: suggestBudgetTransfer({ ...budget, availability }),
    advice: availabilityAdvice(budget, availability),
  };
}

export interface BudgetOverrideInput {
  categoryId: number;
  /** null clears the override, so the month goes back to the recommendation. */
  amount: number | null;
}

export interface BudgetSaveOptions {
  expectedRevision?: number;
  requestId?: string;
  operation?: "edit" | "goal" | "transfer";
  plan?: BudgetPlanIntent;
}

export async function saveBudgets(
  userId: number,
  businessProfileId: number,
  month: string,
  categories: BudgetOverrideInput[],
  options: BudgetSaveOptions = {},
): Promise<void> {
  const context = await requireOwnedBusinessContext(userId, businessProfileId);
  const { profile } = context;
  if (profile.archivedAt) throw new ApiError(404, "Business profile not found");
  const now = currentMonthKey(profile.timezone);
  if (month !== now.month && month !== addMonths(now.month, 1)) {
    throw new ApiError(400, "Budgets can be set only for this month and next month");
  }
  const edits = new Map(categories.map(c => [c.categoryId, c.amount]));
  if (edits.size !== categories.length) throw new ApiError(400, "Each category can appear only once");
  const { expectedRevision, requestId, plan } = options;
  const operation = plan ? (plan.kind === "transfer" ? "transfer" : "goal") : "edit";
  if (options.operation && options.operation !== operation) throw new ApiError(400, "Invalid budget operation");
  if (plan && (month !== now.month || expectedRevision === undefined || !requestId)) {
    throw new ApiError(400, "Refresh the current budget before applying a plan.");
  }
  const scope = { businessProfileId, month: monthStart(month) };
  const requestHash = requestId ? createHash("sha256").update(JSON.stringify({
    operation, plan, categories: [...edits].sort(([a], [b]) => a - b),
  })).digest("hex") : null;

  const changed = await prisma.$transaction(async tx => {
    // Serialize the first save as well as later revisions when no budget row exists yet.
    const locked = await tx.$queryRaw<{ id: number }[]>`SELECT "BusinessProfile_ID" AS id FROM "BusinessProfile"
      WHERE "BusinessProfile_ID" = ${businessProfileId} AND "User_ID" = ${userId} AND "BusinessProfile_ArchivedAt" IS NULL FOR UPDATE`;
    if (!locked.length) throw new ApiError(404, "Business profile not found");
    if (requestId) {
      const existing = await tx.budgetRevision.findUnique({
        where: { businessProfileId_month_requestId: { ...scope, requestId } }, select: { requestHash: true },
      });
      if (existing) {
        if (existing.requestHash !== requestHash) throw new ApiError(409, "This request was already used for a different budget.");
        return false;
      }
    }
    const budget = await loadBudget(tx, context, now);
    const target = month === now.month ? budget : budget.nextMonth;
    const behaviors = new Map(budget.categories.map(c => [c.categoryId, c.costBehavior]));
    if ([...edits.keys()].some(id => !behaviors.has(id))) throw new ApiError(404, "Category not found");
    if (expectedRevision !== undefined && expectedRevision !== target.revision) {
      throw new ApiError(409, "Your budget has changed. Refresh it before saving.");
    }
    if (plan) {
      const preview = buildBudgetPlan(budget, plan);
      if (!preview.feasible || preview.categories.length !== edits.size ||
        preview.categories.some(c => edits.get(c.categoryId) !== c.amount)) {
        throw new ApiError(409, "Your expenses or budget changed. Review the updated plan.");
      }
    }
    const snapshot = (apply: boolean) => target.categories.map(c => {
      const edited = apply && edits.has(c.categoryId);
      const amount = edited ? edits.get(c.categoryId) ?? null : c.budget;
      return {
        categoryId: c.categoryId, name: c.name, costBehavior: behaviors.get(c.categoryId)!,
        amount: amount ?? c.recommended,
        overridden: edited ? amount !== null : c.overridden,
      };
    });
    if (target.revision === 0 && target.categories.some(c => c.overridden)) {
      await tx.budgetRevision.create({ data: {
        ...scope, revision: 0, operation: "capture", lines: { createMany: { data: snapshot(false) } },
      } });
    }

    // The override store contains only owner-edited amounts. Resetting a category
    // removes its override but retains that month's recommendation in the revision.
    await tx.categoryBudget.deleteMany({ where: { ...scope, categoryId: { in: [...edits.keys()] } } });
    const replacements = categories.flatMap(c => c.amount === null ? [] : [
      { ...scope, categoryId: c.categoryId, amount: c.amount },
    ]);
    if (replacements.length) await tx.categoryBudget.createMany({ data: replacements });
    await tx.budgetRevision.create({ data: {
      ...scope, revision: target.revision + 1, operation, requestId, requestHash,
      lines: { createMany: { data: snapshot(true) } },
    } });
    return true;
  }, { timeout: 10000, maxWait: 10000 }); // the save runs the full budget read, which getBudget allows 10 s
  if (changed && month === now.month) await evaluateBudgetAlerts(userId, businessProfileId);
}
