/**
 * Recovery Target formulas (team spec, "recovery target" Doc A):
 *   CM  = sales − variable costs          CMR = CM ÷ sales        CM% = CMR × 100
 *   BET = fixed costs ÷ CMR               remaining = max(0, BET − sales)
 *   progress = sales ÷ BET × 100          profit = sales − variable − fixed
 * Pure, so web, mobile and Ask FinSight all read the same numbers from the API.
 */

type ExpenseTotal = { count: number; amount: number };

export interface RecoveryMonthFigures {
  pending?: ExpenseTotal;
  undetermined?: ExpenseTotal;
  undeterminedCost?: ExpenseTotal;
  bulk?: boolean;
  uncertain?: boolean;
  month: string;
  sales: number;
  /** Supplies & sales costs. */
  variableCosts: number;
  /** Monthly bills already recorded. */
  fixedCosts: number;
}

export type RecoveryStatus =
  | "insufficient_data"
  | "no_positive_margin"
  | "needs_review"
  | "no_fixed_costs"
  | "below_target"
  | "reached"
  | "exceeded";

export interface RecoveryInput {
  current: RecoveryMonthFigures & { expectedBills: number };
  previous: RecoveryMonthFigures | null;
  pending: ExpenseTotal;
  excluded?: ExpenseTotal;
  dayOfMonth?: number;
  allowsZeroVariable?: boolean;
}

/** Unreviewed expenses this large a share of counted costs could move the target noticeably. */
export const REVIEW_SHARE = 0.1;

const money = (n: number) => Math.round(n * 100) / 100;
const cents = (n: number) => Math.round(n * 100);

export function breakEven(sales: number, variableCosts: number, fixedCosts: number) {
  const revenue = cents(sales);
  const contribution = revenue - cents(variableCosts);
  const ratio = revenue > 0 ? contribution / revenue : null;
  return {
    contributionMargin: contribution / 100,
    ratio,
    // A zero or negative margin has no achievable break-even; never divide into it.
    target: ratio !== null && ratio > 0 ? money(fixedCosts / ratio) : null,
  };
}

function significant(pending: ExpenseTotal | undefined, month: RecoveryMonthFigures, expectedBills = 0) {
  if (!pending?.amount) return false;
  const recorded = cents(month.variableCosts + month.fixedCosts);
  const surplus = cents(month.sales) - recorded - cents(expectedBills);
  return cents(pending.amount) >= REVIEW_SHARE * recorded || (surplus >= 0 && cents(pending.amount) >= surplus);
}

function reliable(month: RecoveryMonthFigures, allowsZeroVariable = false) {
  return month.sales > 0 && month.fixedCosts > 0 && (month.variableCosts > 0 || allowsZeroVariable)
    && !month.undetermined?.count && !month.undeterminedCost?.count && !month.bulk && !month.uncertain && !significant(month.pending, month);
}

export function computeRecovery({
  current, previous, pending, excluded = { count: 0, amount: 0 }, dayOfMonth, allowsZeroVariable = false,
}: RecoveryInput) {
  const fixedCosts = money(current.fixedCosts + current.expectedBills);
  const own = breakEven(current.sales, current.variableCosts, fixedCosts);
  const reviewSignificant = significant(pending, current, current.expectedBills);
  const missingVariable = current.sales > 0 && !current.variableCosts && (!allowsZeroVariable || !!previous?.variableCosts);
  const reviewReasons: string[] = [];
  if (current.undetermined?.count) reviewReasons.push("Choose categories for unresolved expenses before relying on this target.");
  if (current.undeterminedCost?.count) reviewReasons.push("Choose Fixed or Variable for expenses with an undetermined cost type.");
  if (missingVariable) reviewReasons.push("Check supplies and sales costs. None are recorded for this month.");
  if (reviewSignificant) reviewReasons.push("Review pending expenses that could change this month's target.");
  if (current.uncertain) reviewReasons.push("Check the category or payment details of expenses that may affect monthly costs.");
  if (current.bulk) reviewReasons.push("Check whether this month's stock purchases cover several months. The full cost is included.");

  // A prior margin is a planning estimate only, before the first sale in the first week.
  const prior = dayOfMonth && dayOfMonth <= 7 && !current.sales && fixedCosts > 0 && !reviewReasons.length
    && previous && reliable(previous) && !previous.pending?.count && previous.sales > previous.variableCosts
    ? previous : null;
  const ratio = prior ? breakEven(prior.sales, prior.variableCosts, fixedCosts).ratio : missingVariable ? null : own.ratio;
  const target = prior && ratio ? money(fixedCosts / ratio) : missingVariable ? null : own.target;
  if (prior) reviewReasons.push("This estimate uses last month's margin until you record sales this week.");

  let status: RecoveryStatus;
  if (current.undetermined?.count || current.undeterminedCost?.count) status = "needs_review";
  else if (own.ratio !== null && own.ratio <= 0) status = "no_positive_margin";
  else if (reviewReasons.length) status = "needs_review";
  else if (target === null) status = "insufficient_data";
  else if (cents(fixedCosts) === 0) status = "no_fixed_costs";
  else if (cents(current.sales) < cents(target)) status = "below_target";
  else status = cents(current.sales) === cents(target) ? "reached" : "exceeded";

  const comparable = status === "needs_review" || !target ? null : target;
  const progress = comparable ? Math.round((current.sales / comparable) * 1000) / 10 : null;
  return {
    status,
    reviewReasons,
    undeterminedCost: { count: current.undeterminedCost?.count ?? 0, amount: money(current.undeterminedCost?.amount ?? 0) },
    undetermined: { count: current.undetermined?.count ?? 0, amount: money(current.undetermined?.amount ?? 0) },
    excluded: { count: excluded.count, amount: money(excluded.amount) },
    target,
    sales: money(current.sales),
    progress: status === "below_target" && progress !== null ? Math.min(99.9, progress) : progress,
    remaining: comparable ? money(Math.max(0, comparable - current.sales)) : null,
    salesAboveTarget: comparable ? money(Math.max(0, current.sales - comparable)) : null,
    estimatedProfit: (cents(own.contributionMargin) - cents(fixedCosts)) / 100,
    contributionMargin: own.contributionMargin,
    marginRatio: ratio,
    marginPercent: ratio === null ? null : Math.round(ratio * 1000) / 10,
    marginBasis: prior ? ("previous_month" as const) : ("this_month" as const),
    marginBasisMonth: prior ? prior.month : current.month,
    marginWarning: own.ratio === null || own.ratio > 0 ? null : own.ratio === 0 ? ("zero" as const) : ("negative" as const),
    costs: {
      fixed: fixedCosts,
      recordedFixed: money(current.fixedCosts),
      expectedBills: money(current.expectedBills),
      variable: money(current.variableCosts),
      total: money(fixedCosts + current.variableCosts),
    },
    pending: { count: pending.count, amount: money(pending.amount), significant: reviewSignificant },
  };
}

export type RecoverySummary = ReturnType<typeof computeRecovery>;

export function salesTargetFigures(
  recovery: RecoverySummary,
  desiredProfit: number | null,
  calendar: Map<string, boolean> | null,
  monthlyDays: number,
  daysInMonth: number,
) {
  const days = calendar ? [...calendar.values()].filter(Boolean).length : monthlyDays;
  const operatingDays = Number.isInteger(days) && days > 0 && days <= daysInMonth ? days : null;
  const dayBasis = !operatingDays ? "unavailable" : calendar ? "schedule" : "estimate";
  const ratio = recovery.marginRatio;
  const targetCents = desiredProfit === 0 && recovery.target !== null
    ? cents(recovery.target)
    : desiredProfit !== null && ratio !== null && ratio > 0
      ? Math.round((cents(recovery.costs.fixed) + cents(desiredProfit)) / ratio) : null;
  const monthly = targetCents !== null && Number.isSafeInteger(targetCents) ? targetCents / 100 : null;
  return {
    desiredProfit, monthly, operatingDays, dayBasis, marginRatio: ratio,
    daily: monthly !== null && targetCents !== null && operatingDays ? Math.round(targetCents / operatingDays) / 100 : null,
    provisional: recovery.status === "needs_review" || recovery.pending.count > 0 || recovery.marginBasis === "previous_month",
  };
}

export type RecoveryHistoryStatus = "in_progress" | "needs_review" | "reached" | "below_target" | "no_data" | "no_sales" | "no_positive_margin";

/** A finished month uses only its own records: no fallback margin, no expected bills. */
export function recoveryHistoryRow(figures: RecoveryMonthFigures, inProgress: boolean, allowsZeroVariable = false) {
  const { ratio, target } = breakEven(figures.sales, figures.variableCosts, figures.fixedCosts);
  let status: RecoveryHistoryStatus;
  if (inProgress) status = "in_progress";
  else if (figures.undetermined?.count || figures.undeterminedCost?.count || significant(figures.pending, figures)) status = "needs_review";
  else if (figures.sales === 0 && figures.variableCosts === 0 && figures.fixedCosts === 0) status = "no_data";
  else if (ratio === null) status = "no_sales";
  else if (target === null) status = "no_positive_margin";
  else if (!reliable(figures, allowsZeroVariable)) status = "needs_review";
  else status = cents(figures.sales) >= cents(target) ? "reached" : "below_target";
  return { month: figures.month, sales: money(figures.sales), target: status === "needs_review" ? null : target, status };
}

const pesos = (n: number) => `₱${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const perPeso = (ratio: number) => `₱${ratio.toFixed(2)}`;

export interface RecoveryInsight {
  kind: "needs_review" | "margin_change" | "bills_up" | "possible_bulk" | "what_if";
  title: string;
  message: string;
}

/**
 * Up to three plain observations from the numbers above. They explain; they never
 * tell the owner what to cut (owner decision 2026-12-15, plan §5 restrictions).
 */
export function recoveryInsights(
  summary: RecoverySummary, current: RecoveryMonthFigures, previous: RecoveryMonthFigures | null,
): RecoveryInsight[] {
  const out: RecoveryInsight[] = [];
  if (summary.pending.significant) {
    out.push({
      kind: "needs_review", title: "Expenses waiting for review",
      message: `${summary.pending.count} expense${summary.pending.count === 1 ? "" : "s"} (${pesos(summary.pending.amount)}) still need review and are not counted in your target yet.`,
    });
  }
  if (summary.reviewReasons.length || (previous && !reliable(previous))) return out;
  const now = summary.marginRatio;
  const before = previous ? breakEven(previous.sales, previous.variableCosts, previous.fixedCosts).ratio : null;
  if (now !== null && before !== null && now > 0 && before > 0 && Math.abs(now - before) >= 0.01) {
    out.push({
      kind: "margin_change", title: now > before ? "You keep more of each sale" : "You keep less of each sale",
      message: `This month about ${perPeso(now)} of every ₱1 in sales is left for your monthly bills, compared with ${perPeso(before)} last month.`,
    });
  }
  if (previous && previous.fixedCosts > 0 && current.fixedCosts > previous.fixedCosts) {
    out.push({
      kind: "bills_up", title: "Monthly bills went up",
      message: `Monthly bills recorded so far are ${pesos(current.fixedCosts - previous.fixedCosts)} higher than all of last month, which raises your target.`,
    });
  }
  if (previous && previous.variableCosts > 0 && current.variableCosts > 2 * previous.variableCosts) {
    out.push({
      kind: "possible_bulk", title: "Possible bulk purchase",
      message: "Supplies & sales costs are more than double last month's. If some of these supplies will last several months, this month's target will look higher than usual.",
    });
  }
  if (summary.target && summary.marginRatio && summary.costs.fixed > 0) {
    out.push({
      kind: "what_if", title: "How bills move your target",
      message: `Each ₱1,000 change in monthly bills moves your target by about ${pesos(Math.round(100000 / summary.marginRatio) / 100)}.`,
    });
  }
  return out.slice(0, 3);
}
