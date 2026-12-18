import { Prisma, type BusinessProfile } from "@prisma/client";
import { prisma } from "../config/prisma";
import { ApiError } from "../lib/apiError";
import { isFollowUp } from "../lib/chatIntents";
import { resolveBusinessToday, utcDateKey } from "../lib/dates";
import { formatPhpAmount as peso, moneyAmountSchema } from "../lib/money";
import { extractQuestionPeriod, questionPeriodFromSelection, type QuestionPeriod } from "../lib/questionPeriod";
import { resolveReportingWindow, windowDateFilter, type PeriodSelection } from "../lib/reportingPeriod";
import { extractScenario, type ExtractedScenario } from "../lib/scenario";
import { breakdownTable, loadBreakdown, type AnswerTable } from "./aiAnalytics.service";
import type { AnswerBasis, ChatAction } from "./aiAnswer.service";
import { getBudget } from "./budgetData.service";
import { calculateAvailableFundsForOwnedBusiness, COUNTED_EXPENSE } from "./financialPosition.service";
import { simulateSpendingImpact } from "./insights.service";
import { requireOwnedBusinessContext } from "./ownedBusinessContext.service";

export interface DirectReply {
  answer: string;
  intent: string;
  period?: string;
  basis?: AnswerBasis;
  actions?: ChatAction[];
  table?: AnswerTable | null;
  scenario?: ExtractedScenario;
}

function normalize(question: string) {
  return question.trim().toLowerCase().replace(/[.?!]+$/, "").replace(/\s+/g, " ")
    .replace(/^please /, "").replace(/^what['’]?s /, "what is ")
    .replace(/^what['’]?re /, "what are ")
    // Put "today's sales" and "today sales" through the same date parser as "sales today".
    .replace(/\b(today|yesterday)(?:['’]?s)? ((?:total )?(?:sales|revenue|expenses?|spending|net))$/, "$2 $1");
}

// Only remove a recognized, complete period. Extra qualifiers such as "at my supplier" must survive.
function splitPeriod(text: string, today: Date) {
  const suffix = text.match(/(?:^| )(?:(?:in|for|on|during|sa|noong) )?(today|ngayon|karon|yesterday|kahapon|gahapon|all time|(?:this|last) (?:week|month|year)|(?:past|last) \d{1,3} days?|(?:ngayong|nakaraang) (?:linggo|buwan|taon)|[a-z]+(?: \d{4})?|\d{4}(?:-\d\d){0,2})$/);
  if (!suffix) return { topic: text, period: null };
  const word = suffix[1]!;
  const period: QuestionPeriod | null = /^(?:today|ngayon|karon)$/.test(word)
    ? { selection: { kind: "rolling", days: 1 }, label: "today" }
    : extractQuestionPeriod(word === "gahapon" ? "yesterday" : word, today);
  return period ? { topic: text.slice(0, suffix.index).trim(), period } : { topic: text, period: null };
}

function resolveTopic(text: string, priorQuestions: string[], today: Date) {
  let { topic, period } = splitPeriod(text, today);
  let followUp = isFollowUp(text);
  for (let index = priorQuestions.length - 1; followUp && index >= 0; index--) {
    const previous = normalize(priorQuestions[index]!);
    const prior = splitPeriod(previous, today);
    if (/^(?:what about|how about|and|same)$/.test(topic) && period) topic = prior.topic;
    period ??= prior.period;
    followUp = isFollowUp(previous);
  }
  return { topic, period };
}

function simpleIntent(topic: string) {
  const noun = topic
    .replace(/^(?:what (?:is|are|were|was)|how much (?:is|are|were|was)|tell me|show me|show|how about|what about|magkano|pila) /, "")
    .replace(/^how much (?=(?:(?:my|our|total) )*(?:sales|revenue|expenses?|spending)\b)/, "")
    .replace(/^(?:(?:my|our|the|ang|akong|among|total|recorded|current) )+/, "")
    .replace(/ (?:ko|namin|nako|namo)$/, "");
  if (/^(?:sales|revenue|benta|halin|how much (?:did (?:i|we) sell|(?:have i|have we) sold))$/.test(noun)) return "sales";
  if (/^(?:expenses?|spending|gastos|ginastos|how much (?:did (?:i|we) spend|(?:have i|have we) spent))$/.test(noun)) return "expenses";
  if (/^(?:net|dashboard net|how (?:do you calculate (?:my )?net|is (?:my )?net calculated))$/.test(noun)) return "net";
  if (/^(?:budget(?: target| left| remaining)?|am i within my budget|how much is left for everyday expenses|how much (?:of (?:my|our) budget (?:have (?:i|we) used|is left)|budget (?:is left|do (?:i|we) have left)))$/.test(noun)) return "budget";
  if (/^(?:(?:available )?(?:business )?funds(?: available| left)?|how much (?:cash|money) do (?:i|we) have(?: left| available)?|how (?:are my available funds calculated|do you calculate available funds))$/.test(noun)) return "funds";
  if (/^(?:(?:break down (?:my |our )?)?(?:expenses|spending) by category|(?:expense )?category breakdown|(?:top|largest|biggest) expense categor(?:y|ies)|which category (?:costs? the most|did (?:i|we) spend the most on))$/.test(noun)) return "categories";
  return null;
}

async function impactReply(userId: number, id: number, text: string, module: string): Promise<DirectReply | null> {
  const prompt = /^(?:what if (?:i|we) (?:spend|pay|buy)|can (?:i|we) afford|(?:i|we) plan to spend|spending impact (?:of|for)) /;
  if (!prompt.test(text) && module !== "Spending Impact") return null;
  const price = text.replace(prompt, "").replace(/ today$/, "");
  if (!/^(?:₱|php\.?|p)?\s*(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?(?:\s?(?:k|thousand|m|million))?$/.test(price)) return null;
  const scenario = extractScenario(text);
  if (!scenario.amount || !moneyAmountSchema.safeParse(scenario.amount).success) {
    return { intent: "clarify:purchase", answer: "What purchase amount should I check in pesos?" };
  }
  const impact = await simulateSpendingImpact(userId, id, scenario.amount);
  const { funds, plannedAmount, percentOfFunds, impactBand, thresholdPercent } = impact;
  const reason = funds.before > 0 && Number.isFinite(percentOfFunds)
    ? "That would use " + percentOfFunds.toFixed(1) + "% of your available funds. Your High Impact threshold is " + thresholdPercent + "%."
    : "You have no spendable funds on record.";
  return {
    intent: "whatif:purchase", scenario,
    answer: impactBand + ". Spending " + peso(plannedAmount) + " today would take your funds from " +
      peso(funds.before) + " to " + peso(funds.after) + ". " + reason +
      (impact.exceedsFunds ? " This purchase would exceed your available funds." : ""),
    actions: [{ kind: "open-spending-impact", amount: plannedAmount, label: "Open this in Spending Impact" }],
  };
}

async function fundsReply(userId: number, id: number, today: Date): Promise<DirectReply> {
  const scope = await requireOwnedBusinessContext(userId, id);
  const funds = await calculateAvailableFundsForOwnedBusiness(scope, today);
  const deposits = funds.ownerFundsAdded ? " plus " + peso(funds.ownerFundsAdded) + " you added" : "";
  return {
    intent: "funds", period: funds.asOfDate,
    answer: "Your available business funds are " + peso(funds.calculatedAmount) + " as of " + funds.asOfDate +
      ". That includes your opening balance of " + peso(funds.baselineAmount) + deposits + ", plus " +
      peso(funds.confirmedSalesAdded) + " in confirmed sales, minus " + peso(funds.confirmedExpensesDeducted) +
      " in confirmed expenses.",
    basis: {
      from: funds.baselineDate, to: funds.asOfDate,
      salesRecords: funds.confirmedSalesRecordCount, expenseRecords: funds.confirmedExpenseRecordCount,
    },
  };
}

async function budgetReply(userId: number, id: number, month: string): Promise<DirectReply> {
  const { total, categories, availability } = await getBudget(userId, id, month);
  const period = questionPeriodFromSelection({ kind: "month", month }).label;
  const everyday = availability?.status === "ready" && availability.available !== null
    ? " After reservations, " + peso(availability.available) + " is available for everyday expenses." +
      (availability.billCoverage === "disabled" ? " Scheduled bills were not checked." : "")
    : " Check scheduled bills before relying on a spending allowance.";
  const spent = "You spent " + peso(total.spent) + " in " + period;
  const remaining = total.remaining < 0 ? "You went " + peso(-total.remaining) + " over budget."
    : "You have " + peso(total.remaining) + " left before reservations.";
  return {
    intent: "budget", period,
    answer: total.budget <= 0 && !categories.some(c => c.overridden)
      ? spent + ". You don't have a budget for that month yet."
      : spent + " against a budget of " + peso(total.budget) + ". " + remaining + everyday,
  };
}

async function categoryReply(profile: BusinessProfile, today: Date, period: QuestionPeriod): Promise<DirectReply> {
  const data = await loadBreakdown(profile, today, {
    subject: "expense", groupBy: "category", order: "desc", selection: period.selection, periodLabel: period.label,
  });
  const first = data.rows[0];
  const actions: ChatAction[] = [];
  if (first?.categoryId && data.from) actions.push({
    kind: "open-records", recordType: "expense", dateFrom: data.from, dateTo: data.to,
    categoryId: first.categoryId, label: "View " + first.label + " expenses",
  });
  return {
    intent: "breakdown:expense:category", period: period.label, actions, table: breakdownTable(data),
    basis: { from: data.from, to: data.to, expenseRecords: data.count, salesRecords: 0 },
    answer: first
      ? "Your expenses for " + period.label + " total " + peso(data.total) + ". " + first.label +
        " accounts for " + peso(first.amount) + ", the largest category total."
      : "You have no counted expenses for " + period.label + ".",
  };
}

type ExpenseCategory = { id: number; name: string };

async function categoryChange(
  businessProfileId: number, category: ExpenseCategory, today: Date, period: QuestionPeriod,
): Promise<DirectReply> {
  const window = resolveReportingWindow(period.selection, today);
  const intent = "expense:category-change";
  if (!window.previous || !window.start) {
    return { intent, answer: "Which week or month should I compare with the previous period?" };
  }
  const where = { businessProfileId, categoryId: category.id, ...COUNTED_EXPENSE };
  const read = (date: ReturnType<typeof windowDateFilter>) => prisma.expenseRecord.aggregate({
    where: { ...where, date }, _sum: { amount: true }, _count: { _all: true },
  });
  const date = windowDateFilter(window, today);
  const before = windowDateFilter(window.previous, today);
  const [current, previous] = await Promise.all([read(date), read(before)]);
  const from = utcDateKey(window.start);
  const to = utcDateKey(date.lte);
  const previousFrom = utcDateKey(window.previous.start);
  const previousTo = utcDateKey(before.lte);
  const amount = new Prisma.Decimal(current._sum.amount ?? 0);
  const prior = new Prisma.Decimal(previous._sum.amount ?? 0);
  const change = amount.sub(prior);
  const totals = `${category.name} totaled ${peso(amount.toNumber())} from ${from} to ${to} and ${peso(prior.toNumber())} from ${previousFrom} to ${previousTo}.`;
  const comparison = !previous._count._all || !current._count._all
    ? "At least one period has no counted expenses in this category. Check for missing entries before comparing them."
    : change.isZero() ? "Your recorded spending stayed the same."
    : `You recorded ${peso(change.abs().toNumber())} ${change.isPositive() ? "more" : "less"}. Check the individual expenses to see what changed.`;
  return {
    intent, period: period.label, answer: totals + " " + comparison,
    basis: { from: previousFrom, to, expenseRecords: previous._count._all + current._count._all, salesRecords: 0 },
    actions: [
      { kind: "open-records", recordType: "expense", categoryId: category.id, dateFrom: from, dateTo: to, label: "View selected period" },
      { kind: "open-records", recordType: "expense", categoryId: category.id, dateFrom: previousFrom, dateTo: previousTo, label: "View previous period" },
    ],
  };
}

async function totalsReply(
  businessProfileId: number, intent: "sales" | "expenses" | "net", today: Date, period: QuestionPeriod,
  category?: ExpenseCategory,
): Promise<DirectReply> {
  const window = resolveReportingWindow(period.selection, today);
  const date = windowDateFilter(window, today);
  const where = { businessProfileId, date };
  const totals = { _sum: { amount: true }, _count: { _all: true } } as const;
  // Match the Dashboard's sales and counted-expense rules without loading its unrelated cards.
  const [sales, expenses] = await Promise.all([
    intent === "expenses" ? null : prisma.salesReferenceRecord.aggregate({ where, ...totals }),
    intent === "sales" ? null : prisma.expenseRecord.aggregate({
      where: { ...where, ...COUNTED_EXPENSE, ...(category && { categoryId: category.id }) }, ...totals,
    }),
  ]);
  const salesRecords = sales?._count._all ?? 0;
  const expenseRecords = expenses?._count._all ?? 0;
  const from = date.gte ? utcDateKey(date.gte) : null;
  const to = utcDateKey(date.lte);
  const actions: ChatAction[] = [];
  if (from && salesRecords) actions.push({ kind: "open-records", recordType: "sales", dateFrom: from, dateTo: to, label: "View sales" });
  if (from && expenseRecords) actions.push({
    kind: "open-records", recordType: "expense", dateFrom: from, dateTo: to, label: "View expenses",
    ...(category && { categoryId: category.id }),
  });
  const income = Number(sales?._sum.amount ?? 0);
  const costs = Number(expenses?._sum.amount ?? 0);
  const metric = category ? "expenses in " + category.name
    : intent === "sales" ? "recorded sales" : intent === "expenses" ? "counted expenses" : "sales or counted expenses";
  let answer: string;
  if (!salesRecords && !expenseRecords) answer = "You have no " + metric + " for " + period.label + ".";
  else if (intent === "net") {
    const net = new Prisma.Decimal(income).sub(costs).toNumber();
    answer = "Your net for " + period.label + " is " + peso(net) + ". FinSight subtracts " + peso(costs) +
      " in counted expenses from " + peso(income) + " in sales.";
  } else {
    answer = "Your " + metric + " for " + period.label + " total " + peso(intent === "sales" ? income : costs) + ".";
  }
  return { intent, answer, period: period.label, actions, basis: { from, to, salesRecords, expenseRecords } };
}

export async function buildDirectReply(
  userId: number, profile: BusinessProfile, question: string, priorQuestions: string[], module: string,
  pagePeriod?: PeriodSelection | null,
): Promise<DirectReply | null> {
  if (profile.userId !== userId || profile.archivedAt) throw new ApiError(404, "Business profile not found");
  const text = normalize(question);
  if (/^(?:what is|why is|explain|show me) (?:my |the )?large[- ]expense threshold(?: for (?:my|this) (?:business|shop))?$/.test(text)) {
    return { intent: "settings:threshold", answer: "Your large-expense threshold is " +
      Number(profile.largeExpenseThresholdPercent) + "% for this business. You can check it in Business profile." };
  }
  if (/\b(?:funds|cash)\b/.test(text) && /\bnet\b/.test(text) && /\b(?:differ\w*|same|compare|why|versus|vs)\b/.test(text)) {
    return { intent: "funds:net", answer: "Net compares sales with counted expenses for the selected period. Available funds start with your opening balance and include owner deposits and confirmed sales, minus confirmed expenses since the balance date. An owner deposit increases funds without increasing sales." };
  }
  const impact = await impactReply(userId, profile.id, text, module);
  if (impact) return impact;
  const today = resolveBusinessToday(profile.timezone);
  const { topic, period: explicit } = resolveTopic(text, priorQuestions, today);
  const comparison = topic.match(/^(?:why|how) did (?:my )?([a-z][a-z &-]{0,79}?) (?:increase|decrease|change|go up|go down)$/);
  const requestedCategory = comparison?.[1] ??
    topic.match(/^(?:how much did (?:i|we) spend on|expenses in (?:the )?category) ([a-z][a-z &-]{0,79})$/)?.[1];
  const intent = requestedCategory ? "expenses" : simpleIntent(topic);
  if (!intent) return null;
  const todayKey = utcDateKey(today);
  if (intent === "funds") {
    if (explicit && explicit.label !== "today") return null;
    return fundsReply(userId, profile.id, today);
  }
  if (intent === "budget") {
    if (explicit && explicit.selection.kind !== "month") return null;
    const month = explicit?.selection.kind === "month" ? explicit.selection.month : todayKey.slice(0, 7);
    if (month > todayKey.slice(0, 7)) return null;
    return budgetReply(userId, profile.id, month);
  }
  const usePage = module === "Dashboard" || module === "Expense Insights";
  const period = explicit ?? questionPeriodFromSelection(usePage && pagePeriod ? pagePeriod : { kind: "rolling", days: 30 });
  const { start } = resolveReportingWindow(period.selection, today);
  if (start && start > today) return { intent: "future", answer: "That period hasn't started yet for this business." };
  if (requestedCategory) {
    const matches = await prisma.expenseCategory.findMany({
      where: { businessProfileId: profile.id, name: { equals: requestedCategory, mode: "insensitive" } },
      select: { id: true, name: true }, take: 2,
    });
    const category = matches[0];
    if (!category || matches.length !== 1) return null;
    return comparison ? categoryChange(profile.id, category, today, period)
      : totalsReply(profile.id, "expenses", today, period, category);
  }
  return intent === "categories" ? categoryReply(profile, today, period) : totalsReply(profile.id, intent, today, period);
}
