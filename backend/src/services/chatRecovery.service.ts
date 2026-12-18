import type { BusinessProfile } from "@prisma/client";
import { isFollowUp } from "../lib/chatIntents";
import { resolveBusinessToday, utcDateKey } from "../lib/dates";
import { MAX_MONEY_AMOUNT } from "../lib/money";
import { extractNamedMonths, extractQuestionPeriod } from "../lib/questionPeriod";
import type { AnswerBasis, ChatAction } from "./aiAnswer.service";
import { getRecoveryTarget } from "./recoveryTarget.service";

type Recovery = Awaited<ReturnType<typeof getRecoveryTarget>>;
interface RecoveryReply {
  answer: string;
  basis?: AnswerBasis;
  actions?: ChatAction[];
  period?: string;
}

const RECOVERY = /\b(?:recovery (?:target|progress)|break[\s-]?even|broke even|contribution margin|sales gap|bawi(?: na)? (?:ba|na)|makabawi)\b/i;
const GOAL = /\b(?:sales (?:target|goal)|profit (?:target|goal)|desired profit|daily target)\b/i;
const OTHER_TOPIC = /\b(?:budget|available funds|cash balance|spending impact|expense insights?|threshold|flagged|duplicates?|vendor|receipt|transactions?|large expenses?|over|above|below|at least|at most|more than|less than)\b/i;
const COSTS = /\b(?:which|what|show|list|breakdown|break down|included|contributed|made up|affect|alin|anong)\b.*\b(?:bills?|costs?|expenses?|categories|gastos|included|contributed)\b/i;
const CONTRIBUTING = /\b(?:included|contribut\w*|affect\w*|count\w*|made up|part of|influence\w*|factor\w*|behind|go into|make up)\b/i;
const DETAIL = /\b(?:monthly bills?|expected bills?|supplies (?:and|&) sales costs|operating costs?|sales still needed|target under review|sales above target)\b/i;
const EXPLAIN = /\b(?:how (?:did|do|was|is|are|come)|where (?:did|does|is)|explain|calculat\w*|compute\w*|derive\w*|paano|saan|galing|nakuha|asa|giunsa|gikan)\b/i;
const FOLLOW_UP = /\b(?:why (?:is|was|did|does) (?:it|that|this)|how much (?:more|left)|(?:this|that|my) (?:number|amount|target)|under review|excluded|remaining sales|progress|formula|bakit|ngano)\b|^\s*why\s*\??$/i;
// The web Recovery Target analysis chips, sent verbatim into a fresh chat.
type Chip = "gap" | "target" | "bills" | "whatIf" | "compare";
const CHIPS = new Map<string, Chip>([
  ["why is there a gap", "gap"], ["how is the target set", "target"], ["which bills count", "bills"],
  ["what if sales increase", "whatIf"], ["how did last month compare", "compare"],
]);
const chipOf = (question: string) => CHIPS.get(question.trim().toLowerCase().replace(/\s*\?+$/, ""));
const EXTRA_SALES = /^(?:what about|how about|what if (?:I sell|sales increase by))\s+(?:₱|php\s*)?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?(?: more)?(?: instead)?\s*\??$/i;

function extraSalesCents(question: string, prior: string[]) {
  const match = EXTRA_SALES.exec(question.trim());
  if (!match) return;
  let index = prior.length - 1;
  while (index >= 0 && EXTRA_SALES.test(prior[index]!.trim())) index--;
  if (index < 0 || chipOf(prior[index]!) !== "whatIf") return;
  const cents = Number(match[1]!.replaceAll(",", "")) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  if (cents > 0 && cents <= toCents(MAX_MONEY_AMOUNT)) return cents;
}
const MONEY = /(?:₱|\bphp\.?|\bp(?=\d))?\s*(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?\b/gi;

function askedAmount(question: string): number | undefined {
  const withoutDates = question.replace(/\b(?:19|20)\d\d-\d\d(?:-\d\d)?\b|\d+(?:\.\d+)?\s*%/g, "");
  for (const item of withoutDates.matchAll(MONEY)) {
    if (/^(19|20)\d\d$/.test(item[0].trim())) continue;
    return Number(item[1]!.replaceAll(",", "")) * 100 + Number((item[2] ?? "").padEnd(2, "0"));
  }
}

function isRecoveryDetail(question: string) {
  if (/\bsales above target\b/i.test(question)) return true;
  if (OTHER_TOPIC.test(question)) return false;
  return DETAIL.test(question) || (COSTS.test(question) && CONTRIBUTING.test(question)) ||
    (EXPLAIN.test(question) && (askedAmount(question) !== undefined || /\d\s*%|\b(this|that|it|target|amount|figure|number|ito|iyan|ani)\b/i.test(question))) ||
    FOLLOW_UP.test(question) || /^\s*(?:₱|php)?\s*[\d,.]+\s*\??\s*$/i.test(question) ||
    (isFollowUp(question) && !/\b(?:sales|expenses?|spending|income|profit|net|funds|benta|gastos)\b/i.test(question));
}

function lastTopic(priorQuestions: string[]) {
  for (let i = priorQuestions.length - 1; i >= 0; i--) {
    const q = priorQuestions[i]!;
    if (RECOVERY.test(q) || GOAL.test(q)) return q;
    if (!isRecoveryDetail(q)) break;
  }
  return undefined;
}

export function matchesRecoveryQuestion(question: string, module: string, priorQuestions: string[] = []): boolean {
  if (RECOVERY.test(question) || GOAL.test(question)) return true;
  if (module === "Recovery Target" && (chipOf(question) || extraSalesCents(question, priorQuestions))) return true;
  if (module !== "Recovery Target" && !lastTopic(priorQuestions)) return false;
  return isRecoveryDetail(question);
}

const currency = new Intl.NumberFormat("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const peso = (amount: number) => "₱" + currency.format(amount);
const toCents = (amount: number) => Math.round(amount * 100);
const monthName = (key: string) =>
  new Date(key + "-01T00:00:00Z").toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
const shortDate = (key: string) =>
  new Date(key + "T00:00:00Z").toLocaleString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const operatingResult = (amount: number) => toCents(amount) === 0
  ? "break-even" : "an operating " + (amount < 0 ? "loss" : "profit") + " of " + peso(Math.abs(amount));

function matchingMetrics(result: Recovery, cents: number) {
  const values: [string, number | undefined | null][] = [
    ["recovery target", result.target], ["sales", result.sales], ["monthly bills", result.costs.fixed],
    ["expected bills", result.costs.expectedBills], ["supplies and sales costs", result.costs.variable],
    ["operating costs", result.costs.total], ["sales after supplies", result.contributionMargin],
    ["remaining sales", result.remaining], ["sales above target", result.salesAboveTarget],
    ["monthly sales target", result.salesTarget?.monthly], ["daily sales target", result.salesTarget?.daily],
    ["desired profit", result.salesTarget?.desiredProfit], ["operating profit or loss", Math.abs(result.estimatedProfit)],
  ];
  if (result.costs.expectedBills > 0) values.push(["recorded bills", result.costs.recordedFixed]);
  if (result.undeterminedCost?.count) values.push(["expenses with undetermined cost types", result.undeterminedCost.amount]);
  if (result.undetermined?.count) values.push(["uncategorized expenses", result.undetermined.amount]);
  if (result.excluded.count) values.push(["excluded payments", result.excluded.amount]);
  if (result.pending.count) values.push(["pending expenses", result.pending.amount]);
  return values.filter(([, value]) => value != null && Math.round(value * 100) === cents).map(([name]) => name);
}

function verdict(r: Recovery) {
  if (r.marginBasis === "previous_month" && r.target !== null) {
    return "Your provisional break-even estimate is " + peso(r.target) + " using the margin from " + r.marginBasisMonth + ".";
  }
  if (r.status === "no_positive_margin" || r.marginWarning) {
    return "Sales leave nothing for monthly bills after supplies and sales costs. There is no positive break-even target at this margin.";
  }
  if (r.status === "no_fixed_costs") return "You have no monthly bills to cover in your records yet.";
  if (r.target === null) return r.status === "needs_review"
    ? "Your recovery target is under review. I can't confirm an amount yet."
    : "There aren't enough records to calculate a break-even target for this month.";
  const target = peso(r.target);
  if (r.status === "needs_review") return "Your monthly recovery target of " + target + " is under review.";
  if (r.status === "below_target" && r.remaining != null) {
    return "You need " + peso(r.remaining) + " more in sales to reach your break-even target of " + target + ".";
  }
  if (r.status === "exceeded" && r.salesAboveTarget != null) {
    return "Your sales are " + peso(r.salesAboveTarget) + " above your break-even target of " + target + ".";
  }
  if (r.status === "reached") return "Your sales have covered your break-even target of " + target + ".";
  return "I can't confirm a break-even result yet.";
}

function explainCosts(r: Recovery, goal: boolean) {
  const { costs, marginRatio, salesTarget } = r;
  const lines = [];
  if (r.marginBasis === "this_month" && r.sales > 0 && r.contributionMargin != null) {
    lines.push("Sales of " + peso(r.sales) + " minus " + peso(costs.variable) + " in supplies and sales costs leave " + peso(r.contributionMargin) + ".");
  } else {
    lines.push("Sales total " + peso(r.sales) + ". Supplies and sales costs total " + peso(costs.variable) + ".");
  }
  lines.push(costs.expectedBills > 0
    ? "Monthly bills total " + peso(costs.fixed) + " (" + peso(costs.recordedFixed) + " recorded plus " + peso(costs.expectedBills) + " expected)."
    : "Monthly bills total " + peso(costs.fixed) + ".");
  if (marginRatio != null && marginRatio > 0 && r.target != null && costs.fixed > 0) {
    const share = r.marginBasis === "previous_month"
      ? "the previous month's margin"
      : "(" + peso(r.contributionMargin) + " ÷ " + peso(r.sales) + ")";
    lines.push("Your contribution margin is " + r.marginPercent + "%. About " + peso(marginRatio * 100) + " of every ₱100 in sales goes toward monthly bills and profit.");
    lines.push("Break-even = " + peso(costs.fixed) + " ÷ " + share + " = " + peso(r.target) + ".");
  }
  if (goal) {
    if (salesTarget?.desiredProfit == null) lines.push("You haven't set a profit goal for this month.");
    else if (salesTarget.monthly == null) lines.push("I can't calculate the sales target at the current margin.");
    else {
      lines.push("Your " + (salesTarget.provisional ? "provisional " : "") + "monthly sales target is " + peso(salesTarget.monthly) +
        ". FinSight adds your " + peso(salesTarget.desiredProfit) + " profit goal to monthly bills before dividing by the margin.");
      if (salesTarget.daily != null) {
        lines.push("That averages " + peso(salesTarget.daily) + " over " + salesTarget.operatingDays +
          (salesTarget.dayBasis === "estimate" ? " estimated" : " scheduled") + " operating days.");
      }
    }
  }
  return lines.join("\n");
}

function safeguards(result: Recovery) {
  const lines: string[] = [];
  if (result.excluded.count) lines.push("FinSight excluded " + peso(result.excluded.amount) + " in non-operating payments. They still affect cash.");
  if (result.undeterminedCost?.count) lines.push("Expenses worth " + peso(result.undeterminedCost.amount) + " count as spending but need a cost type before they count toward break-even.");
  if (result.undetermined?.count) lines.push("Expenses worth " + peso(result.undetermined.amount) + " still need categories.");
  if (result.pending.count) lines.push("Expenses of " + peso(result.pending.amount) + " await review and stay outside this target.");
  lines.push(...result.reviewReasons);
  return lines;
}

/** Only simulate extra sales against a confirmed margin from this month. */
function confirmed(r: Recovery) {
  return r.marginBasis === "this_month" && ["below_target", "reached", "exceeded"].includes(r.status)
    && r.target != null && r.target > 0 && r.remaining != null && r.marginRatio != null && r.marginRatio > 0
    && r.marginRatio <= 1 && !r.marginWarning && !r.reviewReasons.length && !r.pending.count;
}

const NO_TARGET_REASON: Record<string, string> = {
  needs_review: "some of its records needed review", no_positive_margin: "supplies and sales costs used up its sales",
  no_sales: "it had no sales recorded",
};

function chipLines(chip: Chip, r: Recovery, requestedCents?: number): string[] {
  const lines = [verdict(r)];
  if (chip === "gap" || chip === "target") {
    if (chip === "gap" && (r.status === "reached" || r.status === "exceeded")) lines.push("There is no sales gap this month.");
    lines.push(explainCosts(r, chip === "target"));
    if (chip === "gap" && r.status === "below_target" && r.marginBasis === "this_month" && r.remaining != null &&
      r.marginRatio != null && r.estimatedProfit < 0 && toCents(r.remaining) > toCents(-r.estimatedProfit)) {
      lines.push("The sales gap of " + peso(r.remaining) + " is bigger than the " + peso(-r.estimatedProfit) +
        " operating shortfall because each new sale also has supplies and sales costs. Only about " +
        peso(r.marginRatio * 100) + " of every ₱100 in new sales goes toward monthly bills.");
    }
    lines.push(...r.insights.map(item => item.message));
  } else if (chip === "bills") {
    const fixed = r.categories.filter(entry => entry.costType === "FIXED");
    if (toCents(r.costs.fixed) === 0) lines.push("No monthly bills are recorded or expected for this month yet.");
    else lines.push(r.costs.expectedBills > 0
      ? "Monthly bills total " + peso(r.costs.fixed) + ": " + peso(r.costs.recordedFixed) + " recorded plus " + peso(r.costs.expectedBills) + " expected."
      : "Monthly bills total " + peso(r.costs.fixed) + ", all recorded.");
    if (fixed.length) lines.push("Recorded monthly bills this month: " + fixed.map(entry => entry.name + " (" + peso(entry.amount) + ")").join(", ") + ".");
    if (r.expectedBills.length) {
      lines.push("Expected bills not yet recorded: " + r.expectedBills.map(bill =>
        bill.label + " (" + peso(bill.amount) + ", due " + shortDate(bill.dueDate) + ")").join(", ") + ".");
    }
    if (r.costs.variable > 0) {
      lines.push("Supplies and sales costs of " + peso(r.costs.variable) + " are not monthly bills. They lower the share of each sale left for bills, which raises the target.");
    }
  } else if (chip === "whatIf") {
    if (!confirmed(r)) {
      lines.push("A what-if needs a confirmed target based on this month's records, so I can't estimate one yet.");
    } else {
      const extraCents = requestedCents ?? toCents(5000);
      const nowCents = toCents(r.estimatedProfit);
      const keptCents = Math.round(extraCents * r.marginRatio!);
      const result = (nowCents + keptCents) / 100;
      lines.push("Suppose you sold " + peso(extraCents / 100) + " more this month and kept the same " + r.marginPercent +
        "% margin and " + peso(r.costs.fixed) + " in monthly bills.");
      lines.push("Total sales would be " + peso((toCents(r.sales) + extraCents) / 100) + ". About " + peso((extraCents - keptCents) / 100) +
        " of the extra would go to supplies and sales costs, leaving " + peso(keptCents / 100) + " for bills and profit.");
      lines.push("That would mean " + operatingResult(result) + ", compared with " + operatingResult(r.estimatedProfit) + " now.");
      if (r.status === "below_target") {
        lines.push(toCents(r.remaining!) <= extraCents
          ? "That would cover the remaining " + peso(r.remaining!) + " sales gap."
          : "You would still need " + peso((toCents(r.remaining!) - extraCents) / 100) + " more in sales to reach break-even.");
      }
      if (!requestedCents) lines.push("To try a different amount, ask “What about ₱10,000 instead?”");
    }
  } else {
    const date = new Date(r.month + "-01T00:00:00Z");
    date.setUTCMonth(date.getUTCMonth() - 1);
    const key = date.toISOString().slice(0, 7);
    const prior = r.history.find(entry => entry.month === key);
    const name = monthName(key);
    const compare = [];
    if (!prior || prior.status === "no_data") compare.push("There are no records for " + name + " to compare with.");
    else if (prior.target != null && (prior.status === "reached" || prior.status === "below_target")) {
      const diff = toCents(prior.sales) - toCents(prior.target);
      compare.push("In " + name + " (full month), sales of " + peso(prior.sales) + (diff === 0
        ? " matched" : diff > 0 ? " were " + peso(diff / 100) + " above" : " fell " + peso(-diff / 100) + " short of") +
        " that month's break-even target of " + peso(prior.target) + ".");
    } else {
      compare.push("In " + name + ", sales were " + peso(prior.sales) + ". I can't confirm whether you broke even" +
        (NO_TARGET_REASON[prior.status] ? " because " + NO_TARGET_REASON[prior.status] : "") + ".");
    }
    compare.push("This month so far (through " + shortDate(r.asOf) + "), sales are " + peso(r.sales) + ". " + lines[0]);
    compare.push("This month is still in progress, so its totals aren't directly comparable with a full month.");
    compare.push(...r.insights.filter(item => item.kind !== "what_if" && item.kind !== "needs_review").map(item => item.message));
    return [...compare, ...safeguards(r)];
  }
  return [...lines, ...safeguards(r)];
}

export async function buildRecoveryReply(
  userId: number, profile: BusinessProfile, question: string, priorQuestions: string[] = [],
): Promise<RecoveryReply> {
  const today = resolveBusinessToday(profile.timezone);
  const month = utcDateKey(today).slice(0, 7);
  const extra = extraSalesCents(question, priorQuestions);
  const chip = extra ? "whatIf" : chipOf(question);
  if (chip) {
    const result = await getRecoveryTarget(userId, profile.id, 3);
    const from = result.month + "-01";
    return {
      answer: chipLines(chip, result, extra).join("\n\n"), period: result.month,
      basis: { ...result.basis, from, to: result.asOf },
      actions: [{ kind: "open-records", recordType: "expense", dateFrom: from, dateTo: result.asOf, label: "Review this month's expenses" }],
    };
  }
  const topic = lastTopic(priorQuestions);
  const explicit = RECOVERY.test(question) || GOAL.test(question);
  let requested = extractQuestionPeriod(question, today);
  if (!explicit && !requested) {
    for (let i = priorQuestions.length - 1; i >= 0; i--) {
      const q = priorQuestions[i]!;
      if (q !== topic && !isRecoveryDetail(q)) break;
      requested = extractQuestionPeriod(q, today);
      if (requested || q === topic) break;
    }
  }
  if ((requested && requested.selection.kind !== "month") || extractNamedMonths(question, today).length > 1) {
    return { answer: "Recovery Target covers one calendar month at a time. Which month should I explain?" };
  }
  const key = requested?.selection.kind === "month" ? requested.selection.month : month;
  if (key > month) return { answer: "I can't confirm a recovery target for a future month." };
  const period = requested?.label ?? key;
  const result = await getRecoveryTarget(userId, profile.id, key < month ? { startMonth: key, endMonth: key } : 3);
  const goal = GOAL.test(question) || (!explicit && GOAL.test(topic ?? ""));
  if (key !== result.month) {
    const row = result.history.find(entry => entry.month === key);
    if (goal) return { period, answer: "The history for " + period + " shows break-even figures only. I can't confirm a sales goal for that month." };
    if (!row?.target || (row.status !== "reached" && row.status !== "below_target")) {
      return { period, answer: "I can't confirm a monthly break-even result for " + period + ". Check the monthly history in Recovery Target." };
    }
    const status = row.status === "reached" ? " covered " : " fell short of ";
    return { period, answer: "In " + period + ", sales of " + peso(row.sales) + status + "your break-even target of " +
      peso(row.target) + ". That month's summary doesn't include the calculation inputs." };
  }

  const cents = askedAmount(question);
  const metrics = cents === undefined ? [] : matchingMetrics(result, cents);
  const staleTarget = /\b(?:recovery target|break[\s-]?even target)\b/i.test(question) && !metrics.includes("recovery target");
  if (cents !== undefined && (!metrics.length || staleTarget)) {
    return { period, answer: "I can't match that amount to the current figures for " + period + ". Which figure on Recovery Target do you mean?" };
  }
  if (!explicit && metrics.length > 1) {
    return { period, answer: "That amount matches more than one figure. Do you mean " + metrics.join(" or ") + "?" };
  }
  const metric = metrics[0] ?? "";
  const lines = [verdict(result), explainCosts(result, goal || GOAL.test(metric))];
  if (metric === "operating costs" || /operating costs/i.test(question)) {
    lines.push("Monthly bills plus supplies and sales costs total " + peso(result.costs.total) + ".");
  }
  if (metric === "operating profit or loss" || /operating (profit|loss)/i.test(question)) {
    lines.push("Sales minus supplies, sales costs and monthly bills give an estimated operating " +
      (result.estimatedProfit < 0 ? "loss" : "profit") + " of " + peso(Math.abs(result.estimatedProfit)) + ".");
  }
  if (COSTS.test(question) && result.categories?.length) {
    const billsOnly = /\b(?:monthly bills?|fixed costs?)\b/i.test(question);
    const categories = result.categories.filter(entry => !billsOnly || entry.costType === "FIXED")
      .slice(0, 5).map(entry => entry.name + " (" + peso(entry.amount) + ")");
    if (categories.length) lines.push("Largest recorded " + (billsOnly ? "bills" : "costs") + " by category include " + categories.join(", ") + ".");
  }
  if (result.progress != null && ((result.status === "below_target" && result.progress < 100) ||
    (result.status === "reached" || result.status === "exceeded") && /\bprogress\b/i.test(question))) {
    lines.push("Sales cover " + result.progress + "% of the target.");
  }
  lines.push(...safeguards(result));
  const from = result.month + "-01";
  return {
    answer: lines.join("\n\n"), period,
    basis: { ...result.basis, from, to: result.asOf },
    actions: [{ kind: "open-records", recordType: "expense", dateFrom: from, dateTo: result.asOf, label: "Review this month's expenses" }],
  };
}
