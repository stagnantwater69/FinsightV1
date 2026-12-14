// Budget Target: the calculation and the advice rules, with no database access
// so every rule can be unit tested. See plan/BUDGET-TARGET-PLAN-2026-12-13.md.
// budgetData.service.ts loads the inputs and saves owner overrides.

import { formatPhpAmount } from "../lib/money";
import type { BudgetAvailability } from "./budgetAvailability.service";

export type CostBehavior = "FIXED" | "VARIABLE" | "MIXED" | "UNCLASSIFIED";
export type BudgetStatus = "over" | "at_risk" | "on_track" | "no_budget";

export interface BudgetCategoryInput {
  id: number;
  name: string;
  costBehavior: CostBehavior;
}

export interface BudgetInput {
  /** Leave out the per-day cut; availabilityAdvice adds it once the operating calendar is known. */
  deferDailyAdvice?: boolean;
  /** YYYY-MM of the month being budgeted. */
  month: string;
  /** The business's own today, YYYY-MM-DD. */
  today: string;
  categories: BudgetCategoryInput[];
  /** Counted spend per category per finished month before `month`, newest months matter most. */
  pastExpenses: { month: string; categoryId: number; amount: number }[];
  /** Counted sales per finished month before `month`. */
  pastSales: { month: string; amount: number }[];
  /** Counted spend this month per category. */
  spent: { categoryId: number; amount: number }[];
  salesThisMonth: number;
  /** The largest single record this month per category, for the spike rule. */
  largestRecords: { categoryId: number; amount: number; date: string }[];
  /** Owner overrides for `month`. */
  overrides: { categoryId: number; amount: number }[];
  /** Owner overrides for the month after. */
  nextOverrides: { categoryId: number; amount: number }[];
}

export interface BudgetCategoryLine {
  categoryId: number;
  name: string;
  costBehavior: CostBehavior;
  recommended: number;
  budget: number;
  overridden: boolean;
  spent: number;
  remaining: number;
  projected: number;
  status: BudgetStatus;
}

export interface BudgetTotal {
  budget: number;
  recommended: number;
  spent: number;
  remaining: number;
  projected: number;
  status: BudgetStatus;
}

export interface NextMonthLine {
  categoryId: number;
  name: string;
  recommended: number;
  budget: number;
  overridden: boolean;
}

export type AdviceKind = "variable_over" | "variable_at_risk" | "fixed_over" | "spike" | "unbudgeted" | "above_sales" | "on_track";

export interface BudgetAdvice {
  kind: AdviceKind;
  message: string;
  categoryId: number | null;
  amount: number;
}

export interface BudgetBasis {
  /** The finished months the recommendation averages, newest first. */
  months: string[];
  avgSales: number;
  capped: boolean;
}

export interface BudgetResult {
  availability?: BudgetAvailability | null;
  month: string;
  asOf: string;
  daysElapsed: number;
  daysInMonth: number;
  basis: BudgetBasis;
  total: BudgetTotal;
  categories: BudgetCategoryLine[];
  nextMonth: {
    month: string;
    /** True while `month` is still running: its projected spend stands in for the real figure. */
    estimate: boolean;
    basis: BudgetBasis;
    total: number;
    categories: NextMonthLine[];
  };
  advice: BudgetAdvice[];
}

export const BASE_MONTHS = 3;
export const MAX_ADVICE = 4;
const SPIKE_SHARE = 0.4;
/** Sales this far above average explain part of a variable overspend. */
const SALES_UP_SHARE = 0.1;

const round2 = (n: number) => Math.round(n * 100) / 100;
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

export function addMonths(monthKey: string, delta: number): string {
  const [y, m] = monthKey.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1 + delta, 1)).toISOString().slice(0, 7);
}

function daysIn(monthKey: string): number {
  const [y, m] = monthKey.split("-").map(Number);
  return new Date(Date.UTC(y!, m!, 0)).getUTCDate();
}

/** Flexible categories are the ones the sales cap may scale down. */
function isFlexible(behavior: CostBehavior): boolean {
  return behavior === "VARIABLE";
}

export function peso(amount: number): string {
  return `₱${Math.round(amount).toLocaleString("en-US")}`;
}

function shortDate(dateKey: string): string {
  return new Date(`${dateKey}T00:00:00.000Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

/**
 * The 3-month average per category, capped so the total stays at or below the
 * average sales of the same months. Fixed and mixed categories keep their amount.
 */
export function recommend(
  categories: BudgetCategoryInput[],
  monthly: { month: string; categoryId: number; amount: number }[],
  monthlySales: Map<string, number>,
  baseMonths: string[],
): { perCategory: Map<number, number>; basis: BudgetBasis } {
  const perCategory = new Map<number, number>(categories.map((c) => [c.id, 0]));
  const n = baseMonths.length;
  if (n === 0) return { perCategory, basis: { months: [], avgSales: 0, capped: false } };
  const inBase = new Set(baseMonths);
  for (const row of monthly) {
    if (!inBase.has(row.month) || !perCategory.has(row.categoryId)) continue;
    perCategory.set(row.categoryId, perCategory.get(row.categoryId)! + row.amount / n);
  }
  const avgSales = round2(sum(baseMonths.map((m) => monthlySales.get(m) ?? 0)) / n);
  const total = sum([...perCategory.values()]);
  let capped = false;
  // No recorded sales means the owner doesn't track them, not that the business
  // earns nothing: a cap of 0 would wipe every flexible budget.
  if (avgSales > 0 && total > avgSales) {
    const flexible = categories.filter((c) => isFlexible(c.costBehavior));
    const flexTotal = sum(flexible.map((c) => perCategory.get(c.id)!));
    if (flexTotal > 0) {
      const factor = Math.max(0, (avgSales - (total - flexTotal)) / flexTotal);
      for (const c of flexible) perCategory.set(c.id, perCategory.get(c.id)! * factor);
      capped = true;
    }
  }
  for (const [id, amount] of perCategory) perCategory.set(id, round2(amount));
  return { perCategory, basis: { months: baseMonths, avgSales, capped } };
}

export function statusOf(budget: number, spent: number, projected: number, explicitlySet = false): BudgetStatus {
  if (!explicitlySet && budget === 0 && spent === 0) return "no_budget";
  if (spent > budget) return "over";
  if (projected > budget) return "at_risk";
  return "on_track";
}

export function computeBudget(input: BudgetInput): BudgetResult {
  const daysInMonth = daysIn(input.month);
  const currentMonth = input.today.slice(0, 7);
  const daysElapsed = input.month === currentMonth ? Number(input.today.slice(8, 10)) : daysInMonth;
  const daysLeft = daysInMonth - daysElapsed;

  const monthsWithSpend = [...new Set(input.pastExpenses.filter((r) => r.amount > 0).map((r) => r.month))]
    .filter((m) => m < input.month)
    .sort()
    .reverse();
  const baseMonths = monthsWithSpend.slice(0, BASE_MONTHS);
  const salesByMonth = new Map(input.pastSales.map((s) => [s.month, s.amount]));
  const { perCategory: recommended, basis } = recommend(input.categories, input.pastExpenses, salesByMonth, baseMonths);

  const spentBy = new Map(input.spent.map((s) => [s.categoryId, s.amount]));
  const overrideBy = new Map(input.overrides.map((o) => [o.categoryId, o.amount]));
  const largestBy = new Map(input.largestRecords.map((r) => [r.categoryId, r.amount]));

  const lines: BudgetCategoryLine[] = input.categories.map((c) => {
    const rec = recommended.get(c.id) ?? 0;
    const overridden = overrideBy.has(c.id);
    const budget = overridden ? overrideBy.get(c.id)! : rec;
    const spent = round2(spentBy.get(c.id) ?? 0);
    // Rent paid on the 1st is the whole month's rent, not a pace to extrapolate;
    // nor is a category whose whole spend so far is one payment (a monthly fee).
    const onePayment = spent > 0 && round2(largestBy.get(c.id) ?? 0) >= spent;
    const projected = round2(c.costBehavior === "FIXED" || onePayment ? Math.max(spent, budget) : (spent / daysElapsed) * daysInMonth);
    return {
      categoryId: c.id,
      name: c.name,
      costBehavior: c.costBehavior,
      recommended: rec,
      budget,
      overridden,
      spent,
      remaining: round2(budget - spent),
      projected,
      // Spending in a category with no history is new, not overspending: it
      // has no budget until the owner sets one (an owner's 0 still counts).
      status: !overridden && budget === 0 ? "no_budget" : statusOf(budget, spent, projected, overridden),
    };
  });
  lines.sort((a, b) => b.budget - a.budget || b.spent - a.spent || a.name.localeCompare(b.name));

  const totalBudget = round2(sum(lines.map((l) => l.budget)));
  const totalSpent = round2(sum(lines.map((l) => l.spent)));
  const totalProjected = round2(sum(lines.map((l) => l.projected)));
  const total: BudgetTotal = {
    budget: totalBudget,
    recommended: round2(sum(lines.map((l) => l.recommended))),
    spent: totalSpent,
    remaining: round2(totalBudget - totalSpent),
    projected: totalProjected,
    // Same rule as a line: no budget anywhere and nothing owner-set means "no budget", not "over".
    status: totalBudget === 0 && !lines.some(l => l.overridden)
      ? "no_budget"
      : statusOf(totalBudget, totalSpent, totalProjected, lines.some(l => l.overridden)),
  };

  // Next month: this month joins as the newest base month. Its overspend is not
  // carried forward, so one bad month doesn't raise the next target.
  const nextMonthKey = addMonths(input.month, 1);
  const thisMonthRows = lines.map((l) => ({
    month: input.month,
    categoryId: l.categoryId,
    amount: l.budget > 0 ? Math.min(l.projected, l.budget) : l.projected,
  }));
  const nextBase = [input.month, ...baseMonths].slice(0, BASE_MONTHS);
  const nextSales = new Map(salesByMonth);
  nextSales.set(input.month, (input.salesThisMonth / daysElapsed) * daysInMonth);
  const hasThisMonth = sum(thisMonthRows.map((r) => r.amount)) > 0;
  const next = recommend(
    input.categories,
    [...input.pastExpenses, ...thisMonthRows],
    nextSales,
    hasThisMonth ? nextBase : baseMonths.slice(0, BASE_MONTHS),
  );
  const nextOverrideBy = new Map(input.nextOverrides.map((o) => [o.categoryId, o.amount]));
  const nextLines: NextMonthLine[] = input.categories
    .map((c) => {
      const rec = next.perCategory.get(c.id) ?? 0;
      const overridden = nextOverrideBy.has(c.id);
      return { categoryId: c.id, name: c.name, recommended: rec, budget: overridden ? nextOverrideBy.get(c.id)! : rec, overridden };
    })
    .sort((a, b) => b.budget - a.budget || a.name.localeCompare(b.name));

  return {
    month: input.month,
    asOf: input.month === currentMonth ? input.today : `${input.month}-${String(daysInMonth).padStart(2, "0")}`,
    daysElapsed,
    daysInMonth,
    basis,
    total,
    categories: lines,
    nextMonth: {
      month: nextMonthKey,
      estimate: daysLeft > 0,
      basis: next.basis,
      total: round2(sum(nextLines.map((l) => l.budget))),
      categories: nextLines,
    },
    advice: buildAdvice({
      lines,
      total,
      daysLeft: input.deferDailyAdvice ? 0 : daysLeft,
      daysElapsed,
      salesThisMonth: input.salesThisMonth,
      projectedSales: daysElapsed >= 7 && daysLeft > 0 && input.salesThisMonth > 0
        ? round2(input.salesThisMonth / daysElapsed * daysInMonth) : null,
      salesPaceVsAverage: basis.avgSales > 0 && daysElapsed > 0
        ? (input.salesThisMonth / daysElapsed) * daysInMonth / basis.avgSales - 1
        : null,
      tracksSales: basis.avgSales > 0 || input.salesThisMonth > 0,
      largestRecords: input.largestRecords,
    }),
  };
}

interface AdviceInput {
  lines: BudgetCategoryLine[];
  total: BudgetTotal;
  daysLeft: number;
  daysElapsed: number;
  salesThisMonth: number;
  projectedSales?: number | null;
  /** Sales on pace for this month against the base months' average, as a fraction (0.2 = 20% above); null without sales history. */
  salesPaceVsAverage?: number | null;
  tracksSales: boolean;
  largestRecords: { categoryId: number; amount: number; date: string }[];
}

/** The per-day cut for an over or at-risk flexible line, or "" when cutting per day can't help. */
export function dailyCutAdvice(l: BudgetCategoryLine, daysElapsed: number, daysLeft: number): string {
  // Already over with no pace ahead (one payment): cutting per day can't undo it.
  if (daysLeft <= 0 || daysElapsed <= 0 || (l.status === "over" && l.projected <= l.spent)) return "";
  const dailyRate = l.spent / daysElapsed;
  const cut = Math.min(dailyRate, (l.projected - l.budget) / daysLeft);
  return cut >= dailyRate
    ? ` Hold off on it for the ${daysLeft} days left.`
    : ` Spend about ${peso(cut)}/day less on it for the ${daysLeft} days left.`;
}

/** Ranked by rule order, then by amount, at most MAX_ADVICE tips. */
export function buildAdvice(a: AdviceInput): BudgetAdvice[] {
  const tips: BudgetAdvice[] = [];
  const byAmount = (x: BudgetAdvice, y: BudgetAdvice) => y.amount - x.amount;

  // 1. Flexible spending over or heading over.
  const variable: BudgetAdvice[] = [];
  for (const l of a.lines) {
    if (!isFlexible(l.costBehavior) || (l.status !== "over" && l.status !== "at_risk")) continue;
    const over = l.status === "over";
    const amount = round2((over ? l.spent : l.projected) - l.budget);
    const vsAverage = l.recommended > 0
      ? ` (${Math.round((((over ? l.spent : l.projected) - l.recommended) / l.recommended) * 100)}% above your 3-month average)`
      : "";
    const head = over ? `${l.name} is ${peso(amount)} over budget${vsAverage}.` : `${l.name} is on pace to end ${peso(amount)} over budget${vsAverage}.`;
    let tail = "";
    // A variable cost rises with sales: say so before telling the owner to cut.
    const salesUp = a.salesPaceVsAverage ?? 0;
    if (salesUp >= SALES_UP_SHARE) {
      tail += ` Your sales are also on pace to be ${Math.round(salesUp * 100)}% above average, so some of this is expected.`;
    }
    tail += dailyCutAdvice(l, a.daysElapsed, a.daysLeft);
    variable.push({ kind: over ? "variable_over" : "variable_at_risk", message: head + tail, categoryId: l.categoryId, amount });
  }
  tips.push(...variable.sort(byAmount));

  // 2. A fixed bill above its usual amount.
  const fixed: BudgetAdvice[] = a.lines
    .filter((l) => l.costBehavior === "FIXED" && l.status === "over")
    .map((l) => {
      const amount = round2(l.spent - l.budget);
      return {
        kind: "fixed_over" as const,
        message: `${l.name} is ${peso(amount)} above your usual ${peso(l.budget)}. Check whether a bill was recorded twice or the rate went up.`,
        categoryId: l.categoryId,
        amount,
      };
    });
  tips.push(...fixed.sort(byAmount));

  // 3. One record behind most of an overspend.
  const largest = new Map(a.largestRecords.map((r) => [r.categoryId, r]));
  const spikes: BudgetAdvice[] = [];
  for (const l of a.lines) {
    const overspend = l.spent - l.budget;
    const record = largest.get(l.categoryId);
    if (l.status !== "over" || !record || record.amount <= overspend * SPIKE_SHARE) continue;
    spikes.push({
      kind: "spike",
      message: `One ${peso(record.amount)} ${l.name} purchase on ${shortDate(record.date)} caused most of this.`,
      categoryId: l.categoryId,
      amount: round2(record.amount),
    });
  }
  tips.push(...spikes.sort(byAmount));

  // 4. Spending in categories that have no budget yet.
  const unbudgeted = a.lines.filter((l) => l.status === "no_budget" && l.spent > 0).sort((x, y) => y.spent - x.spent);
  if (unbudgeted.length > 0) {
    const spent = round2(sum(unbudgeted.map((l) => l.spent)));
    const names = unbudgeted.length <= 3
      ? unbudgeted.map((l) => l.name).join(", ").replace(/, ([^,]*)$/, " and $1")
      : `${unbudgeted.slice(0, 2).map((l) => l.name).join(", ")} and ${unbudgeted.length - 2} more`;
    tips.push({
      kind: "unbudgeted",
      message: unbudgeted.length === 1
        ? `${peso(spent)} went to ${names}, which has no budget yet. Set one so FinSight can track it.`
        : `${peso(spent)} went to ${names}, which have no budget yet. Set one for each so FinSight can track them.`,
      categoryId: unbudgeted.length === 1 ? unbudgeted[0]!.categoryId : null,
      amount: spent,
    });
  }

  // 5. Spending above sales so far.
  if (a.tracksSales && a.total.spent > a.salesThisMonth) {
    tips.push({
      kind: "above_sales",
      message: `This month's spending (${peso(a.total.spent)}) is above your sales so far (${peso(a.salesThisMonth)}).`,
      categoryId: null,
      amount: round2(a.total.spent - a.salesThisMonth),
    });
  } else if (a.projectedSales != null && (a.salesPaceVsAverage ?? 0) < 0 && a.projectedSales < a.total.budget) {
    const gap = round2(a.total.budget - a.projectedSales);
    tips.push({
      kind: "above_sales",
      // Centavos on purpose: a small gap would otherwise read "₱0 below".
      message: `At the current pace, recorded sales could finish ${formatPhpAmount(gap)} below your monthly budget. Check for missing sales before adjusting spending.`,
      categoryId: null,
      amount: gap,
    });
  }

  // 6. Nothing to fix.
  if (tips.length === 0 && a.total.budget > 0 && a.lines.every((l) => l.status === "on_track" || (l.status === "no_budget" && l.spent === 0))) {
    tips.push({
      kind: "on_track",
      message: `You are within budget in every category. ${peso(a.total.remaining)} left to spend this month.`,
      categoryId: null,
      amount: a.total.remaining,
    });
  }

  return tips.slice(0, MAX_ADVICE);
}
