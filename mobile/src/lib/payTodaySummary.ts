import { formatMoney } from "./money";
import type { InflowSuggestion, SpendingPaymentPlanComparison } from "./spendingImpactPlans";

type FormatDate = (date: string) => string;

function bills(count: number) {
  return `${count} scheduled ${count === 1 ? "bill" : "bills"}`;
}

/**
 * One sentence that answers "what happens if I pay today?" from the server's
 * numbers. Every amount is one the server returned; nothing is added up here.
 */
export function payTodaySummary(comparison: SpendingPaymentPlanComparison, formatDate: FormatDate): string | null {
  const cash = comparison.scenarios.find((scenario) => scenario.kind === "cash");
  if (!cash) return null;
  const left = cash.fundsAfterDueToday;
  if (left < 0) {
    return `Paying today needs ${formatMoney(-left)} more than the ${formatMoney(comparison.startingFunds)} you have recorded.`;
  }
  const opening = `Paying today leaves ${formatMoney(left)}`;
  const short = cash.firstShortfall;
  if (short) {
    const due = comparison.upcomingBills.filter((bill) => bill.date === short.date);
    const cause = due.length === 0 ? ""
      : due.length === 1 ? `, when ${due[0]!.label} (${formatMoney(due[0]!.amount)}) is due`
        : `, when ${due[0]!.label} and ${due.length - 1} more ${due.length === 2 ? "bill is" : "bills are"} due`;
    return `${opening}, but you would be ${formatMoney(short.amount)} short on ${formatDate(short.date)}${cause}.`;
  }
  const reserve = cash.firstBelowReserve;
  if (reserve && comparison.minimumReserve > 0) {
    return `${opening}. It stays above zero but drops ${formatMoney(reserve.amount)} below your ${formatMoney(comparison.minimumReserve)} reserve on ${formatDate(reserve.date)}.`;
  }
  if (comparison.scheduledBillCount > 0) {
    return `${opening}. After ${bills(comparison.scheduledBillCount)}, your cash stays at ${formatMoney(cash.lowestFunds)} or more through ${formatDate(comparison.projectedThrough)}.`;
  }
  return `${opening}. No scheduled bills are due through ${formatDate(comparison.projectedThrough)}.`;
}

/** What the projection counted, so the owner knows what it leaves out. */
export function projectionBasis(comparison: SpendingPaymentPlanComparison): string {
  const counted = comparison.recurringBillsIncluded
    ? `Uses your recorded cash of ${formatMoney(comparison.startingFunds)} and ${bills(comparison.scheduledBillCount)}.`
    : `Uses your recorded cash of ${formatMoney(comparison.startingFunds)}. Scheduled bills are not included.`;
  const inflow = comparison.weeklyInflow !== null
    ? `Counts ${formatMoney(comparison.weeklyInflow)} coming in each week.`
    : comparison.monthlyInflow !== null
      ? `Adds ${formatMoney(comparison.monthlyInflow)} expected inflow at each month end.`
      : "Future sales are not counted.";
  return `${counted} ${inflow}`;
}

/**
 * What an installment plan costs next to paying today. A term estimate has no
 * fees or interest in it, so it says so instead of claiming no extra cost.
 */
export function installmentNote(scenario: SpendingPaymentPlanComparison["scenarios"][number]): string | null {
  if (scenario.kind !== "installments") return null;
  if (scenario.estimated) {
    const monthly = scenario.payments[0]?.amount ?? 0;
    return `About ${formatMoney(monthly)} a month for ${months(scenario.payments.length)}, ${scenario.additionalCost > 0 ? `${formatMoney(scenario.additionalCost)} in interest` : "no interest counted"}. An estimate: the lender's quote may differ.`;
  }
  if (scenario.additionalCost > 0) return `Costs ${formatMoney(scenario.additionalCost)} more than paying today.`;
  if (scenario.additionalCost < 0) return `Costs ${formatMoney(-scenario.additionalCost)} less than paying today.`;
  return "Costs the same as paying today.";
}

/** How the suggested weekly inflow was worked out, or why there is none. */
export function inflowSuggestionText(suggestion: InflowSuggestion): string {
  if (suggestion.available) {
    return `Your recorded sales, less day-to-day spending, averaged ${formatMoney(suggestion.averageWeekly)} a week over the last ${suggestion.weeks} weeks. A low week was about ${formatMoney(suggestion.suggestedWeekly)}, so that is the suggestion.`;
  }
  if (suggestion.reason === "no_net_inflow") {
    return `Over the last ${suggestion.weeks} weeks, day-to-day spending used up what sales brought in, so no weekly inflow is suggested.`;
  }
  return `Only ${suggestion.weeksWithRecords} of the last ${suggestion.weeks} weeks have records, too few to estimate future sales. If you know what will come in, add it under Adjust payment details.`;
}

/** When waiting helps: only offered with expected inflow, and only while that inflow is an estimate. */
export function laterDateText(comparison: SpendingPaymentPlanComparison, formatDate: FormatDate): string | null {
  if (!comparison.suggestedLaterDate) return null;
  return `Waiting until ${formatDate(comparison.suggestedLaterDate)} avoids the shortfall, if the expected inflow comes in.`;
}

function months(count: number) {
  return count === 1 ? "1 month" : `${count} months`;
}

function problemText(problem: { kind: "shortfall" | "reserve"; date: string; amount: number }, formatDate: FormatDate) {
  return problem.kind === "shortfall"
    ? `you would be ${formatMoney(problem.amount)} short on ${formatDate(problem.date)}`
    : `your cash would drop ${formatMoney(problem.amount)} below your reserve on ${formatDate(problem.date)}`;
}

/**
 * "What should I do?" as a heading, one sentence, and the reasons the other
 * ways lose. Every figure comes from the server's recommendation.
 */
export function recommendationText(comparison: SpendingPaymentPlanComparison, formatDate: FormatDate) {
  const rec = comparison.recommendation;
  // When the bills alone already run short, no way to pay keeps the cash clear:
  // the advice can only promise that the purchase does not bring the shortfall sooner.
  const short = rec.billsAloneShort;
  const billsFirst = short !== null && rec.kind !== "none";
  const clear = billsFirst ? "from running short any sooner"
    : comparison.minimumReserve > 0 ? "above your reserve" : "above zero";
  const reasons: string[] = [];
  if (rec.payToday) reasons.push(`Paying today: ${problemText(rec.payToday, formatDate)}.`);
  if (rec.shorterTerm && rec.kind !== "none") reasons.push(`Over ${months(rec.shorterTerm.term)}: ${problemText(rec.shorterTerm, formatDate)}.`);
  if (short && !billsFirst) {
    reasons.push(`Your scheduled bills alone run ${formatMoney(short.amount)} short on ${formatDate(short.date)}, before counting any sales.`);
  }

  if (billsFirst && rec.kind === "cash") {
    return {
      title: "Your bills come first",
      body: `Your scheduled bills alone run ${formatMoney(short.amount)} short on ${formatDate(short.date)}, with or without this purchase. Buying it today does not bring that sooner, but it leaves less to cover them.`,
      reasons,
      billsFirst,
    };
  }
  if (rec.kind === "cash") {
    return { title: "Pay today", body: `Paying in full now keeps your cash ${clear} for the next 60 days.`, reasons, billsFirst };
  }
  if (rec.kind === "installments") {
    const cost = rec.totalInterest > 0
      ? `with ${formatMoney(rec.totalInterest)} in interest at ${comparison.monthlyRate}% a month`
      : "with no interest counted";
    return {
      title: `Pay over ${months(rec.term)}`,
      body: `About ${formatMoney(rec.monthlyPayment)} a month, ${cost}. It is the shortest plan that keeps your cash ${clear}.`,
      reasons,
      billsFirst,
    };
  }
  if (rec.kind === "later") {
    return { title: `Wait until ${formatDate(rec.date)}`, body: `Paying in full then keeps your cash ${clear}, if the expected inflow comes in.`, reasons, billsFirst };
  }
  const longest = rec.shorterTerm ? `Even over ${months(rec.shorterTerm.term)}, ${problemText(rec.shorterTerm, formatDate)}. ` : "";
  return { title: "Not yet", body: `${longest}Try a smaller amount, or count the sales you expect.`, reasons, billsFirst };
}
