import { formatPhpAmount as peso } from "../lib/money";
import { breakEven, type RecoverySummary } from "../lib/recoveryTarget";
import type { getExpenseBehaviorForOwnedBusiness } from "./insights.service";
import type { getRecoveryTarget } from "./recoveryTarget.service";

export type Evidence = { finding: string; scenario?: string };
type Expense = Awaited<ReturnType<typeof getExpenseBehaviorForOwnedBusiness>>;
type Recovery = Awaited<ReturnType<typeof getRecoveryTarget>>;

const dayLabel = (date: string) => new Date(date).toLocaleDateString("en-PH", {
  month: "short", day: "numeric", year: "numeric", timeZone: "UTC",
});
const cents = (amount: number) => Math.round(amount * 100);

export function entryPattern(
  row: Pick<Expense["categoryTrends"][number], "previous" | "current" | "categoryName" | "recordCount">,
  before: number,
): Evidence | null {
  const { previous, current, categoryName, recordCount: now } = row;
  if (before < 2 || now < 2 || previous <= 0 || current <= 0) return null;
  const oldMean = Math.round(cents(previous) / before);
  const newMean = Math.round(cents(current) / now);
  if (before === now && oldMean === newMean) return null;
  const count = before === now ? `stayed at ${now}` : `went from ${before} to ${now}`;
  const average = oldMean === newMean ? `stayed at ${peso(newMean / 100)}`
    : `${newMean > oldMean ? "rose" : "fell"} from ${peso(oldMean / 100)} to ${peso(newMean / 100)}`;
  const finding = `${categoryName} entries ${count}. The average per entry ${average}.`;
  const scaled = cents(previous) * now;
  if (now === before || oldMean === newMean || !Number.isSafeInteger(scaled)) return { finding };
  const atOldAverage = Math.round(scaled / before);
  return { finding, scenario: `At the earlier average, these ${now} entries would total about ${peso(atOldAverage / 100)}.` };
}

export function expenseEvidence(data: Expense) {
  const { categoryTrends, totals, previousCounts, dailyBucket, dailyTotals } = data;
  const support: Record<string, Evidence> = {};
  const comparable = data.period.previous && totals.previous > 0;
  const categories = [...categoryTrends].filter(row => row.recordCount > 0)
    .sort((a, b) => comparable ? Math.abs(b.change) - Math.abs(a.change) : b.current - a.current).slice(0, 4);
  const hit = data.unusualExpenses[0];
  if (hit) {
    const date = dayLabel(hit.date.toISOString());
    support.unusual = {
      finding: `The ${hit.categoryName} entry on ${date} was ${peso(hit.amount)}. Other entries checked in this category averaged ${peso(hit.categoryMean)}.`,
    };
  }
  for (const row of categories) {
    const pattern = comparable && entryPattern(row, previousCounts?.get(row.categoryId) ?? 0);
    if (pattern) support["pattern" + row.categoryId] = pattern;
    else if (comparable && row.previous === 0) {
      support["new" + row.categoryId] = { finding: `There were no recorded ${row.categoryName} expenses in the comparison period.` };
    }
  }
  if (dailyBucket === "day") {
    const peak = dailyTotals.reduce<typeof dailyTotals[number] | undefined>((top, day) =>
      !top || day.total > top.total ? day : top, undefined);
    if (peak && cents(peak.total) * 2 >= cents(totals.current) && (peak.count > 1 || cents(peak.total) < cents(totals.current))) {
      support.peak = { finding: `At least half of recorded spending falls on ${dayLabel(peak.date)}, across ${peak.count} ${peak.count === 1 ? "entry" : "entries"}.` };
    }
  }
  if (!Object.keys(support).length) {
    const lead = categories[0];
    const entries = categoryTrends.reduce((count, row) => count + row.recordCount, 0);
    if (lead && lead.recordCount * 2 < entries && cents(lead.current) * 2 > cents(totals.current)) {
      support.concentration = { finding: `${lead.categoryName} accounts for more than half of spending from just ${lead.recordCount} of ${entries} entries.` };
    } else if (lead?.recordCount === 1) {
      support["category" + lead.categoryId] = { finding: `One entry accounts for all ${peso(lead.current)} in ${lead.categoryName}.` };
    } else if (lead && data.insufficientHistoryCategories.some(c => c.categoryId === lead.categoryId)) {
      support.history = { finding: `There are too few ${lead.categoryName} entries to judge whether an amount is unusual.` };
    }
  }
  return { support, period: data.period, totals, categories };
}

type RecoveryEvidenceInput = RecoverySummary & Pick<Recovery, "asOf" | "expectedBills" | "analysisBasis" | "categories" | "insights">
  & { salesTarget?: Pick<Recovery["salesTarget"], "monthly" | "desiredProfit" | "provisional"> };

export function recoveryEvidence(r: RecoveryEvidenceInput) {
  const support: Record<string, Evidence> = {};
  if (!r.target || r.target <= 0 || !r.marginRatio || r.marginRatio <= 0 || r.marginRatio > 1 ||
      r.marginBasis !== "this_month" || r.marginWarning || r.progress === null || r.remaining === null ||
      r.pending.count || r.reviewReasons.length || !["below_target", "reached", "exceeded"].includes(r.status)) return null;

  const { previous, openDaysAfterToday: days } = r.analysisBasis ?? {};
  const bulk = r.insights.find(item => item.kind === "possible_bulk");
  if (bulk) {
    support.stock = { finding: bulk.message };
    return { support, asOf: r.asOf };
  }
  if (previous) {
    const prior = breakEven(previous.sales, previous.variableCosts, r.costs.fixed);
    if (prior.target && Number.isSafeInteger(cents(prior.target)) && prior.ratio && Math.abs(prior.ratio - r.marginRatio) >= 0.01 && prior.target !== r.target) {
      support.margin = {
        finding: `After supplies and sales costs, each ₱100 sold leaves ${peso(r.marginRatio * 100)} for bills, compared with ${peso(prior.ratio * 100)} last month.`,
        scenario: `If you kept last month’s share per sale, you’d need ${peso(prior.target)} in sales to cover this month’s bills.`,
      };
    }
  }
  const bill = r.expectedBills.filter(b => b.dueDate >= r.asOf && b.amount > 0)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate))[0];
  if (bill) {
    support.expected = { finding: `The target already includes an expected ${peso(bill.amount)} bill due ${dayLabel(bill.dueDate)}. It may still need paying.` };
  }
  if (days && days > 0 && r.status === "below_target" && r.remaining > 0 && Number.isSafeInteger(cents(r.remaining))) {
    const daily = Math.ceil(cents(r.remaining) / days) / 100;
    support.pace = {
      finding: `Your schedule shows ${days} open ${days === 1 ? "day" : "days"} after today this month.`,
      scenario: `If bills and the share kept per sale stay the same, averaging ${peso(daily)} in sales on those days would cover the gap.`,
    };
  }
  const goal = r.salesTarget;
  if (goal && !goal.provisional && goal.desiredProfit && goal.desiredProfit > 0 && goal.monthly && goal.monthly > r.target) {
    const beyond = (cents(goal.monthly) - cents(r.target)) / 100;
    support.goal = {
      finding: `Your ${peso(goal.desiredProfit)} profit goal goes beyond covering bills.`,
      scenario: `At the same costs per sale, that goal takes ${peso(beyond)} in sales above break-even.`,
    };
  }
  const increase = r.insights.find(item => item.kind === "bills_up");
  if (increase) support.bills = { finding: increase.message };
  if (r.excluded.count) support.excluded = { finding: `This target leaves out ${peso(r.excluded.amount)} in payments outside regular operations.` };
  if (!Object.keys(support).length) {
    const billCategory = r.categories.find(row => row.costType === "FIXED");
    const example = r.insights.find(item => item.kind === "what_if");
    if (billCategory && example) support.fixed = {
      finding: `${billCategory.name} is the largest recorded monthly bill category.`, scenario: example.message,
    };
  }
  return { support, asOf: r.asOf, status: r.status, costs: r.costs, marginPercent: r.marginPercent };
}
