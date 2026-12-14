import { ApiError } from "../lib/apiError";
import type { projectPaymentPlans } from "../lib/paymentPlanComparison";
import type { BudgetCategoryLine, BudgetResult } from "./budget.service";
import { computeBudgetAvailability } from "./budgetAvailability.service";

type Scenario = ReturnType<typeof projectPaymentPlans>["scenarios"][number];

function subtract(amount: number, cost: number) {
  const cents = Math.round(amount * 100) - Math.round(cost * 100);
  if (!Number.isSafeInteger(cents) || Math.round(cents / 100 * 100) !== cents) {
    throw new ApiError(400, "Budget amounts are too large to compare to the nearest centavo");
  }
  return cents / 100;
}

export function paymentBudgetPreview(
  budget: BudgetResult,
  scenario: Scenario,
  categoryId?: number,
) {
  const line = budget.categories.find((item) => item.categoryId === categoryId);
  if (categoryId !== undefined && !line) throw new ApiError(404, "Category not found");
  const current = budget.availability;
  if (!current || !budget.categories.some((item) => item.overridden || item.budget > 0)) return null;

  // The cash projection already groups actual due dates, including fees and deposits, by business month.
  const dueThisMonth = scenario.months.find((row) => row.month === budget.month)?.purchasePayments ?? 0;
  const category = line ? {
    name: line.name,
    before: line.status === "no_budget" ? null : line.remaining,
    after: line.status === "no_budget" ? null : subtract(line.remaining, dueThisMonth),
  } : null;
  let dailyAfter = current.dailyAmount;
  if (dueThisMonth > 0 && dailyAfter !== null) {
    // An unassigned payment consumes flexibility without releasing any category's protected amounts.
    const unassigned: BudgetCategoryLine = {
      categoryId: 0, name: "", costBehavior: "VARIABLE", budget: 0, recommended: 0, overridden: false,
      spent: dueThisMonth, remaining: -dueThisMonth, projected: dueThisMonth, status: "no_budget",
    };
    const categories = line
      ? budget.categories.map((item) => item !== line ? item : {
        ...item, spent: subtract(item.spent, -dueThisMonth), remaining: subtract(item.remaining, dueThisMonth),
      })
      : [...budget.categories, unassigned];
    dailyAfter = computeBudgetAvailability(
      { asOf: budget.asOf, categories }, current.daysRemaining, current.dayBasis, current.bills, current.billCoverage,
    ).dailyAmount;
  }
  return {
    dueThisMonth,
    dueLater: subtract(scenario.totalCost, dueThisMonth),
    before: budget.total.remaining,
    after: subtract(budget.total.remaining, dueThisMonth),
    dailyBefore: current.dailyAmount,
    dailyAfter,
    dayBasis: current.dayBasis,
    billCoverage: current.billCoverage,
    category,
  };
}
