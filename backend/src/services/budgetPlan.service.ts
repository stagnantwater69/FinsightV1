import { z } from "zod";
import { ApiError } from "../lib/apiError";
import { MAX_MONEY_AMOUNT, moneyAmountSchema, nonnegativeMoneyAmountSchema } from "../lib/money";
import type { BudgetResult } from "./budget.service";

const id = z.number().int().positive().max(2147483647);
export const budgetPlanSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("maintain") }).strict(),
  z.object({ kind: z.literal("reduce"), percent: moneyAmountSchema.max(100) }).strict(),
  z.object({ kind: z.literal("cap"), amount: nonnegativeMoneyAmountSchema }).strict(),
  z.object({ kind: z.literal("reserve"), amount: moneyAmountSchema }).strict(),
  z.object({ kind: z.literal("transfer"), fromCategoryId: id, toCategoryId: id, amount: moneyAmountSchema }).strict(),
]);
export type BudgetPlanIntent = z.infer<typeof budgetPlanSchema>;

interface PlanInput extends Pick<BudgetResult, "categories" | "total"> {
  availability?: {
    status: string;
    protectedByCategory: { categoryId: number; amount: number }[];
  } | null;
}

const cents = (amount: number) => Math.round(amount * 100);
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

function allocation(categoryId: number, value: number) {
  if (value < 0 || value > cents(MAX_MONEY_AMOUNT) || !Number.isSafeInteger(value)) {
    throw new ApiError(400, "The allocation exceeds the category limit.");
  }
  return { categoryId, amount: value / 100 };
}

export function suggestBudgetTransfer({ categories, availability }: PlanInput) {
  if (availability?.status !== "ready") return null;
  const holds = new Map(availability.protectedByCategory.map(c => [c.categoryId, cents(c.amount)]));
  const flexible = categories.filter(c => c.costBehavior === "VARIABLE" && c.budget > 0).map(c => {
    const committed = cents(c.spent) + (holds.get(c.categoryId) ?? 0);
    const balance = cents(c.budget) - Math.max(committed, cents(c.projected));
    return { categoryId: c.categoryId, balance, status: c.status };
  }).sort((a, b) => a.balance - b.balance || a.categoryId - b.categoryId);
  const to = flexible.find(c => c.status === "over" || c.status === "at_risk");
  const from = flexible.at(-1);
  if (!from || !to || from.balance <= 0 || to.balance >= 0) return null;
  return { fromCategoryId: from.categoryId, toCategoryId: to.categoryId, amount: Math.min(from.balance, -to.balance) / 100 };
}

export function buildBudgetPlan(budget: PlanInput, plan: BudgetPlanIntent) {
  const availability = budget.availability;
  if (availability && ["review", "unavailable"].includes(availability.status)) {
    throw new ApiError(409, "Check upcoming bills before adjusting your budget.");
  }
  const protectedFunds = new Map(availability?.protectedByCategory.map(c => [c.categoryId, cents(c.amount)]));
  const rows = budget.categories.map(c => {
    const flexible = c.costBehavior === "VARIABLE";
    const current = cents(c.budget);
    const floor = Math.max(flexible ? 0 : current, cents(c.spent) + (protectedFunds.get(c.categoryId) ?? 0));
    return { id: c.categoryId, current, floor, flexible, weight: flexible ? Math.max(0, cents(c.recommended) - floor) : 0 };
  }).sort((a, b) => a.id - b.id);
  const minimum = sum(rows.map(r => r.floor));
  if (plan.kind === "transfer") {
    const from = rows.find(r => r.id === plan.fromCategoryId);
    const to = rows.find(r => r.id === plan.toCategoryId);
    if (!from || !to) throw new ApiError(404, "Category not found");
    if (from === to) throw new ApiError(400, "Choose two different categories.");
    const amount = cents(plan.amount);
    if (!from.flexible || from.current - amount < from.floor) {
      throw new ApiError(400, "Only unused everyday funds can be transferred. Leave enough for bills.");
    }
    const categories = [allocation(from.id, from.current - amount), allocation(to.id, to.current + amount)]
      .sort((a, b) => a.categoryId - b.categoryId);
    return { categories, feasible: true, minimum: minimum / 100, total: budget.total.budget };
  }

  const baseline = cents(budget.total.recommended);
  let target = baseline;
  if (plan.kind === "cap") target = cents(plan.amount);
  if (plan.kind === "reserve") {
    if (cents(plan.amount) > baseline) throw new ApiError(400, "Set aside no more than the suggested total.");
    target -= cents(plan.amount);
  }
  if (plan.kind === "reduce") {
    target = Number((BigInt(baseline) * BigInt(10000 - cents(plan.percent)) + 5000n) / 10000n);
  }
  const spare = target - minimum;
  const flexible = rows.filter(row => row.flexible);
  const summary = { minimum: minimum / 100, total: target / 100 };
  if (spare < 0 || !rows.length || (spare > 0 && !flexible.length)) {
    return { ...summary, feasible: false, categories: [] };
  }

  // Use equal shares for a new business without flexible spending history.
  if (!flexible.some(row => row.weight)) for (const row of flexible) row.weight = 1;
  const weights = BigInt(sum(flexible.map(r => r.weight)));
  const shares = flexible.map(row => {
    const numerator = BigInt(row.weight) * BigInt(spare);
    return { row, amount: Number(numerator / weights), remainder: numerator % weights };
  });
  // Largest remainders receive the leftover centavos, breaking ties by category ID.
  shares.sort((a, b) => Number(b.remainder - a.remainder) || a.row.id - b.row.id);
  const remainder = spare - sum(shares.map(s => s.amount));
  shares.forEach(({ row, amount }, index) => { row.floor += amount + (index < remainder ? 1 : 0); });
  return { ...summary, feasible: true, categories: rows.map(row => allocation(row.id, row.floor)) };
}
