type SpendingInstallmentQuote = {
  downPayment: number;
  paymentAmount: number;
  paymentCount: number;
  firstDueDate: string;
  upfrontFee: number;
};

type SpendingPaymentPlanMonth = {
  month: string;
  openingFunds: number;
  scheduledBills: number;
  purchasePayments: number;
  expectedInflow: number;
  closingFunds: number;
  lowestFunds: number;
};

type SpendingPaymentPlanScenario = {
  kind: "cash" | "installments" | "later";
  budgetPreview?: PaymentBudgetPreview | null;
  /** True for a term split with no lender quote: uses the example or entered flat monthly rate. */
  estimated: boolean;
  totalCost: number;
  dueToday: number;
  /** Cash left right after paying what is due today, before any bills. */
  fundsAfterDueToday: number;
  additionalCost: number;
  lowestFunds: number;
  firstShortfall: { date: string; amount: number } | null;
  firstBelowReserve: { date: string; amount: number } | null;
  payments: { date: string; amount: number }[];
  months: SpendingPaymentPlanMonth[];
  /** Cash after each day something changed, starting with today's recorded cash. */
  timeline: { date: string; funds: number }[];
};

export interface PaymentBudgetPreview {
  dueThisMonth: number;
  dueLater: number;
  before: number;
  after: number;
  dailyBefore: number | null;
  dailyAfter: number | null;
  dayBasis: "operating" | "calendar";
  billCoverage: "included" | "disabled" | "review" | "unavailable";
  category: { name: string; before: number | null; after: number | null } | null;
}

export type InterestPeriod = "monthly" | "yearly";

export function installmentRateInput(draft: string, period: InterestPeriod) {
  const yearly = period === "yearly";
  const max = yearly ? 120 : 10;
  const text = draft.trim() || "0";
  const rate = Number(text);
  if (!/^\d+(?:\.\d{1,2})?$/.test(text) || rate > max) {
    return { rates: null, error: `Enter a rate from 0 to ${max}%, with up to two decimal places.` };
  }
  const equivalent = yearly ? rate / 12 : rate * 12;
  const approximate = yearly && Math.round(rate * 100) % 3 !== 0;
  const hint = `${rate === 3 ? "3% is an example. " : ""}${approximate ? "About " : ""}${Number(equivalent.toFixed(4))}% ${yearly ? "monthly" : "yearly"} at a flat rate on the original price.`;
  return { rates: yearly ? { annualRate: rate } : { monthlyRate: rate }, hint };
}

export interface SpendingPaymentPlanInput {
  includeInstallmentOptions?: boolean;
  businessProfileId: number;
  categoryId?: number;
  purchaseAmount: number;
  installment?: SpendingInstallmentQuote;
  /** Instead of a quote: equal monthly parts of the price, as an estimate. */
  installmentTerm?: InstallmentTerm;
  /** Flat monthly interest on a term estimate, in percent of the price. */
  monthlyRate?: number;
  /** Send the original yearly quote instead of a rounded monthly rate. */
  annualRate?: number;
  laterDate?: string;
  monthlyInflow?: number;
  /** Cash in every 7 days, e.g. the accepted suggestion from recorded sales. */
  weeklyInflow?: number;
  minimumReserve?: number;
}

export interface InstallmentOption {
  term: InstallmentTerm;
  firstDue: string;
  lastDue: string;
  monthlyPayment: number;
  lastPayment: number;
  totalCost: number;
  interest: number;
  lowestFunds: number;
  firstShortfall: { date: string; amount: number } | null;
  firstBelowReserve: { date: string; amount: number } | null;
}

export type InstallmentComparison = Omit<SpendingPaymentPlanComparison, "recommendation">;

export interface SpendingPaymentPlanComparison {
  installmentOptions?: InstallmentOption[];
  asOfDate: string;
  /** The last day the projection covers. */
  projectedThrough: string;
  startingFunds: number;
  monthlyInflow: number | null;
  weeklyInflow: number | null;
  monthlyRate: number;
  minimumReserve: number;
  recommendation: SpendingRecommendation;
  /** First day paying in full avoids the shortfall, given the expected inflow. Null without inflow. */
  suggestedLaterDate: string | null;
  scheduledBillCount: number;
  recurringBillsIncluded: boolean;
  /** Up to 20 bills in date order, named so a shortfall can say which bill causes it. */
  upcomingBills: { date: string; amount: number; label: string }[];
  /** Cash over the same days if nothing is bought. */
  baseline: { date: string; funds: number }[];
  scenarios: SpendingPaymentPlanScenario[];
}

/** A cautious weekly inflow from the last 8 weeks of records, for the owner to accept or edit. */
export type InflowSuggestion = {
  from: string;
  to: string;
  weeks: number;
  weeksWithRecords: number;
} & (
  | { available: true; averageWeekly: number; suggestedWeekly: number }
  | { available: false; reason: "limited_history" }
  | { available: false; reason: "no_net_inflow"; averageWeekly: number }
);

export type InstallmentTerm = 1 | 3 | 6 | 9 | 12 | 18 | 24;

/** A way of paying that makes cash run short, or dip under the reserve, sooner than the bills alone would. */
type SpendingProblem = { kind: "shortfall" | "reserve"; date: string; amount: number };

/** The answer to "what should I do?", worked out from the same projection. */
export type SpendingRecommendation = {
  payToday: SpendingProblem | null;
  shorterTerm: (SpendingProblem & { term: number }) | null;
  billsAloneShort: { date: string; amount: number } | null;
} & (
  | { kind: "cash" }
  | { kind: "installments"; term: number; monthlyPayment: number; totalInterest: number }
  | { kind: "later"; date: string }
  | { kind: "none" }
);

/**
 * The server's term estimate, worked out ahead so every term button can show its
 * monthly payment: equal parts of the price in whole centavos (leftover on the
 * last), plus flat interest of price × monthly rate on each payment. Mirrors
 * termEstimate in backend/src/lib/paymentPlanComparison.ts; the figures shown
 * once a term is picked still come from the server.
 */
export function termPreview(price: number, term: number, monthlyRate: number) {
  const centavos = Math.round(price * 100);
  const interest = Math.floor((centavos * Math.round(monthlyRate * 100) + 5_000) / 10_000);
  return { monthly: (Math.floor(centavos / term) + interest) / 100, totalInterest: (interest * term) / 100 };
}

/** One name per way to pay, used on the cards, the charts and the tables alike. */
export const PLAN_TITLES: Record<SpendingPaymentPlanScenario["kind"], string> = { cash: "Pay today", installments: "Pay monthly", later: "Pay later" };

/** Days since 1970 for a calendar date, so dates can be placed on a chart. */
export const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / 86_400_000;

/** A step line: cash holds level between changes, then moves on the day. */
export function stepPath(points: { date: string; funds: number }[], x: (date: string) => number, y: (funds: number) => number, width: number) {
  return points.reduce((path, point, index) => index === 0
    ? `M${x(point.date).toFixed(1)},${y(point.funds).toFixed(1)}`
    : `${path} H${x(point.date).toFixed(1)} V${y(point.funds).toFixed(1)}`, "") + ` H${width}`;
}
