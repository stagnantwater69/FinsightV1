// Builds the CONTEXT block that every Ask FinSight message is grounded in.
//
// Two rules drive the design here:
//   1. Data is pulled fresh on every message, never cached from when the
//      drawer opened. If the owner records an expense mid-conversation and
//      then asks a follow-up, the follow-up sees it.
//   2. The AI is never asked to compute anything. Every number in the
//      context comes from the same deterministic services the screens use
//      (insights.service / dashboard.service) — the model's only job is to
//      put those numbers into plain language.

import { effectiveCostType } from "../lib/expenseCostBehavior";
import { Prisma, type BusinessProfile } from "@prisma/client";
import { prisma } from "../config/prisma";
import { extractScenario, type ExtractedScenario } from "../lib/scenario";
import { resolveBusinessToday, utcAddDays, utcDateKey, utcEndOfDay } from "../lib/dates";
import { dueStateOf } from "./recurringSchedule.service";
import { RUNTIME_DETECTION_CONFIG } from "./anomalyDetection/config";
import { COUNTED_EXPENSE } from "./financialPosition.service";
import { simulateReductionOpportunity, type ReductionSpec } from "./reductionOpportunity.service";
import {
  COMPLETENESS_CUE,
  HYPOTHETICAL_CUE,
  PURCHASE_WORD,
  RECURRING_CUE,
  recordedTransaction,
  reductionWhatIf,
  LOOKUP_CUE,
  type BreakdownIntent,
} from "../lib/chatIntents";
import { extractComparedMonths } from "../lib/questionPeriod";
import { resolveQuestion } from "../lib/questionResolution";
import { breakdownLines, breakdownTable, bucketDates, loadBreakdown, type AnswerTable, type Breakdown } from "./aiAnalytics.service";
import type { ToolCall } from "../lib/chatTools";
import { getDashboardSummary } from "./dashboard.service";
import { getExpenseBehavior, simulateSpendingImpact } from "./insights.service";
import { NOTICEABLE_BAND_FRACTION, type ImpactBand } from "./analysis.service";
import { resolveOperatingCalendar } from "./operatingCalendar.service";
import { confidenceReason, SUGGESTED_CHECK_CATALOGUE, type ReductionOpportunity } from "./reductionOpportunity.service";
import { calculateAvailableFundsForOwnedBusiness, type AvailableFundsCalculation } from "./financialPosition.service";
import type { OwnedBusinessContext } from "./ownedBusinessContext.service";
import { extractQuestionPeriod, questionPeriodFromSelection, type QuestionPeriod } from "../lib/questionPeriod";
import { resolveReportingWindow, windowDateFilter, type PeriodSelection } from "../lib/reportingPeriod";
import { amountFlagEvidence, plainFindingReasons } from "../lib/findingReasons";
import { ApiError } from "../middleware/error.middleware";
import { recordTag, tagFinancialFacts, type AnswerBasis, type ChatAction, type RecordReference } from "./aiAnswer.service";
import { logger } from "../config/logger";
import { BUDGET_HEADER, EVIDENCE_HEADER, promoteEvidence, starterSignalOf } from "../lib/askStarters";
import { getBudget } from "./budgetData.service";
import { getRecoveryTarget } from "./recoveryTarget.service";
import type { BudgetResult, BudgetStatus, CostBehavior } from "./budget.service";

export const INTERACTION_MODULES = [
  "Expense Insights",
  "Spending Impact",
  "Budget Target",
  "Dashboard",
  // The unified review queue's "Explain this flag" entry point. Context is the
  // owner's open findings and flagged records — bounded, server-derived
  // evidence only, per the strategy doc's rule that the model phrases
  // already-calculated facts rather than judging records itself.
  "Records Review",
] as const;
export type InteractionModule = (typeof INTERACTION_MODULES)[number];

// The period the drawer reasons over when the question doesn't name one.
const DEFAULT_PERIOD_DAYS = 30;
const TOP_CATEGORIES_IN_SNAPSHOT = 5;
const LARGEST_EXPENSES_IN_SNAPSHOT = 5;
// How far ahead, and how many, owner-declared repeating payments are listed.
const UPCOMING_PAYMENT_DAYS = 30;
const MAX_UPCOMING_PAYMENTS = 6;
const RECENT_ACTIVITY_DAYS = 7;
const MAX_UNREAD_ALERTS = 3;
const TOP_VENDORS = 5;
const MAX_COMPARED_CATEGORIES = 12;
const MAX_RECURRING_CANDIDATES = 3;
const MAX_RECURRING_ACTIONS = 2;
const DASHBOARD_NET_HEADER = "=== DASHBOARD NET (";
const MAX_NET_REVIEW_CATEGORIES = 3;
// Both spellings exist: receipts file into "Uncategorized", CSV imports into "Uncategorised".
const UNCATEGORISED_NAMES = ["Uncategorized", "Uncategorised"];
export const MAX_AI_CONTEXT_BYTES = 24_000;
export const MAX_AI_ANALYSIS_CATEGORIES = 25;
export const MAX_AI_INSUFFICIENT_HISTORY_CATEGORIES = 20;
const CONTEXT_OMISSION_NOTICE = "[Additional lower-priority context omitted to fit the request budget.]";
// Recent days the completeness check looks at for missing sales.
const COMPLETENESS_DAYS = 7;

// ============================================================
// Per-message loaders
// ============================================================
//
// The snapshot and the detail blocks legitimately need some of the SAME
// server-computed figures (expense behaviour). Before the
// Dashboard was widened each context used a given figure once, so fetching it
// per block cost nothing; a Dashboard message now assembles four blocks on top
// of the snapshot and would otherwise pay for the same expensive reads twice
// on a billed, latency-sensitive path.
//
// These loaders exist so blocks SHARE one in-flight promise instead of issuing
// their own query. Two properties are load-bearing:
//
//   - Memoization is scoped to a single buildModuleContext call and dies with
//     it. A process-wide cache would break rule 1 at the top of this file:
//     every message is grounded in data read fresh at that moment, so an
//     owner who records an expense mid-conversation sees it in the next reply.
//   - Sharing must not serialize anything. Each block calls its loader
//     synchronously before its first await, so the first caller starts the
//     query and every later caller awaits that same promise inside the one
//     Promise.all wave — nobody waits for another block to finish.
type ExpenseBehavior = Awaited<ReturnType<typeof getExpenseBehavior>>;

interface ContextLoaders {
  behavior: () => Promise<ExpenseBehavior>;
}

function once<T>(load: () => Promise<T>): () => Promise<T> {
  let inFlight: Promise<T> | undefined;
  // Caches the PROMISE, not the resolved value, so callers in the same wave
  // share one query rather than racing to start a second one.
  return () => (inFlight ??= load());
}

/**
 * The records this message's context mentions, keyed by the tag the model is
 * told to cite. aiAnswer.service resolves the model's tags against THIS map
 * only, so a link can only ever open a record the server itself put in front
 * of the model — from this owner's own business profile, on this message.
 */
export class ReferenceRegistry {
  readonly entries = new Map<string, RecordReference>();

  tag(
    recordType: "expense" | "sales",
    record: { id: number; description: string; amount: unknown; date: Date },
  ): string {
    const tag = recordTag(recordType, record.id);
    if (!this.entries.has(tag)) {
      this.entries.set(tag, {
        kind: "record",
        recordType,
        id: record.id,
        label: record.description.slice(0, 80),
        amount: Number(record.amount),
        date: utcDateKey(record.date),
      });
    }
    return tag;
  }
}

/**
 * What a chat can be about, beyond its module: the one flag or record the
 * owner opened it from. Validated against the owner's business profile on
 * every message; see `focusLines`.
 */
export type ChatFocus =
  | { kind: "finding"; findingId: number }
  | { kind: "record"; recordType: "expense" | "sales"; recordId: number };

/**
 * Screens whose figures follow the page's period selector. Budget Target's
 * chat figures stay month to date, Spending Impact simulates a purchase, and
 * Records Review is about one flag.
 */
const PAGE_PERIOD_MODULES = new Set<InteractionModule>(["Dashboard", "Expense Insights"]);

function periodSelectionOf(period: QuestionPeriod | null): number | PeriodSelection {
  return period?.selection ?? DEFAULT_PERIOD_DAYS;
}

function periodLabelOf(period: QuestionPeriod | null): string {
  return period?.label ?? `last ${DEFAULT_PERIOD_DAYS} days`;
}

/** The same window the period label names, as a record date filter. */
function periodDateFilter(period: QuestionPeriod | null, today: Date) {
  const selection = period?.selection ?? { kind: "rolling" as const, days: DEFAULT_PERIOD_DAYS };
  return windowDateFilter(resolveReportingWindow(selection, today), today);
}

function loadExpenseBehaviorForContext(
  userId: number,
  businessProfileId: number,
  period: number | PeriodSelection,
) {
  return getExpenseBehavior(userId, businessProfileId, period, undefined, {
    maximumAnalysisCategories: MAX_AI_ANALYSIS_CATEGORIES,
  });
}

export function contextWithinBudget(
  priorityLines: readonly string[],
  requiredTailLines: readonly string[],
  maximumBytes = MAX_AI_CONTEXT_BYTES,
): string {
  const selected: string[] = [];
  let omitted = false;
  for (let index = 0; index < priorityLines.length; index += 1) {
    const hasMore = index < priorityLines.length - 1;
    const candidate = [
      ...selected,
      priorityLines[index]!,
      ...(hasMore ? [CONTEXT_OMISSION_NOTICE] : []),
      ...requiredTailLines,
    ].join("\n");
    if (Buffer.byteLength(candidate, "utf8") > maximumBytes) {
      omitted = true;
      break;
    }
    selected.push(priorityLines[index]!);
  }

  if (selected.length < priorityLines.length) omitted = true;
  const context = [...selected, ...(omitted ? [CONTEXT_OMISSION_NOTICE] : []), ...requiredTailLines].join("\n");
  if (Buffer.byteLength(context, "utf8") <= maximumBytes) return context;

  let bounded = "";
  let boundedBytes = 0;
  for (const character of context) {
    const characterBytes = Buffer.byteLength(character, "utf8");
    if (boundedBytes + characterBytes > maximumBytes) break;
    bounded += character;
    boundedBytes += characterBytes;
  }
  return bounded;
}

function peso(n: number): string {
  return `PHP ${n.toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fundsBreakdown({ baselineAmount, ownerFundsAdded = 0, confirmedSalesAdded, confirmedExpensesDeducted }: AvailableFundsCalculation): string {
  return [
    `${peso(baselineAmount)} opening balance`,
    ownerFundsAdded > 0 ? `plus ${peso(ownerFundsAdded)} added by the owner` : null,
    `plus ${peso(confirmedSalesAdded)} confirmed sales`,
    `minus ${peso(confirmedExpensesDeducted)} confirmed expenses`,
  ].filter(Boolean).join(", ");
}

function profileLines(profile: BusinessProfile): string[] {
  return [
    "=== BUSINESS PROFILE ===",
    `Name: ${profile.name} (${profile.type})`,
    `Opening balance: ${peso(Number(profile.availableFunds))} (baseline date ${utcDateKey(profile.availableFundsBaselineDate)})`,
    profile.expectedMonthlyExpenses === null
      ? "Starting monthly expense estimate: not set (the owner chose \"I'm not sure yet\"). Do not state or assume a monthly expense figure."
      : `Starting monthly expense estimate: ${peso(Number(profile.expectedMonthlyExpenses))}${
        profile.expectedMonthlyExpensesSourceMonth
          ? ` (the owner adopted their ${profile.expectedMonthlyExpensesSourceMonth.toISOString().slice(0, 7)} confirmed expenses as this estimate)`
          : ""
      }`,
    `Operating days per month: ${profile.operatingDays}`,
    `Owner's large-expense threshold: ${Number(profile.largeExpenseThresholdPercent)}%`,
  ];
}

// ============================================================
// General financial snapshot (B4)
// ============================================================
//
// Needed because "suggest ways to cut costs" and "interpret this scenario"
// can't be answered from one screen's numbers. Without this the model has
// no choice but to produce filler like "reduce unnecessary spending".
//
// `loaders` is optional and defaults to fetching everything itself, so the
// exported signature stays source-compatible for any caller that doesn't
// participate in a shared per-message wave.
export async function buildFinancialSnapshot(
  userId: number,
  profile: BusinessProfile,
  today: Date,
  loaders?: Partial<ContextLoaders>,
  options: { refs?: ReferenceRegistry; period?: QuestionPeriod | null } = {}
): Promise<string[]> {
  const refs = options.refs ?? new ReferenceRegistry();
  const period = options.period ?? null;
  const ownedContext = { userId, profile } as OwnedBusinessContext;
  const periodWhere = { businessProfileId: profile.id, date: periodDateFilter(period, today) };
  const [
    behavior, availableFunds, flaggedExpenses, duplicateCount, largestExpenses, periodSales,
    bestSalesDay, weakestSalesDay, expensesNeedingReview, salesNeedingReview,
  ] = await Promise.all([
    (loaders?.behavior ?? (() => loadExpenseBehaviorForContext(userId, profile.id, periodSelectionOf(period))))(),
    calculateAvailableFundsForOwnedBusiness(ownedContext, today),
    prisma.expenseRecord.findMany({
      where: { businessProfileId: profile.id, largeExpenseFlag: true, date: { lte: utcEndOfDay(today) } },
      orderBy: { date: "desc" },
      take: 5,
      include: { category: true },
    }),
    prisma.expenseRecord.count({ where: { businessProfileId: profile.id, duplicateStatus: "Flagged" } }),
    prisma.expenseRecord.findMany({
      where: periodWhere,
      orderBy: [{ amount: "desc" }, { id: "desc" }],
      take: LARGEST_EXPENSES_IN_SNAPSHOT,
      select: { id: true, description: true, amount: true, date: true, category: { select: { name: true } } },
    }),
    // Every sales record in the window, the same rule the Dashboard total uses.
    prisma.salesReferenceRecord.aggregate({ where: periodWhere, _sum: { amount: true }, _count: { _all: true } }),
    // Days are totalled by the database; "take" keeps an all-time question to one row each.
    prisma.salesReferenceRecord.groupBy({
      by: ["date"], where: periodWhere, _sum: { amount: true }, orderBy: [{ _sum: { amount: "desc" } }, { date: "desc" }], take: 1,
    }),
    prisma.salesReferenceRecord.groupBy({
      by: ["date"], where: periodWhere, _sum: { amount: true }, orderBy: [{ _sum: { amount: "asc" } }, { date: "desc" }], take: 1,
    }),
    prisma.expenseRecord.count({ where: { businessProfileId: profile.id, reviewStatus: "Needs Review" } }),
    prisma.salesReferenceRecord.count({ where: { businessProfileId: profile.id, reviewStatus: "Needs Review" } }),
  ]);

  const lines = ["", `=== FINANCIAL SNAPSHOT (${periodLabelOf(period)}) ===`];

  lines.push(
    `Current recorded funds: ${peso(availableFunds.calculatedAmount)} as of ${availableFunds.asOfDate}`,
    `Funds calculation: ${fundsBreakdown(availableFunds)}.`,
    // Without this, Fin set all-time profit against funds and invented a reason for the gap.
    `Current recorded funds count only records dated from the opening balance date, ${availableFunds.baselineDate}, onward. ` +
      "They are not sales minus expenses for this period or for all time, so never compare them with period totals or explain a difference between the two.",
  );

  const totalCurrent = behavior.totals.current;
  const totalPrevious = behavior.totals.previous;

  if (totalCurrent === 0 && totalPrevious === 0) {
    lines.push("No expense records in this period, so there is no spending pattern to describe yet.");
  } else {
    lines.push(`Total recorded expenses this period: ${peso(totalCurrent)}`);
    lines.push(
      totalPrevious > 0
        ? `Previous equivalent period: ${peso(totalPrevious)} — overall spending is ${
            totalCurrent > totalPrevious ? "UP" : totalCurrent < totalPrevious ? "DOWN" : "FLAT"
          } by ${peso(Math.abs(totalCurrent - totalPrevious))}.`
        : "No expenses in the previous equivalent period, so there is no trend to compare against."
    );
    if (behavior.categoryTrends.length === 0) {
      lines.push("", "No category detail is available within the bounded analysis window.");
    } else {
      lines.push("", `Top spending categories this period (highest first, with period-over-period change):`);
      for (const t of behavior.categoryTrends.slice(0, TOP_CATEGORIES_IN_SNAPSHOT)) {
        const share = totalCurrent > 0 ? ((t.current / totalCurrent) * 100).toFixed(1) : "0.0";
        const change =
          t.percentChange === null
            ? "new this period, no prior baseline"
            : `${t.direction} ${Math.abs(t.percentChange).toFixed(1)}% vs. previous period (was ${peso(t.previous)})`;
        lines.push(`- ${t.categoryName}: ${peso(t.current)} — ${share}% of period expenses, ${change}`);
      }
      // One line per category, not one shared line: the answer check binds a
      // figure to the words before it on its own line.
      const rest = behavior.categoryTrends.slice(TOP_CATEGORIES_IN_SNAPSHOT);
      if (rest.length > 0) {
        lines.push("", "Other categories this period:");
        for (const t of rest) lines.push(`- ${t.categoryName}: ${peso(t.current)} (was ${peso(t.previous)})`);
      }
      const omittedCategories = behavior.analysisCoverage?.omittedCategoryCount ?? 0;
      if (omittedCategories > 0) {
        lines.push(`- ${omittedCategories} smaller categor${omittedCategories === 1 ? "y is" : "ies are"} not listed.`);
      }
    }
  }

  if (largestExpenses.length > 0) {
    lines.push("", "Largest expense records dated in this period (highest first):");
    for (const e of largestExpenses) {
      lines.push(
        `- "${e.description}" ${peso(Number(e.amount))} on ${utcDateKey(e.date)} (${e.category.name}) ${refs.tag("expense", e)}`
      );
    }
  }

  lines.push(
    "",
    periodSales._count._all > 0
      ? `Sales recorded this period: ${peso(Number(periodSales._sum.amount ?? 0))} across ${periodSales._count._all} sales record(s)`
      : "No sales records are dated in this period."
  );
  // "Is my business doing well?" turns on sales minus expenses, which Fin may
  // not work out itself. Computed here so it can be quoted, not estimated.
  const salesTotal = Number(periodSales._sum.amount ?? 0);
  if (salesTotal > 0 && totalCurrent > 0) {
    const left = salesTotal - totalCurrent;
    lines.push(
      left >= 0
        ? `Money left after counted expenses this period (sales minus counted expenses): ${peso(left)}`
        : `Counted expenses were more than sales this period, by ${peso(-left)}`,
      `Counted expenses as a share of sales this period: ${((totalCurrent / salesTotal) * 100).toFixed(1)}%`,
    );
  }
  const best = bestSalesDay[0];
  const weakest = weakestSalesDay[0];
  if (best && weakest && utcDateKey(best.date) !== utcDateKey(weakest.date)) {
    lines.push(
      `Best sales day this period: ${utcDateKey(best.date)} with ${peso(Number(best._sum.amount ?? 0))}`,
      `Lowest sales day this period (among days with sales recorded): ${utcDateKey(weakest.date)} with ${peso(Number(weakest._sum.amount ?? 0))}`,
    );
  }

  lines.push(
    "",
    `Records waiting for the owner's review (Needs review): ${expensesNeedingReview} expense record(s), ${salesNeedingReview} sales record(s).`
  );

  lines.push("", "Records currently carrying flags:");
  if (flaggedExpenses.length === 0 && duplicateCount === 0) {
    lines.push("- none.");
  } else {
    for (const e of flaggedExpenses) {
      lines.push(
        `- large-expense flag: "${e.description}" ${peso(Number(e.amount))} on ${utcDateKey(e.date)} (${e.category.name}) ${refs.tag("expense", e)}`
      );
    }
    if (duplicateCount > 0) {
      lines.push(`- ${duplicateCount} expense record(s) flagged as a possible duplicate.`);
    }
  }

  const meaning = snapshotMeaning({
    totalCurrent,
    totalPrevious,
    salesTotal,
    trends: behavior.categoryTrends,
    needsReview: expensesNeedingReview + salesNeedingReview,
    flagged: flaggedExpenses.length + duplicateCount,
  });
  lines.push(...meaning);
  return lines;
}

/**
 * Plain-language readings FinSight works out itself, so Fin can say what the
 * figures mean without doing arithmetic. Number-free on purpose: the answer
 * check binds every figure to a fact line, and these lines are not facts.
 */
export function snapshotMeaning(input: {
  totalCurrent: number;
  totalPrevious: number;
  salesTotal: number;
  trends: ReadonlyArray<{ categoryName: string; current: number; previous: number }>;
  needsReview: number;
  flagged: number;
}): string[] {
  const lines: string[] = [];
  if (input.totalPrevious > 0 && input.totalCurrent !== input.totalPrevious) {
    const up = input.totalCurrent > input.totalPrevious;
    const driver = [...input.trends]
      .filter((t) => (up ? t.current > t.previous : t.current < t.previous))
      .sort((a, b) => Math.abs(b.current - b.previous) - Math.abs(a.current - a.previous))[0];
    lines.push(`What it means: spending is ${up ? "higher" : "lower"} than the previous equivalent period` +
      (driver ? `, and ${driver.categoryName} changed the most in that direction.` : "."));
  }
  if (input.salesTotal > 0 && input.totalCurrent > 0) {
    lines.push(input.salesTotal >= input.totalCurrent
      ? "What it means: sales recorded this period covered the counted expenses."
      : "What it means: counted expenses were more than sales recorded this period. Worth checking: whether some sales are not recorded yet, or which categories drove the spending.");
  }
  if (input.needsReview > 0) {
    lines.push("Worth checking: some records are waiting in Needs review; settling them makes these figures more reliable.");
  }
  if (input.flagged > 0) {
    lines.push("Worth checking: some expense records carry a flag. A flag means worth a look, not that something is wrong.");
  }
  return lines.length > 0 ? ["", "What these figures mean (worked out by FinSight; reuse this wording, add no figures to it):", ...lines.map((l) => `- ${l}`)] : [];
}

// ============================================================
// Module-specific context
// ============================================================

async function expenseInsightsLines(
  userId: number,
  profile: BusinessProfile,
  loadBehavior?: () => Promise<ExpenseBehavior>,
  refs: ReferenceRegistry = new ReferenceRegistry()
): Promise<string[]> {
  const [behavior, findings] = await Promise.all([
    (loadBehavior ?? (() => loadExpenseBehaviorForContext(userId, profile.id, DEFAULT_PERIOD_DAYS)))(),
    prisma.anomalyFinding.findMany({
      where: { businessProfileId: profile.id, status: "OPEN" },
      orderBy: [{ severity: "desc" }, { detectedAt: "desc" }],
      take: 10,
      include: { expenseRecord: { select: { id: true, description: true, amount: true, date: true } } },
    }),
  ]);
  const lines = ["", "=== EXPENSE BEHAVIOR DETAIL ==="];

  lines.push("Unusual expenses flagged this period (statistical outliers vs. that category's own history):");
  if (behavior.unusualExpenses.length === 0) {
    lines.push("- none flagged.");
  } else {
    for (const u of behavior.unusualExpenses) {
      lines.push(
        `- "${u.description}" ${peso(u.amount)} on ${utcDateKey(u.date)} in ${u.categoryName} — ` +
          `that category normally averages ${peso(u.categoryMean)} ${refs.tag("expense", u)}`
      );
    }
  }

  const totalInsufficient = behavior.analysisCoverage?.insufficientHistoryCategoryCount
    ?? behavior.insufficientHistoryCategories.length;
  if (totalInsufficient > 0) {
    const insufficient = [...behavior.insufficientHistoryCategories].sort(
      (left, right) => left.categoryName.localeCompare(right.categoryName) || left.categoryId - right.categoryId,
    );
    const visible = insufficient.slice(0, MAX_AI_INSUFFICIENT_HISTORY_CATEGORIES);
    const omitted = Math.max(0, totalInsufficient - visible.length);
    lines.push(
      "",
      "Categories with too few records to check for unusual spending yet: " +
        (visible.length > 0
          ? visible.map((c) => `${c.categoryName} (${c.historyCount} record(s))`).join(", ")
          : "none from the analyzed set") +
        (omitted > 0 ? `. ${omitted} additional categor${omitted === 1 ? "y was" : "ies were"} omitted.` : "")
    );
  }

  lines.push("", "Open explainable findings awaiting owner review:");
  if (findings.length === 0) {
    lines.push("- none.");
  } else {
    for (const finding of findings) {
      const reasons = plainFindingReasons(finding.reasons);
      const tag = finding.expenseRecord ? ` ${refs.tag("expense", finding.expenseRecord)}` : "";
      lines.push(`- [${finding.severity}] ${finding.title}: ${reasons.join("; ") || "No additional reason recorded."}${tag}`);
    }
    lines.push("These findings mean unusual or worth reviewing, not confirmed fraud or wrongdoing.");
    lines.push("Worth checking: open each finding and mark it as expected or unusual, so FinSight learns what is normal for this business.");
  }

  return lines;
}

const BUDGET_STATUS_WORDS: Record<BudgetStatus, string> = {
  over: "over budget",
  at_risk: "may go over budget",
  on_track: "on track",
  no_budget: "no budget set",
};
const BUDGET_STATUS_ORDER: Record<BudgetStatus, number> = { over: 0, at_risk: 1, on_track: 2, no_budget: 3 };
/** Categories listed in the budget block; the rest are counted in one line. */
const MAX_BUDGET_CATEGORIES = 8;

/**
 * This month's Budget target, the same figures the Budget target page shows.
 * One figure per line, each line naming its category, so the answer check can
 * bind every amount to its own subject.
 */
async function budgetLines(userId: number, profile: BusinessProfile): Promise<string[]> {
  return budgetContextLines(await getBudget(userId, profile.id));
}

export function budgetContextLines(b: BudgetResult & Pick<Awaited<ReturnType<typeof getBudget>>, "suggestedTransfer">): string[] {
  const lines = ["", BUDGET_HEADER, `Day ${b.daysElapsed} of ${b.daysInMonth} in ${b.month}.`];
  if (b.total.budget <= 0 && !b.categories.some(c => c.overridden)) {
    lines.push(
      b.basis.months.length === 0
        ? "No budget yet: there are no finished months with confirmed expense records to suggest one. What it means: the owner can type a budget per category on the Budget target page."
        : "No budget yet. What it means: the owner can set one per category on the Budget target page.",
      `Spent so far this month: ${peso(b.total.spent)}`,
    );
    return lines;
  }
  lines.push(
    `Budget for this month: ${peso(b.total.budget)}`,
    `Spent so far this month: ${peso(b.total.spent)}`,
    `${b.total.remaining >= 0 ? "Budget left before reservations" : "Spent over this month's budget"}: ${peso(Math.abs(b.total.remaining))}`,
    `Projected spending by month end at this pace: ${peso(b.total.projected)}`,
    `Overall: ${BUDGET_STATUS_WORDS[b.total.status]}`,
    b.basis.months.length > 0
      ? `Suggested amounts are the average of ${b.basis.months.length} finished month(s) (${b.basis.months.join(", ")}); the owner may have changed some.`
      : "The owner typed this budget; there are no finished months to average yet.",
  );
  const room = b.availability;
  if (room?.status === "ready" && room.available !== null) {
    lines.push(
      `Protected category balances including known bills: ${peso(room.protectedAmount)}`,
      `Available for everyday expenses within the budget: ${peso(room.available)}`,
    );
    if (room.billCoverage === "included") lines.push(`Unpaid scheduled bills already included: ${peso(room.billsTotal)}`);
    if (room.billCoverage === "disabled") lines.push("The estimate uses category balances only. Scheduled bills were not checked.");
    if (room.shortfall) lines.push(`Budget shortfall after reservations: ${peso(room.shortfall)}`);
    if (room.dailyAmount !== null) {
      lines.push(`Per ${room.dayBasis} day after today (${room.daysRemaining} left): ${peso(room.dailyAmount)}`);
    }
    const move = b.suggestedTransfer;
    if (move) {
      const from = b.categories.find(c => c.categoryId === move.fromCategoryId);
      const to = b.categories.find(c => c.categoryId === move.toCategoryId);
      if (from && to) {
        lines.push(`Proposed budget transfer requiring owner approval: ${peso(move.amount)} from ${from.name} to ${to.name}. This leaves the monthly limit unchanged.`);
      }
    }
  } else if (room?.status === "review" || room?.status === "unavailable") {
    lines.push("Everyday allowance unavailable. Check scheduled bills before suggesting a spending amount.");
  }
  if (b.basis.capped) lines.push(`Variable budget suggestions were lowered using usual monthly sales of ${peso(b.basis.avgSales)}.`);
  const ranked = b.categories
    .filter((c) => c.budget > 0 || c.spent > 0)
    .sort((x, y) => BUDGET_STATUS_ORDER[x.status] - BUDGET_STATUS_ORDER[y.status] || y.spent - x.spent);
  lines.push("By category, most urgent first:");
  for (const c of ranked.slice(0, MAX_BUDGET_CATEGORIES)) {
    if (c.status === "no_budget") {
      // New spending with nothing to compare against: no "over budget" line.
      lines.push(
        `- ${c.name} (${BUDGET_COST_TYPES[c.costBehavior]}): ${BUDGET_STATUS_WORDS[c.status]}`,
        `- ${c.name} spent so far: ${peso(c.spent)}`,
      );
      continue;
    }
    lines.push(
      `- ${c.name} (${BUDGET_COST_TYPES[c.costBehavior]}): ${BUDGET_STATUS_WORDS[c.status]}`,
      `- ${c.name} budget: ${peso(c.budget)}`,
      `- ${c.name} spent so far: ${peso(c.spent)}`,
      `- ${c.name} ${c.remaining >= 0 ? "left to spend" : "spent over budget"}: ${peso(Math.abs(c.remaining))}`,
      `- ${c.name} projected by month end: ${peso(c.projected)}`,
    );
  }
  if (ranked.length > MAX_BUDGET_CATEGORIES) lines.push(`- ${ranked.length - MAX_BUDGET_CATEGORIES} more categories are not listed here; all are on the Budget target page.`);
  if (b.advice.length > 0) {
    lines.push("Worth checking (FinSight's own tips from these figures):");
    for (const tip of b.advice) lines.push(`- ${tip.message}`);
  }
  if (b.nextMonth.total > 0) {
    lines.push(`Suggested budget for ${b.nextMonth.month}${b.nextMonth.estimate ? " (an estimate while this month is still running)" : ""}: ${peso(b.nextMonth.total)}`);
  }
  lines.push("FinSight calculated these figures. Use them as given; do not add or subtract them yourself.");
  return lines;
}

const BUDGET_COST_TYPES: Record<CostBehavior, string> = {
  FIXED: "fixed bill",
  VARIABLE: "variable cost",
  MIXED: "mixed cost",
  UNCLASSIFIED: "cost type not set",
};

const IMPACT_BAND_REASON: Record<ImpactBand, string> = {
  "High Impact": "Why: FinSight marks this purchase as High Impact because its share of available funds is above your High Impact threshold. Worth checking: whether the money left would still cover the bills and stock you still need to pay for.",
  "Noticeable Impact": "Why: FinSight marks this purchase as Noticeable Impact because its share of available funds is at or above where Noticeable Impact starts, but not above your High Impact threshold.",
  "Low Impact": "Why: FinSight marks this purchase as Low Impact because its share of available funds is below where Noticeable Impact starts.",
};

export async function spendingImpactLines(
  userId: number,
  profile: BusinessProfile,
  scenario: ExtractedScenario
): Promise<string[]> {
  const lines = ["", "=== SPENDING IMPACT ==="];

  if (scenario.amount === null) {
    lines.push(
      `An expense is treated as High Impact once it exceeds ${Number(
        profile.largeExpenseThresholdPercent
      )}% of available business funds, Noticeable Impact from ${(
        Number(profile.largeExpenseThresholdPercent) * NOTICEABLE_BAND_FRACTION
      ).toFixed(1)}% up to that, and Low Impact below.`
    );
    if (scenario.looksLikeScenario) {
      lines.push(
        "",
        "IMPORTANT: this message describes a planned purchase but no amount could be read from it. Do NOT estimate, assume, or invent an amount. Ask the owner what amount they have in mind, in one short question."
      );
    } else {
      lines.push(
        "",
        "No planned amount was given in this message. If the question needs one, ask for it rather than assuming a figure."
      );
    }
    return lines;
  }

  // The numbers below come from the same deterministic simulator the
  // Spending Impact screen uses — the model is describing a computed
  // result, not producing one.
  const impact = await simulateSpendingImpact(userId, profile.id, scenario.amount, DEFAULT_PERIOD_DAYS);
  const percentText = Number.isFinite(impact.percentOfFunds)
    ? `${impact.percentOfFunds.toFixed(1)}%`
    : impact.funds.before < 0
      ? "not defined because the recorded balance is already below zero"
      : "not defined because the recorded balance is zero";
  const balanceStateLine = impact.funds.before < 0
    ? "- The recorded balance is already below zero before this planned purchase."
    : impact.funds.before === 0
      ? "- No recorded funds are available before this planned purchase."
      : null;
  const thresholdLine = impact.funds.before > 0
    ? `- Impact band: ${impact.impactBand} (owner's threshold for High Impact is ${impact.thresholdPercent}% of available funds, i.e. ${peso(impact.thresholdAmount)})`
    : `- Impact band: ${impact.impactBand}. The threshold amount is ${peso(impact.thresholdAmount)} because there are no spendable funds.`;

  lines.push(
    "FinSight has already calculated this scenario. Use these exact figures; do not recalculate or round them differently:",
    `- Planned amount detected: ${peso(impact.plannedAmount)}${scenario.label ? ` (described as "${scenario.label}")` : ""}`,
    `- Available business funds before: ${peso(impact.funds.before)}`,
    `- Available business funds after: ${peso(impact.funds.after)} would remain after this purchase`,
    `- Available funds were calculated from ${fundsBreakdown(impact.availableFundsCalculation)}`,
    ...(balanceStateLine ? [balanceStateLine] : []),
    `- Share of available funds used: ${percentText}${Number.isFinite(impact.percentOfFunds) ? " of your available funds would be used by this purchase" : ""}`,
    thresholdLine,
    // Number-free on purpose: the model can reuse the "why" without a figure the checker would have to bind.
    ...(impact.funds.before > 0 && Number.isFinite(impact.percentOfFunds) ? [IMPACT_BAND_REASON[impact.impactBand]] : []),
    // The screen's gauge shows where Noticeable starts; "why is this noticeable?" answers need it too.
    ...(impact.funds.before > 0
      ? [`- Noticeable Impact starts at ${(impact.thresholdPercent * NOTICEABLE_BAND_FRACTION).toFixed(1)}% of available funds, i.e. ${peso(impact.funds.before * impact.thresholdPercent * NOTICEABLE_BAND_FRACTION / 100)}`]
      : []),
    `- Recorded expenses this period before: ${peso(impact.periodExpenses.before)}`,
    `- Recorded expenses this period if this is included: ${peso(impact.periodExpenses.after)}`,
    impact.exceedsFunds
      ? "- This amount exceeds the spendable funds on record."
      : impact.plannedAmount === 0
        ? "- The planned amount is zero, so it does not change the recorded balance."
        : "- This amount stays within the available business funds on record.",
    "",
    "Describe this result in plain language. This what-if check was not saved, and it does not tell the owner whether to go ahead with the purchase. Do not give a verdict on whether they should buy it."
  );

  if (scenario.label) {
    lines.push(
      `You may refer to the item as "${scenario.label}". Do not claim to know a category for it unless one of the owner's real categories in the snapshot above obviously matches. You have not been given a category assignment.`
    );
  }

  return lines;
}

// ============================================================
// Selected reduction opportunity (Ask FinSight integration — plan §11)
// ============================================================
//
// The opportunity itself was computed deterministically by
// reductionOpportunity.service (Phases 1-2) on an earlier, separate request.
// This function does NOT recompute anything; it only renders the SAME
// structured object the card already showed the owner into context lines,
// exactly the way spendingImpactLines renders an already-computed
// simulateSpendingImpact result rather than asking the model to produce one.
//
// Trust note: the object arrives from the client (echoing what the
// reduction-opportunities endpoint returned earlier in this session), the
// same trust boundary askSchema's `context` override already documents —
// it only steers the wording of THIS owner's own conversation about their
// own business, it grants no data access requireOwnedBusinessProfile didn't
// already grant, and it is never used to calculate anything. suggestedChecks
// is filtered back against the real controlled catalogue (§9.4) rather than
// trusted verbatim, since that is the one field this function turns into an
// imperative "do this" instruction to the model.
export function reductionOpportunityLines(opportunity: ReductionOpportunity): string[] {
  const ev = opportunity.evidence;
  const lines = ["", "=== SELECTED REDUCTION OPPORTUNITY (from the Expense Insights card the owner opened) ==="];

  lines.push(
    `Category: ${opportunity.categoryName}`,
    `Opportunity type: ${opportunity.type}`,
    `Priority: ${opportunity.priority} — Confidence: ${opportunity.confidence}`,
    // Recomputed from the structured evidence, never an echoed sentence.
    `Why this confidence (FinSight's own rule, quote it when asked how sure FinSight is): ${confidenceReason(opportunity)}`,
    `Observation (already decided by FinSight's deterministic rules, not by you): ${opportunity.observation}`,
    `Why the rule selected it: ${opportunity.rationale}`
  );

  lines.push(
    "",
    "Evidence behind this opportunity. These are the ONLY figures for this opportunity — do not compute, estimate, or imply a savings amount from them:",
    `- Current-period category total: ${peso(ev.currentAmount)}`,
    ev.previousAmount === null
      ? "- No previous-period baseline for this category."
      : `- Previous-period category total: ${peso(ev.previousAmount)}`,
    ev.changeAmount === null || ev.changePercent === null
      ? "- No period-over-period change figure is available."
      : `- Change vs. previous period: ${peso(Math.abs(ev.changeAmount))} (${ev.changePercent >= 0 ? "up" : "down"} ${Math.abs(ev.changePercent).toFixed(1)}%)`,
    `- Share of this period's total expenses: ${ev.expenseSharePercent.toFixed(1)}%`,
    `- Records counted this period: ${ev.recordCount}`,
    `- Unusual records flagged in this category: ${ev.unusualRecordCount}`,
    `- Possible duplicates flagged in this category: ${ev.possibleDuplicateCount}`,
    `- Related records linked from the card: ${opportunity.relatedRecordIds.length} (you were not given their individual line items — do not describe specific records beyond the counts above)`
  );

  // Re-validated against the real catalogue rather than trusted verbatim —
  // see the trust note above. A tampered or stale entry is dropped, not
  // repaired, so the model never sees wording FinSight didn't author.
  const controlledChecks = new Set(SUGGESTED_CHECK_CATALOGUE[opportunity.type]);
  const checks = opportunity.suggestedChecks.filter((c) => controlledChecks.has(c));
  lines.push("", "Suggested checks already produced by FinSight's rule catalogue (turn these into a short checklist if asked what to check first — do not invent additional checks):");
  if (checks.length === 0) {
    lines.push("- none carried over from the card; if asked, say you don't have specific checks for this one.");
  } else {
    for (const c of checks) lines.push(`- ${c}`);
  }

  if (opportunity.limitations.length > 0) {
    lines.push("", "Limitations already disclosed on the card — repeat these where relevant instead of implying more certainty than FinSight has:");
    for (const l of opportunity.limitations) lines.push(`- ${l}`);
  }

  lines.push(
    "",
    "STRICT RULES for this opportunity, in addition to your standing rules above:",
    "- This is a review prompt, not a verdict. Never say this expense is unnecessary, wasteful, an error, or wrongdoing — a flag only means \"worth checking\", and a large or growing category can still be a necessary one.",
    "- Do NOT produce, estimate, or imply a peso savings figure for this opportunity. No reduction simulation has been run — only say a simulated figure exists if one is literally present in this context.",
    "- Do NOT recommend a supplier or alternative vendor, and do NOT claim or imply a market price or a fair price for anything.",
    "- Do NOT re-rank this opportunity against others or suggest a different one is more important — FinSight's ranking already decided that; explain the one selected above only.",
    "- If the owner asks something this context cannot answer (e.g. what caused a specific record), say so and point them to the suggested checks rather than guessing."
  );

  return lines;
}

async function dashboardNetLines(
  businessProfileId: number,
  period: QuestionPeriod | null,
  summary: Awaited<ReturnType<typeof getDashboardSummary>>,
): Promise<string[]> {
  const { totalSalesReference: sales, totalExpenses: expenses } = summary.overview;
  const net = new Prisma.Decimal(sales).sub(expenses).toNumber();
  const previous = summary.periodComparison;
  const comparison = previous && (previous.sales.previous !== 0 || previous.expenses.previous !== 0) ? previous : null;
  const lines = [
    "",
    `${DASHBOARD_NET_HEADER}${periodLabelOf(period)}) ===`,
    `Net (sales minus counted expenses): ${peso(net)}`,
    `Sales recorded in this period: ${peso(sales)}`,
    `Counted expenses recorded in this period: ${peso(expenses)}`,
  ];

  if (net < 0) lines.push(`Net shortfall (expenses exceeded sales by): ${peso(-net)}`);

  if (comparison) {
    const changeText = (amount: number) => amount < 0
      ? `${peso(amount)} (decreased by ${peso(-amount)})`
      : peso(amount);
    lines.push(
      `Previous period: ${comparison.previousStart} to ${comparison.previousEnd}. Negative changes are decreases.`,
      `Sales change vs previous period: ${changeText(comparison.sales.changeAmount)}`,
      `Expenses change vs previous period: ${changeText(comparison.expenses.changeAmount)}`,
      `Net change vs previous period: ${changeText(comparison.net.changeAmount)}`,
    );
  } else {
    lines.push(previous
      ? "No recorded sales or counted expenses are available in the previous period."
      : "This view has no previous period for comparison.");
  }

  const priorTotals = comparison && summary.expenseCategoryBreakdown.length > 0
    ? await prisma.expenseRecord.groupBy({
        by: ["categoryId"],
        where: {
          businessProfileId,
          ...COUNTED_EXPENSE,
          date: { gte: new Date(comparison.previousStart), lte: utcEndOfDay(new Date(comparison.previousEnd)) },
        },
        _sum: { amount: true },
      })
    : [];
  const priorByCategory = new Map(priorTotals.map(({ categoryId, _sum }) => [categoryId, _sum.amount]));
  const categoriesToReview = summary.expenseCategoryBreakdown
    .map(({ categoryId, categoryName, total }) => ({
      categoryId,
      name: categoryName.replace(/\s+/g, " "),
      amount: new Prisma.Decimal(total).sub(priorByCategory.get(categoryId) ?? 0).toNumber(),
    }))
    .filter(({ amount }) => amount > 0)
    .sort((a, b) => b.amount - a.amount || a.categoryId - b.categoryId)
    .slice(0, MAX_NET_REVIEW_CATEGORIES);
  if (categoriesToReview.length > 0) {
    const classifications = await prisma.expenseCategory.findMany({
      where: { businessProfileId, id: { in: categoriesToReview.map(({ categoryId }) => categoryId) } },
      select: { id: true, name: true, costBehavior: true, businessProfile: { select: { type: true } } },
    });
    const costBehavior = new Map(classifications.map((c) => [c.id, effectiveCostType(c.costBehavior, c.name, c.businessProfile.type)]));
    lines.push(comparison ? "Largest expense category increases by amount:" : "Largest expense category totals in this period:");
    for (const { categoryId, name, amount } of categoriesToReview) {
      lines.push(`- ${name} ${comparison ? "spending increase" : "recorded spending"}: ${peso(amount)}`);
      const behavior = costBehavior.get(categoryId);
      if (behavior) lines.push(`- ${name} is a ${behavior === "FIXED" ? "fixed cost (about the same every month)" : "variable cost (goes up when the business sells more)"}.`);
    }
    lines.push("Worth checking: review the records in the listed categories for one-off purchases or changes in how much you pay.");
  } else if (comparison) {
    lines.push("No expense category increased compared with the previous period.");
  }
  if (sales === 0 && expenses > 0) {
    lines.push("Worth checking: verify whether any sales still need to be recorded for this period.");
  }

  lines.push(
    "Use the Net and recorded sales and expense changes above when answering about Net. Category increases are leads to review, not proof of why costs changed.",
    "Every category is either a fixed cost or a variable cost; FinSight sets this and the owner can change it in Categories. Refer to a category's cost type only as listed above, and never call a cost mixed.",
    "For a listed fixed cost, suggest reviewing charges or payment terms. For a listed variable cost, suggest checking supplier prices and quantities against invoices.",
    "Cost of goods sold, items sold, per-item costs and gross margin are not in the records. Use them only when the owner's question states them, and say they are the owner's entries (\"you entered\"). Never estimate them or expected savings.",
    "When the owner states those figures, say where the gap is: if each item earns nothing or loses money, the price or cost per item comes first and cutting fixed costs can't close it; if items make money but less than the other costs, lower fixed costs or sell more.",
  );
  return lines;
}

async function dashboardLines(
  userId: number,
  profile: BusinessProfile,
  period: QuestionPeriod | null,
  asksAboutNet: boolean,
): Promise<string[]> {
  const summary = await getDashboardSummary(userId, profile.id, periodSelectionOf(period));
  const lines = [
    ...(asksAboutNet ? await dashboardNetLines(profile.id, period, summary) : []),
    "",
    `=== DASHBOARD SUMMARY (${period ? period.label : `last ${summary.periodDays} days`}) ===`,
    `Total recorded expenses: ${peso(summary.overview.totalExpenses)}`,
    `Total sales recorded: ${peso(summary.overview.totalSalesReference)}`,
    `Records needing review: ${summary.recordsNeedingReview}`,
  ];
  if (summary.alerts.length > 0) {
    lines.push("", "Recent alerts:");
    for (const a of summary.alerts.slice(0, 5)) {
      lines.push(`- [${a.type}] ${a.message}`);
    }
  }
  return lines;
}

// ============================================================
// Entry point
// ============================================================

export type PeriodSource = "question" | "follow-up" | "breakdown" | "page";

/**
 * The what-ifs whose CALCULATED block reached the model, after the budget.
 * A cut that matched no category, or a block the budget dropped, is not
 * claimed in "How Fin got this".
 */
function whatIfIntents(context: string, hasPurchaseAmount: boolean): string[] {
  return [
    ...(hasPurchaseAmount && context.includes("=== SPENDING IMPACT ===") ? ["whatif:purchase"] : []),
    ...(context.includes("=== COST-CUT WHAT-IF: ") ? ["whatif:cut"] : []),
  ];
}

export interface ModuleContext {
  context: string;
  /** Present only for Spending Impact — lets the caller surface what was parsed. */
  scenario?: ExtractedScenario;
  /** Every record this context tagged — the only records an answer may link to. */
  references: ReadonlyMap<string, RecordReference>;
  /** One-tap actions the server built from the focus and the parsed scenario. */
  actions: ChatAction[];
  /** The period the question named, or null when the default window was used. */
  period: string | null;
  /** Where `period` came from; null with the default window. */
  periodSource: PeriodSource | null;
  /** A ranked list FinSight computed for this message, for the clients to draw. */
  table: AnswerTable | null;
  basis: AnswerBasis | null;
  /** What the question was read as, e.g. "breakdown:expense:month" or "tool:find_records". */
  intents: string[];
}

// ============================================================
// The flag or record the chat was opened from (B2)
// ============================================================

const UNUSUAL_ACTIONS = [
  { label: "Yes — this was unusual", status: "CONFIRMED", feedback: "CONFIRMED_UNUSUAL" },
  { label: "This is normal for my business", status: "DISMISSED", feedback: "EXPECTED_TRANSACTION" },
] as const;
const DUPLICATE_ACTIONS = [
  { label: "It is a duplicate", status: "CONFIRMED", feedback: "DUPLICATE" },
  { label: "Wrong match — these are different", status: "DISMISSED", feedback: "INCORRECT_MATCH" },
] as const;

/**
 * "Explain this flag" used to send only a question, and the context listed
 * the ten newest open findings — so the model picked whichever it liked, and
 * an owner who asked about Business Meals was told about frozen fries. The
 * flag they actually opened now arrives by id and is rendered FIRST, on its
 * own, with the record it is about.
 *
 * Ownership: the lookup is scoped to this business profile, and SHADOW
 * findings are excluded exactly as the review API excludes them. With
 * `strict`, a focus that does not resolve is a 404 — indistinguishable from
 * one that never existed, the same rule every other owned lookup follows. On
 * later messages `strict` is off: a flag the owner has since resolved, or a
 * record deleted mid-conversation, simply drops out of the context.
 */
async function focusLines(
  profile: BusinessProfile,
  focus: ChatFocus,
  refs: ReferenceRegistry,
  strict: boolean
): Promise<{ lines: string[]; actions: ChatAction[] }> {
  if (focus.kind === "finding") {
    const finding = await prisma.anomalyFinding.findFirst({
      where: { id: focus.findingId, businessProfileId: profile.id, status: { not: "SHADOW" } },
      include: {
        expenseRecord: {
          select: { id: true, description: true, amount: true, date: true, vendor: true, category: { select: { name: true } } },
        },
      },
    });
    if (!finding) {
      if (strict) throw new ApiError(404, "Finding not found");
      return { lines: [], actions: [] };
    }

    const record = finding.expenseRecord;
    const metadata = (finding.metadata ?? {}) as Record<string, unknown>;
    const lines = ["", "=== THE FLAG THE OWNER IS ASKING ABOUT ==="];
    lines.push(`Flag: ${finding.title} (severity ${finding.severity.toLowerCase()}, status ${finding.status.toLowerCase()})`);
    if (record) {
      lines.push(
        `Record: "${record.description}" ${peso(Number(record.amount))} on ${utcDateKey(record.date)} in ${record.category.name}` +
          `${record.vendor ? `, from ${record.vendor}` : ""} ${refs.tag("expense", record)}`
      );
    }
    const reasonSubject = record ? `For "${record.description}": ` : "";
    for (const reason of plainFindingReasons(finding.reasons)) lines.push(`- ${reasonSubject}Why it was flagged: ${reason}`);
    if (typeof metadata.categoryMean === "number" && typeof metadata.historyCount === "number") {
      lines.push(
        `- ${reasonSubject}Compared against: the owner's usual ${peso(metadata.categoryMean)} in this category, across ${metadata.historyCount} past record(s)`
      );
    }
    for (const line of amountFlagEvidence(metadata)) lines.push(`- ${reasonSubject}${line}`);
    lines.push(
      finding.type === "POSSIBLE_DUPLICATE"
        ? "Worth checking: compare this record with its match (date, amount, receipt). If it was entered twice, mark it as a duplicate; if they are two real purchases, mark it as a wrong match."
        : "Worth checking: whether this was a one-off (a bulk buy, a repair, a price change). If it is normal for your business, marking it so teaches FinSight.",
      "This is the flag the owner opened the chat from. Answer about THIS flag; mention other flags only if asked."
    );

    const options = finding.type === "POSSIBLE_DUPLICATE" ? DUPLICATE_ACTIONS : UNUSUAL_ACTIONS;
    const actions: ChatAction[] =
      finding.status === "OPEN"
        ? options.map((option) => ({ kind: "review-finding", findingId: finding.id, ...option }))
        : [];
    return { lines, actions };
  }

  const record =
    focus.recordType === "expense"
      ? await prisma.expenseRecord.findFirst({
          where: { id: focus.recordId, businessProfileId: profile.id },
          select: { id: true, description: true, amount: true, date: true, reviewStatus: true, duplicateStatus: true, largeExpenseFlag: true },
        })
      : await prisma.salesReferenceRecord.findFirst({
          where: { id: focus.recordId, businessProfileId: profile.id },
          select: { id: true, description: true, amount: true, date: true, reviewStatus: true, duplicateStatus: true },
        });
  if (!record) {
    if (strict) throw new ApiError(404, "Record not found");
    return { lines: [], actions: [] };
  }
  const lines = ["", "=== THE RECORD THE OWNER IS ASKING ABOUT ==="];
  lines.push(
    `${focus.recordType === "expense" ? "Expense" : "Sales"} record: "${record.description}" ${peso(Number(record.amount))} on ${utcDateKey(record.date)} ${refs.tag(focus.recordType, record)}`,
    `- Review status: ${record.reviewStatus}`,
    `- Duplicate check: ${record.duplicateStatus}`
  );
  if ("largeExpenseFlag" in record && record.largeExpenseFlag) {
    lines.push(`- It is above the owner's large-expense threshold of ${Number(profile.largeExpenseThresholdPercent)}% of expected monthly expenses. That is advice; the record still counts.`);
  }
  if (record.reviewStatus === "Needs Review") {
    lines.push("Worth checking: this record is in Needs review; confirming its details makes your totals more reliable.");
  }
  lines.push("This is the record the owner opened the chat from. Answer about THIS record first.");
  return { lines, actions: [] };
}

// ============================================================
// Records matching the question (B7)
// ============================================================

/**
 * Words that say nothing about WHICH records the owner means. What survives
 * is usually an item, vendor or category name — "fries", "meralco", "rent".
 */
const SEARCH_STOPWORDS = new Set(
  (
    "the a an and or of on in at to for from with about how much many what which who when where why did does do " +
    "is are was were be been my our your i we me us you it its this that these those there here than then " +
    "spend spent spending expense expenses cost costs paid pay payment buy bought purchase purchases total " +
    "record records sale sales money amount amounts peso pesos php month months week weeks year years day days " +
    // Period words name a time span, not a record: "monthly" matched "Monthly burger stall rent".
    "monthly weekly daily yearly annual annually quarter quarterly buwanan lingguhan araw-araw taunan " +
    "rank ranking ranked sort sorted order ordered greatest smallest breakdown group grouped " +
    "last past this next ago today yesterday time all ever show give tell list find link open please can could " +
    "would should will just also more most less much any some every each per vs versus compare compared " +
    "category categories flag flagged unusual usual normal high higher low lower " +
    "reduce cut save saving savings help explain mean means need needs attention summarise summarize summary " +
    "doing going way ways target targets daily pace review reviewed check happened change changed changes " +
    "increase increased decrease decreased biggest largest highest lowest top better worse good bad thing things " +
    "fin finsight business funds left over still again only really above under below least greater bigger " +
    "magkano ilan ano anong saan kailan bakit paano ang ng sa mga ko ako namin natin yung iyong yun ito iyan " +
    "nung noong ngayong nakaraang isang buwan linggo taon araw gastos ginastos binili bayad lahat po ba na pa " +
    "lagpas higit mahigit kulang mababa benta nabenta kita kinita " +
    "january february march april may june july august september october november december " +
    "enero pebrero marso abril mayo hunyo hulyo agosto setyembre oktubre nobyembre disyembre"
  ).split(/\s+/)
);
const MAX_SEARCH_TERMS = 3;
const MAX_MATCHED_RECORDS = 8;

export function searchTerms(question: string): string[] {
  const words = question.toLowerCase().match(/[a-zñ][a-zñ'-]{2,}/g) ?? [];
  const terms: string[] = [];
  for (const word of words) {
    const term = word.replace(/'s$/, "").replace(/^-+|-+$/g, "");
    if (term.length < 3 || SEARCH_STOPWORDS.has(term) || terms.includes(term)) continue;
    terms.push(term);
    if (terms.length >= MAX_SEARCH_TERMS) break;
  }
  return terms;
}

export interface AmountFilter {
  recordType: "expense" | "sales";
  comparison: "gt" | "gte" | "lt" | "lte";
  amount: number;
}

const COMPARISON_WORDS: Record<string, AmountFilter["comparison"]> = {
  over: "gt", above: "gt", "more than": "gt", "greater than": "gt", "higher than": "gt", "bigger than": "gt",
  "lagpas sa": "gt", "higit sa": "gt", mahigit: "gt",
  "at least": "gte",
  under: "lt", below: "lt", "less than": "lt", "lower than": "lt", "kulang sa": "lt", "mababa sa": "lt",
  "at most": "lte",
};
const AMOUNT_FILTER_PATTERN = new RegExp(
  String.raw`\b(${Object.keys(COMPARISON_WORDS).join("|")})\s*(?:₱|php\.?|p(?=\s?\d))?\s*(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?\s*(k|thousand)?\b` +
    // "more than 3 times", "over 20%" and "under 5 days" are counts, not money.
    String.raw`(?!\s*(?:%|percent|times|records?|days?|weeks?|months?|items?|beses|araw))`,
  "i"
);
const SALES_WORDS = /\b(?:sales?|sold|sell|benta|nabenta|kita|kinita|income|earn(?:ed|ings)?)\b/i;

/** "Expenses over 5,000", "sales below ₱2k". Null when the question names no amount bound. */
export function amountFilter(question: string): AmountFilter | null {
  const match = question.match(AMOUNT_FILTER_PATTERN);
  if (!match) return null;
  const base = Number(`${match[2]!.replace(/,/g, "")}${match[3] ? `.${match[3]}` : ""}`);
  const amount = match[4] ? base * 1000 : base;
  if (!Number.isFinite(amount) || amount <= 0) return null;
  return {
    recordType: SALES_WORDS.test(question) ? "sales" : "expense",
    comparison: COMPARISON_WORDS[match[1]!.toLowerCase().replace(/\s+/g, " ")]!,
    amount,
  };
}

const COMPARISON_PHRASE: Record<AmountFilter["comparison"], string> = {
  gt: "over", gte: "of at least", lt: "under", lte: "of at most",
};

/**
 * The model cannot browse records, so a question that filters by amount
 * ("which expenses were over 5,000 last week?") is answered by the database:
 * a count, a total and the largest matching rows.
 */
async function amountFilterLines(
  profile: BusinessProfile,
  question: string,
  today: Date,
  period: QuestionPeriod | null,
  refs: ReferenceRegistry
): Promise<string[]> {
  const filter = amountFilter(question);
  if (!filter) return [];

  const window = period ? resolveReportingWindow(period.selection, today) : null;
  const where = {
    businessProfileId: profile.id,
    date: window ? windowDateFilter(window, today) : { lte: utcEndOfDay(today) },
    amount: { [filter.comparison]: filter.amount },
  };
  const select = { id: true, description: true, amount: true, date: true } as const;
  const orderBy = [{ amount: filter.comparison.startsWith("g") ? "desc" as const : "asc" as const }, { id: "desc" as const }];
  const [aggregate, rows] = filter.recordType === "sales"
    ? await Promise.all([
        prisma.salesReferenceRecord.aggregate({ where, _sum: { amount: true }, _count: { _all: true } }),
        prisma.salesReferenceRecord.findMany({ where, orderBy, take: MAX_MATCHED_RECORDS, select }),
      ])
    : await Promise.all([
        prisma.expenseRecord.aggregate({ where, _sum: { amount: true }, _count: { _all: true } }),
        prisma.expenseRecord.findMany({ where, orderBy, take: MAX_MATCHED_RECORDS, select }),
      ]);

  const noun = filter.recordType === "sales" ? "Sales" : "Expense";
  const scope = period ? period.label : "all records up to today";
  const bound = `${COMPARISON_PHRASE[filter.comparison]} ${peso(filter.amount)}`;
  const count = aggregate._count._all;
  const lines = ["", `=== ${noun.toUpperCase()} RECORDS ${bound.toUpperCase()} (${scope}) ===`];
  if (count === 0) {
    lines.push(`No ${noun.toLowerCase()} records ${bound} in this period.`);
    return lines;
  }
  lines.push(`${noun} records ${bound}: ${count} record(s) totalling ${peso(Number(aggregate._sum.amount ?? 0))}`);
  for (const row of rows) {
    lines.push(`- "${row.description}" ${peso(Number(row.amount))} on ${utcDateKey(row.date)} ${refs.tag(filter.recordType, row)}`);
  }
  if (count > rows.length) lines.push(`- (${count - rows.length} more matching record(s) not listed)`);
  lines.push("These totals were calculated by FinSight. Use them as given; do not add records up yourself.");
  return lines;
}

/**
 * "How much did I spend on fries in January?" needs rows no screen summary
 * carries. Rather than handing the model a search tool, the server reads the
 * question's own nouns and runs ONE bounded, owner-scoped search — the totals
 * below are computed by the database, so the model still only phrases them.
 */
async function matchingRecordLines(
  profile: BusinessProfile,
  question: string,
  today: Date,
  period: QuestionPeriod | null,
  refs: ReferenceRegistry
): Promise<string[]> {
  const terms = searchTerms(question);
  if (terms.length === 0) return [];

  const window = period ? resolveReportingWindow(period.selection, today) : null;
  const dateFilter = window ? windowDateFilter(window, today) : { lte: utcEndOfDay(today) };

  // Sales carry no vendor or category, so the description is the only thing to match.
  const salesSearch = Promise.all(
    terms.map(async (term) => {
      const where = {
        businessProfileId: profile.id,
        date: dateFilter,
        description: { contains: term, mode: "insensitive" as const },
      };
      const [aggregate, rows] = await Promise.all([
        prisma.salesReferenceRecord.aggregate({ where, _sum: { amount: true }, _count: { _all: true } }),
        prisma.salesReferenceRecord.findMany({
          where,
          orderBy: [{ date: "desc" }, { id: "desc" }],
          take: MAX_MATCHED_RECORDS,
          select: { id: true, description: true, amount: true, date: true },
        }),
      ]);
      return { term, aggregate, rows };
    })
  );

  // Lines inside scanned receipts that were saved as expenses. Both the scan
  // and the record must belong to this business; an unsaved scan is not spending.
  const itemSearch = Promise.all(
    terms.map(async (term) => {
      const where = {
        name: { contains: term, mode: "insensitive" as const },
        receiptScan: { businessProfileId: profile.id },
        expenseRecord: { businessProfileId: profile.id, date: dateFilter },
      };
      const [aggregate, rows] = await Promise.all([
        prisma.receiptScanItem.aggregate({ where, _sum: { amount: true }, _count: { _all: true } }),
        prisma.receiptScanItem.findMany({
          where,
          orderBy: [{ expenseRecord: { date: "desc" } }, { id: "desc" }],
          take: MAX_MATCHED_RECORDS,
          select: {
            name: true,
            amount: true,
            expenseRecord: { select: { id: true, description: true, amount: true, date: true } },
          },
        }),
      ]);
      return { term, aggregate, rows };
    })
  );

  const perTerm = await Promise.all(
    terms.map(async (term) => {
      const where = {
        businessProfileId: profile.id,
        date: dateFilter,
        OR: [
          { description: { contains: term, mode: "insensitive" as const } },
          { vendor: { contains: term, mode: "insensitive" as const } },
          { category: { name: { contains: term, mode: "insensitive" as const } } },
        ],
      };
      const [aggregate, rows, needsReview] = await Promise.all([
        prisma.expenseRecord.aggregate({ where, _sum: { amount: true }, _count: { _all: true } }),
        prisma.expenseRecord.findMany({
          where,
          orderBy: [{ date: "desc" }, { id: "desc" }],
          take: MAX_MATCHED_RECORDS,
          select: { id: true, description: true, amount: true, date: true, vendor: true, category: { select: { name: true } } },
        }),
        prisma.expenseRecord.count({ where: { ...where, reviewStatus: "Needs Review" } }),
      ]);
      return { term, aggregate, rows, needsReview };
    })
  );
  const salesPerTerm = await salesSearch;
  const itemPerTerm = await itemSearch;

  const found = perTerm.filter((entry) => entry.aggregate._count._all > 0);
  const salesFound = salesPerTerm.filter((entry) => entry.aggregate._count._all > 0);
  const itemsFound = itemPerTerm.filter((entry) => entry.aggregate._count._all > 0);
  if (found.length === 0 && salesFound.length === 0 && itemsFound.length === 0) return [];

  const scope = period ? period.label : "all records up to today";
  const lines: string[] = [];
  if (itemsFound.length > 0) {
    lines.push("", `=== ITEMS ON SAVED RECEIPTS MATCHING THE QUESTION (${scope}) ===`);
  }
  for (const { term, aggregate, rows } of itemsFound) {
    const count = aggregate._count._all;
    lines.push(`Receipt items matching "${term}": ${count} item line(s) totalling ${peso(Number(aggregate._sum.amount ?? 0))}`);
    for (const row of rows) {
      const record = row.expenseRecord!;
      lines.push(
        `- Item "${row.name}" ${peso(Number(row.amount))}, on the receipt saved ${utcDateKey(record.date)} as "${record.description}" ${refs.tag("expense", record)}`
      );
    }
    if (count > rows.length) lines.push(`- (${count - rows.length} older matching item line(s) not listed)`);
  }
  if (itemsFound.length > 0) {
    lines.push("Receipt item amounts are parts of the expense records they were saved into. Never add them to expense totals.");
  }
  if (salesFound.length > 0) lines.push("", `=== SALES RECORDS MATCHING THE QUESTION (${scope}) ===`);
  for (const { term, aggregate, rows } of salesFound) {
    const count = aggregate._count._all;
    lines.push(`Sales matching "${term}": ${count} record(s) totalling ${peso(Number(aggregate._sum.amount ?? 0))}`);
    for (const row of rows) {
      lines.push(`- "${row.description}" ${peso(Number(row.amount))} on ${utcDateKey(row.date)} ${refs.tag("sales", row)}`);
    }
    if (count > rows.length) lines.push(`- (${count - rows.length} older matching sales record(s) not listed)`);
  }
  if (found.length > 0) lines.push("", `=== EXPENSE RECORDS MATCHING THE QUESTION (${scope}) ===`);
  for (const { term, aggregate, rows, needsReview } of found) {
    const count = aggregate._count._all;
    lines.push(
      `Matching "${term}": ${count} record(s) totalling ${peso(Number(aggregate._sum.amount ?? 0))}` +
        (needsReview > 0 ? ` (${needsReview} of them still waiting for review)` : "")
    );
    for (const row of rows) {
      lines.push(
        `- "${row.description}" ${peso(Number(row.amount))} on ${utcDateKey(row.date)} in ${row.category.name}` +
          `${row.vendor ? `, from ${row.vendor}` : ""} ${refs.tag("expense", row)}`
      );
    }
    if (count > rows.length) lines.push(`- (${count - rows.length} older matching record(s) not listed)`);
  }
  lines.push("These totals were calculated by FinSight. Use them as given; do not add records up yourself.");
  return lines;
}

/**
 * "What bills are coming up?" The owner's own repeating-payment schedules,
 * due within the next month or already past due. Nothing is listed when the
 * recurring feature is off: its due dates are not maintained then.
 */
async function upcomingPaymentLines(profile: BusinessProfile, today: Date): Promise<string[]> {
  if (!RUNTIME_DETECTION_CONFIG.featureFlags.recurring) return [];
  const rows = await prisma.recurringSchedule.findMany({
    where: {
      businessProfileId: profile.id,
      isActive: true,
      nextDueDate: { lte: utcAddDays(today, UPCOMING_PAYMENT_DAYS) },
    },
    orderBy: [{ nextDueDate: "asc" }, { id: "asc" }],
    take: MAX_UPCOMING_PAYMENTS + 1,
    select: { label: true, expectedAmount: true, nextDueDate: true, category: { select: { name: true } } },
  });
  if (rows.length === 0) return [];

  const lines = ["", `=== UPCOMING REPEATING PAYMENTS (set up by the owner, due within ${UPCOMING_PAYMENT_DAYS} days) ===`];
  for (const row of rows.slice(0, MAX_UPCOMING_PAYMENTS)) {
    const state = dueStateOf(row.nextDueDate, today);
    lines.push(
      `- "${row.label}" expected ${peso(Number(row.expectedAmount))}, due ${utcDateKey(row.nextDueDate)} (${row.category.name})` +
        (state === "OVERDUE" ? " — the due date has passed with no matching expense recorded" : state === "DUE_SOON" ? " — due soon" : "")
    );
  }
  if (rows.length > MAX_UPCOMING_PAYMENTS) lines.push("- (more scheduled payments not listed)");
  lines.push("These are amounts the owner expects to pay, not recorded spending. Do not add them up.");
  return lines;
}

type ContextBlock = { lines: string[]; actions: ChatAction[] };
const EMPTY_BLOCK: ContextBlock = { lines: [], actions: [] };

/** "Who do I pay the most?" Counted expenses per vendor for the period, totalled by the database. */
async function topVendorLines(profile: BusinessProfile, today: Date, period: QuestionPeriod | null): Promise<string[]> {
  const rows = await prisma.expenseRecord.groupBy({
    by: ["vendor"],
    where: { businessProfileId: profile.id, ...COUNTED_EXPENSE, vendor: { not: null }, date: periodDateFilter(period, today) },
    _sum: { amount: true },
    _count: { _all: true },
    orderBy: [{ _sum: { amount: "desc" } }],
    take: TOP_VENDORS,
  });
  const named = rows.filter((row) => row.vendor?.trim());
  if (named.length === 0) return [];
  const lines = ["", "Vendors paid the most this period (counted expenses, highest first):"];
  for (const row of named) {
    lines.push(`- ${row.vendor!.trim()}: ${peso(Number(row._sum.amount ?? 0))} across ${row._count._all} record(s)`);
  }
  return lines;
}

/**
 * "October vs September." Two months side by side, per category, using the
 * same counted-expense rule as the category trends above. One figure per line:
 * the answer check binds a figure to the words before it on its own line.
 */
async function monthComparisonLines(
  profile: BusinessProfile,
  today: Date,
  months: [QuestionPeriod, QuestionPeriod],
): Promise<string[]> {
  const read = async (month: QuestionPeriod) => {
    const where = { businessProfileId: profile.id, date: windowDateFilter(resolveReportingWindow(month.selection, today), today) };
    const [byCategory, expenses, sales] = await Promise.all([
      prisma.expenseRecord.groupBy({ by: ["categoryId"], where: { ...where, ...COUNTED_EXPENSE }, _sum: { amount: true } }),
      prisma.expenseRecord.aggregate({ where: { ...where, ...COUNTED_EXPENSE }, _sum: { amount: true } }),
      prisma.salesReferenceRecord.aggregate({ where, _sum: { amount: true } }),
    ]);
    return {
      label: month.label,
      byCategory: new Map(byCategory.map((row) => [row.categoryId, Number(row._sum.amount ?? 0)])),
      expenses: Number(expenses._sum.amount ?? 0),
      sales: Number(sales._sum.amount ?? 0),
    };
  };
  const [earlier, later] = await Promise.all(months.map(read)) as [Awaited<ReturnType<typeof read>>, Awaited<ReturnType<typeof read>>];
  const ids = [...new Set([...earlier.byCategory.keys(), ...later.byCategory.keys()])];
  const names = new Map(
    (await prisma.expenseCategory.findMany({ where: { businessProfileId: profile.id, id: { in: ids } }, select: { id: true, name: true } }))
      .map((category) => [category.id, category.name]),
  );

  const lines = ["", `=== MONTH COMPARISON: ${earlier.label} and ${later.label} ===`];
  const pair = (subject: string, before: number, after: number) => {
    lines.push(`- ${subject} in ${earlier.label}: ${peso(before)}`, `- ${subject} in ${later.label}: ${peso(after)}`);
    lines.push(
      before === after
        ? `- ${subject} did not change from ${earlier.label} to ${later.label}.`
        : `- ${subject} change from ${earlier.label} to ${later.label}: ${after > before ? "up" : "down"} ${peso(Math.abs(after - before))}`,
    );
  };
  pair("Total counted expenses", earlier.expenses, later.expenses);
  pair("Total sales recorded", earlier.sales, later.sales);
  const ranked = ids
    .map((id) => ({ id, before: earlier.byCategory.get(id) ?? 0, after: later.byCategory.get(id) ?? 0 }))
    .sort((a, b) => Math.max(b.before, b.after) - Math.max(a.before, a.after));
  for (const row of ranked.slice(0, MAX_COMPARED_CATEGORIES)) pair(names.get(row.id) ?? "Unnamed category", row.before, row.after);
  if (ranked.length > MAX_COMPARED_CATEGORIES) lines.push(`- ${ranked.length - MAX_COMPARED_CATEGORIES} smaller categories not listed.`);
  lines.push(
    "FinSight calculated these totals and differences. Use them as given; do not add or subtract figures yourself. Keep it short: the two totals, then at most two category changes.",
    // The answer check reads the words BEFORE a figure as its subject, so "8,750 in January from 7,900" binds 7,900 to January.
    `Name the month and subject before each figure, for example "In ${earlier.label}, total sales were PHP …; in ${later.label}, PHP …".`,
  );
  return lines;
}

/**
 * "What if I cut Supplies by 10%?" through the Reduction Opportunities
 * simulator. The category must be one of the owner's own, named in the question.
 */
async function reductionWhatIfLines(
  userId: number,
  profile: BusinessProfile,
  question: string,
  spec: ReductionSpec,
  period: QuestionPeriod | null,
): Promise<string[]> {
  const q = question.toLowerCase();
  const categories = await prisma.expenseCategory.findMany({ where: { businessProfileId: profile.id }, select: { id: true, name: true } });
  const category = categories
    .filter((c) => c.name.trim().length >= 3 && q.includes(c.name.trim().toLowerCase()))
    .sort((a, b) => b.name.length - a.name.length)[0];
  const header = "=== COST-CUT WHAT-IF ===";
  if (!category) {
    return ["", header, "The owner asked about cutting a cost, but the question names none of their categories. Ask which category they mean."];
  }
  try {
    const result = await simulateReductionOpportunity(userId, {
      businessProfileId: profile.id,
      categoryId: category.id,
      period: period?.selection ?? { kind: "rolling", days: DEFAULT_PERIOD_DAYS },
      reduction: spec,
    });
    return [
      "",
      `=== COST-CUT WHAT-IF: ${result.categoryName}, cut by ${spec.kind === "percent" ? `${spec.value}%` : peso(spec.value)} (${periodLabelOf(period)}) ===`,
      `${result.categoryName} spending in the period as recorded: ${peso(result.categoryExpenses.before)}`,
      `${result.categoryName} spending in the period with this cut: ${peso(result.categoryExpenses.after)}`,
      `Amount this cut takes off: ${peso(result.hypotheticalReduction)}`,
      `Total counted expenses in the period as recorded: ${peso(result.totalExpenses.before)}`,
      `Total counted expenses in the period with this cut: ${peso(result.totalExpenses.after)}`,
      "This is a planning scenario on past spending: no record changed, and available funds are untouched. Use these figures as given.",
    ];
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 400) throw error;
    return [
      "",
      header,
      `FinSight could not calculate this cut for ${category.name}: the category has no counted expenses in this period, or the cut is larger than its total. Say so, and suggest a smaller cut or a different period.`,
    ];
  }
}

/**
 * "Is my data complete?" Gaps that make every other figure less reliable:
 * open days with no sales recorded, and records still uncategorised. Records
 * waiting for review and receipts waiting to be confirmed are in other blocks.
 */
async function completenessLines(profile: BusinessProfile, today: Date): Promise<string[]> {
  const from = utcAddDays(today, -COMPLETENESS_DAYS);
  // Today is still in progress, so no sales yet is not a gap.
  const to = utcAddDays(today, -1);
  const [calendar, salesDays, uncategorised] = await Promise.all([
    // Null when no weekly schedule is set: every day then counts as open.
    resolveOperatingCalendar(profile.id, from, to),
    prisma.salesReferenceRecord.groupBy({
      by: ["date"],
      where: { businessProfileId: profile.id, date: { gte: from, lte: utcEndOfDay(to) } },
    }),
    prisma.expenseRecord.count({
      where: {
        businessProfileId: profile.id,
        OR: UNCATEGORISED_NAMES.map((name) => ({ category: { name: { equals: name, mode: "insensitive" as const } } })),
      },
    }),
  ]);
  const recorded = new Set(salesDays.map((row) => utcDateKey(row.date)));
  const quiet: string[] = [];
  for (let day = from; day <= to; day = utcAddDays(day, 1)) {
    const key = utcDateKey(day);
    if (calendar?.get(key) !== false && !recorded.has(key)) quiet.push(key);
  }
  return [
    "",
    "=== IS THE DATA COMPLETE? ===",
    quiet.length > 0
      ? `Open days in the last ${COMPLETENESS_DAYS} days with no sales recorded: ${quiet.join(", ")}`
      : `Every open day in the last ${COMPLETENESS_DAYS} days has sales recorded.`,
    `Expense records still without a category (Uncategorized): ${uncategorised}`,
    "Missing sales, unreviewed records and uncategorised records all make totals less reliable. Say which gaps exist plainly, without blame.",
  ];
}

/**
 * Repeating expenses the detector noticed and the owner has not answered yet,
 * with a button to watch each. Off with the recurring feature, like the
 * schedules themselves.
 */
async function recurringCandidateBlock(profile: BusinessProfile): Promise<ContextBlock> {
  if (!RUNTIME_DETECTION_CONFIG.featureFlags.recurring) return EMPTY_BLOCK;
  const patterns = await prisma.recurringPattern.findMany({
    where: { businessProfileId: profile.id, status: "CANDIDATE" },
    orderBy: [{ confidence: "desc" }, { id: "asc" }],
    take: MAX_RECURRING_CANDIDATES,
    select: { id: true, description: true, vendor: true, expectedAmount: true, intervalDays: true, nextExpectedDate: true },
  });
  if (patterns.length === 0) return EMPTY_BLOCK;
  const lines = ["", "=== REPEATING EXPENSES FINSIGHT NOTICED (the owner has not set these up as repeating payments) ==="];
  for (const pattern of patterns) {
    lines.push(
      `- "${pattern.description}"${pattern.vendor ? ` from ${pattern.vendor}` : ""}: usually ${peso(Number(pattern.expectedAmount))}, about every ${pattern.intervalDays} days, next expected ${utcDateKey(pattern.nextExpectedDate)}`,
    );
  }
  lines.push("Buttons under this answer let the owner have FinSight watch these as repeating payments. Mention that only if it helps.");
  const actions: ChatAction[] = patterns.slice(0, MAX_RECURRING_ACTIONS).map((pattern) => ({
    kind: "watch-recurring-pattern",
    patternId: pattern.id,
    label: `Watch "${pattern.description.slice(0, 40)}" as a repeating payment`,
  }));
  return { lines, actions };
}

/**
 * "I paid 500 for rice today." Offers the filled-in form rather than saving
 * anything, and holds back when a record of that amount is already there
 * from the past week, so a mention of something already recorded does not
 * become a duplicate.
 */
async function recordedTransactionBlock(
  profile: BusinessProfile,
  today: Date,
  question: string,
  refs: ReferenceRegistry,
): Promise<ContextBlock> {
  const said = recordedTransaction(question);
  if (!said) return EMPTY_BLOCK;
  const expense = said.recordType === "expense";
  const where = { businessProfileId: profile.id, amount: said.amount, date: { gte: utcAddDays(today, -7), lte: utcEndOfDay(today) } };
  const select = { id: true, description: true, amount: true, date: true } as const;
  const existing = expense
    ? await prisma.expenseRecord.findFirst({ where, orderBy: [{ date: "desc" }, { id: "desc" }], select })
    : await prisma.salesReferenceRecord.findFirst({ where, orderBy: [{ date: "desc" }, { id: "desc" }], select });
  const header = `=== WHAT THE OWNER SAYS THEY ${expense ? "PAID" : "SOLD"} ===`;
  if (existing) {
    return {
      lines: [
        "",
        header,
        `${expense ? "An expense" : "A sales"} record of the same amount is already in the records: "${existing.description}" ${peso(Number(existing.amount))} on ${utcDateKey(existing.date)} ${refs.tag(said.recordType, existing)}`,
        "Ask whether this is the same one before suggesting they add it again. Do not say anything was recorded just now.",
      ],
      actions: [],
    };
  }
  return {
    lines: [
      "",
      header,
      `The owner says they ${expense ? "paid" : "sold"} ${peso(said.amount)}${expense && said.description ? ` for "${said.description}"` : ""}. This is NOT in their records yet.`,
      "A button under this answer opens the form filled in; nothing is saved until the owner saves it. Say so in one short sentence that repeats the amount and item, and never say it has been recorded.",
    ],
    actions: [{
      kind: "prefill-record",
      recordType: said.recordType,
      amount: said.amount,
      description: said.description,
      label: expense ? "Add this expense" : "Add this sale",
    }],
  };
}

/**
 * "What's happening in my business?" What was ADDED recently, by when it was
 * recorded rather than the date on the record, so a batch of last month's
 * receipts typed in yesterday still shows up as yesterday's activity.
 */
async function recentActivityLines(profile: BusinessProfile): Promise<string[]> {
  const since = new Date(Date.now() - RECENT_ACTIVITY_DAYS * 24 * 60 * 60 * 1000);
  const recent = { businessProfileId: profile.id, createdAt: { gte: since } };
  const [expenses, sales, scans, waitingScans, imports] = await Promise.all([
    prisma.expenseRecord.aggregate({ where: recent, _sum: { amount: true }, _count: { _all: true } }),
    prisma.salesReferenceRecord.aggregate({ where: recent, _sum: { amount: true }, _count: { _all: true } }),
    prisma.receiptScan.count({ where: recent }),
    prisma.receiptScan.count({
      where: { businessProfileId: profile.id, confirmationStatus: "Pending", processingStatus: "Complete" },
    }),
    prisma.cSVImportBatch.count({ where: recent }),
  ]);

  const lines = ["", `=== RECENT ACTIVITY (records added in the last ${RECENT_ACTIVITY_DAYS} days, whatever date they carry) ===`];
  lines.push(
    expenses._count._all > 0
      ? `Expenses added: ${expenses._count._all} record(s) totalling ${peso(Number(expenses._sum.amount ?? 0))}`
      : "Expenses added: none.",
    sales._count._all > 0
      ? `Sales added: ${sales._count._all} record(s) totalling ${peso(Number(sales._sum.amount ?? 0))}`
      : "Sales added: none.",
    `Receipts scanned: ${scans}. Scanned receipts read and waiting for the owner to confirm (any age): ${waitingScans}.`,
    `Spreadsheet (CSV) imports started: ${imports}.`,
  );
  return lines;
}

/** Unread alerts, for every screen but the Dashboard, whose summary already lists them. */
async function unreadAlertLines(userId: number, profile: BusinessProfile, includeMessages: boolean): Promise<string[]> {
  const where = { userId, businessProfileId: profile.id, readStatus: false };
  const [count, latest] = await Promise.all([
    prisma.notification.count({ where }),
    includeMessages
      ? prisma.notification.findMany({
          where,
          orderBy: [{ dateCreated: "desc" }, { id: "desc" }],
          take: MAX_UNREAD_ALERTS,
          select: { type: true, message: true },
        })
      : Promise.resolve([]),
  ]);
  const lines = ["", `Unread alerts: ${count}`];
  for (const alert of latest) lines.push(`- [${alert.type}] ${alert.message}`);
  return lines;
}

/**
 * Context for the review queue's "Explain this flag" action.
 *
 * The evidence is entirely server-derived: open findings with their
 * detector-written reasons, plus the legacy record-level flags. The framing
 * line matters as much as the data — every finding is "unusual", never
 * "fraudulent", and the model is told so explicitly because a review screen
 * is exactly where an over-eager wording would do the most damage.
 */
async function recordsReviewLines(profile: BusinessProfile, refs: ReferenceRegistry = new ReferenceRegistry()): Promise<string[]> {
  const [findings, flaggedDuplicates, largeExpenses] = await Promise.all([
    prisma.anomalyFinding.findMany({
      where: { businessProfileId: profile.id, status: "OPEN" },
      orderBy: [{ severity: "desc" }, { detectedAt: "desc" }],
      take: 10,
      include: { expenseRecord: { select: { id: true, description: true, amount: true, date: true, vendor: true } } },
    }),
    prisma.expenseRecord.count({ where: { businessProfileId: profile.id, duplicateStatus: "Flagged" } }),
    prisma.expenseRecord.count({ where: { businessProfileId: profile.id, largeExpenseFlag: true } }),
  ]);

  const lines = ["", "=== RECORDS NEEDING REVIEW ==="];
  lines.push(`Possible duplicate records awaiting review: ${flaggedDuplicates}`);
  lines.push(`Records over the owner's large-expense threshold: ${largeExpenses}`);
  if (findings.length === 0) {
    lines.push("No open detector findings.");
  } else {
    lines.push("Open findings (each is a review prompt, NOT confirmed fraud or a confirmed error):");
    for (const finding of findings) {
      const record = finding.expenseRecord;
      const subject = record
        ? `${record.description} — ${peso(Number(record.amount))} on ${utcDateKey(record.date)}${record.vendor ? ` (${record.vendor})` : ""} ${refs.tag("expense", record)}`
        : "profile-level pattern";
      const reasons = plainFindingReasons(finding.reasons).slice(0, 3).join("; ");
      lines.push(`- [${finding.severity}] ${finding.title}: ${subject}. Why flagged: ${reasons}`);
    }
  }
  lines.push(
    "When the owner asks about a flag, explain the comparison behind it in plain language and suggest checking the record — never assert wrongdoing, and never invent findings not listed above.",
  );
  return lines;
}

// The Dashboard is the one screen an owner opens without a question already in
// mind, so its conversation wanders: "why is this so high", "am I on pace",
// "what's in my review queue". A single dashboard summary can't answer any of
// those, and the drawer has no way to switch modules mid-conversation, so the
// Dashboard gets the union of the three detail blocks that back those
// questions. Every other module stays deliberately narrow — that narrowness is
// what stops an expense-behaviour question from being answered with budget
// arithmetic.
//
// Token cost of the union is small: the expensive shared part
// (buildFinancialSnapshot) already runs for every module, and these blocks are
// only ~5-11 lines each. The real cost is the extra DB round-trips, which is
// why they are fetched concurrently in the same Promise.all as the snapshot
// rather than awaited one after another — this sits on a per-message,
// billed-model path where latency is user-visible.
//
// Spending Impact is deliberately NOT in the union. Its block is driven by
// extractScenario(question): with no planned purchase in the message it
// degrades to a generic banding blurb plus an instruction to ask for an
// amount, which would be the largest block in the context and pure noise on a
// dashboard question. Outside Spending Impact the block is added by
// buildModuleContext only when the message is an explicit what-if purchase
// with an amount.
function moduleDetailPromises(
  userId: number,
  profile: BusinessProfile,
  module: InteractionModule,
  scenario: ExtractedScenario | undefined,
  loadBehavior: () => Promise<ExpenseBehavior>,
  reductionOpportunity: ReductionOpportunity | undefined,
  refs: ReferenceRegistry = new ReferenceRegistry(),
  period: QuestionPeriod | null = null,
  asksAboutNet = false,
): Promise<string[]>[] {
  switch (module) {
    case "Expense Insights":
      // The selected-opportunity block is additive to the normal Expense
      // Insights detail, not a replacement for it — an owner can still ask
      // about anything else on the screen in the same conversation. It only
      // ever attaches to THIS module (plan §11.1/§5.4): no new
      // InteractionModule value, no other module renders it.
      return reductionOpportunity
        ? [expenseInsightsLines(userId, profile, loadBehavior, refs), Promise.resolve(reductionOpportunityLines(reductionOpportunity))]
        : [expenseInsightsLines(userId, profile, loadBehavior, refs)];
    case "Budget Target":
      return [budgetLines(userId, profile)];
    case "Spending Impact":
      return [spendingImpactLines(userId, profile, scenario!)];
    case "Records Review":
      return [recordsReviewLines(profile, refs)];
    case "Dashboard":
    default:
      // Dashboard's own summary first so it reads as the answer to "how am I
      // doing"; the rest follow as supporting detail. Each block keeps its own
      // === SECTION === header so the model can tell which numbers came from
      // where instead of blending them.
      return [
        dashboardLines(userId, profile, period, asksAboutNet),
        expenseInsightsLines(userId, profile, loadBehavior, refs),
        budgetLines(userId, profile),
        recordsReviewLines(profile, refs),
      ];
  }
}

// The steering line is what keeps a narrow module narrow, so widening the
// Dashboard's context without widening its steering line would leave the model
// refusing to use data it was just given.
function steeringLine(module: InteractionModule, hasReductionOpportunity: boolean, hasScenario = false): string {
  if (module === "Dashboard") {
    return (
      "The owner is currently looking at the Dashboard screen. This context also covers their expense behaviour, " +
      "this month's budget and review queue, so a question that ranges across those can be answered directly from what is above. " +
      (hasScenario
        ? "The planned purchase in this message has already been calculated — see the SPENDING IMPACT section above."
        : "Do not invite questions about planned purchases — no purchase scenario has been calculated for this message.")
    );
  }
  if (module === "Expense Insights" && hasReductionOpportunity) {
    return (
      "The owner opened this conversation from a Reduction Opportunity card in Expense Insights — see the " +
      "\"SELECTED REDUCTION OPPORTUNITY\" section above and its strict rules. Answer about that opportunity first; " +
      "you may still use the rest of this context (their broader expense behaviour) if they ask something wider."
    );
  }
  const scope = `The owner is currently looking at the ${module} screen. Stay scoped to that unless they clearly ask about something else in this context.`;
  return module === "Budget Target"
    ? scope + " Explain recorded spending, limits and projections. Do not recommend spending cuts, delaying purchases or switching to cheaper alternatives."
    : scope;
}

// ============================================================
// Grouped totals and model-requested lookups
// ============================================================

type RichBlock = ContextBlock & { table: AnswerTable | null; intents: string[] };
const EMPTY_RICH: RichBlock = { lines: [], actions: [], table: null, intents: [] };
const MAX_LOOKUP_ACTIONS = 2;

/** A lookup's period argument, read by the same parser as the owner's own words. */
function periodFromArg(text: string, today: Date): QuestionPeriod | null {
  const words = text.trim().toLowerCase();
  return extractQuestionPeriod(/^(19|20)\d{2}$/.test(words) ? `in ${words}` : words, today);
}

function breakdownActions(data: Breakdown): ChatAction[] {
  const top = data.rows[0];
  // A vendor has no Records filter (keyword searches descriptions only).
  if (!top || data.groupBy === "vendor") return [];
  const dates = data.groupBy === "category" ? (data.from ? { dateFrom: data.from, dateTo: data.to } : null) : bucketDates(data, top);
  if (!dates) return [];
  const noun = data.subject === "sales" ? "sales" : "expenses";
  return [{
    kind: "open-records",
    recordType: data.subject,
    ...dates,
    ...(top.categoryId !== undefined ? { categoryId: top.categoryId } : {}),
    label: `Open ${top.label} ${noun}`.slice(0, 60),
  }];
}

function richBlockOf(data: Breakdown, intent: string): RichBlock {
  const table = breakdownTable(data);
  const lines = breakdownLines(data);
  if (table) lines.push("The app shows this full list as a table under the answer.");
  return { lines, actions: breakdownActions(data), table, intents: [intent] };
}

async function breakdownBlock(
  profile: BusinessProfile,
  today: Date,
  intent: BreakdownIntent,
  period: QuestionPeriod,
  onlyMonths: string[] | undefined,
): Promise<RichBlock> {
  const data = await loadBreakdown(profile, today, {
    subject: intent.subject,
    groupBy: intent.groupBy,
    order: intent.order,
    selection: period.selection,
    periodLabel: period.label,
    onlyMonths,
  });
  return richBlockOf(data, `breakdown:${intent.subject}:${intent.groupBy}`);
}

const unreadablePeriod = (name: string, text: string): RichBlock => ({
  ...EMPTY_RICH,
  lines: ["", `(FinSight could not read the period "${text}" for the ${name} lookup, so it was skipped.)`],
});

async function findRecordsBlock(
  profile: BusinessProfile,
  today: Date,
  args: Extract<ToolCall, { name: "find_records" }>["args"],
  refs: ReferenceRegistry,
  pagePeriod: PagePeriodForLookups | null = null,
): Promise<RichBlock> {
  const period = lookupPeriod(args.period, today, pagePeriod);
  if (!period) return unreadablePeriod("find_records", args.period);
  const sales = args.record_type === "sales";
  let category: { id: number; name: string } | null = null;
  if (args.category && !sales) {
    category = await prisma.expenseCategory.findFirst({
      where: { businessProfileId: profile.id, name: { contains: args.category, mode: "insensitive" } },
      select: { id: true, name: true },
    });
    if (!category) return { ...EMPTY_RICH, lines: ["", `No expense category named "${args.category}" in this business.`] };
  }
  const amount = {
    ...(args.min_amount !== undefined ? { gte: args.min_amount } : {}),
    ...(args.max_amount !== undefined ? { lte: args.max_amount } : {}),
  };
  const where = {
    businessProfileId: profile.id,
    date: periodDateFilter(period, today),
    ...(args.text ? { description: { contains: args.text, mode: "insensitive" as const } } : {}),
    ...(Object.keys(amount).length > 0 ? { amount } : {}),
  };
  const orderBy =
    args.sort === "largest" ? [{ amount: "desc" as const }, { id: "desc" as const }]
    : args.sort === "smallest" ? [{ amount: "asc" as const }, { id: "desc" as const }]
    : [{ date: "desc" as const }, { id: "desc" as const }];
  const select = { id: true, description: true, amount: true, date: true } as const;
  const expenseWhere = {
    ...where,
    ...COUNTED_EXPENSE,
    ...(args.vendor ? { vendor: { contains: args.vendor, mode: "insensitive" as const } } : {}),
    ...(category ? { categoryId: category.id } : {}),
  };
  const [aggregate, rows] = sales
    ? await Promise.all([
        prisma.salesReferenceRecord.aggregate({ where, _sum: { amount: true }, _count: { _all: true } }),
        prisma.salesReferenceRecord.findMany({ where, orderBy, take: MAX_MATCHED_RECORDS, select }),
      ])
    : await Promise.all([
        prisma.expenseRecord.aggregate({ where: expenseWhere, _sum: { amount: true }, _count: { _all: true } }),
        prisma.expenseRecord.findMany({ where: expenseWhere, orderBy, take: MAX_MATCHED_RECORDS, select }),
      ]);

  const filters = [
    args.text ? `mentioning "${args.text}"` : null,
    category ? `in ${category.name}` : null,
    args.vendor && !sales ? `from a vendor matching "${args.vendor}"` : null,
    args.min_amount !== undefined ? `of at least ${peso(args.min_amount)}` : null,
    args.max_amount !== undefined ? `of at most ${peso(args.max_amount)}` : null,
  ].filter(Boolean).join(", ");
  const noun = sales ? "sales" : "counted expense";
  const lines = ["", `=== ${sales ? "SALES" : "EXPENSE"} RECORDS ${filters ? filters.toUpperCase() : "FOUND"} (${period.label}) ===`];
  const count = aggregate._count._all;
  if (count === 0) {
    lines.push(`No ${noun} records ${filters || "at all"} in ${period.label}.`);
    return { ...EMPTY_RICH, lines, intents: ["tool:find_records"] };
  }
  lines.push(`Matching ${noun} records: ${count} record(s) totalling ${peso(Number(aggregate._sum.amount ?? 0))}`);
  for (const row of rows) {
    lines.push(`- "${row.description}" ${peso(Number(row.amount))} on ${utcDateKey(row.date)} ${refs.tag(sales ? "sales" : "expense", row)}`);
  }
  if (count > rows.length) lines.push(`- (${count - rows.length} more matching record(s) not listed)`);
  lines.push("These totals were calculated by FinSight. Use them as given; do not add records up yourself.");

  const window = resolveReportingWindow(period.selection, today);
  const actions: ChatAction[] = window.start
    ? [{
        kind: "open-records",
        recordType: sales ? "sales" : "expense",
        dateFrom: utcDateKey(window.start),
        dateTo: utcDateKey(window.end && window.end < today ? window.end : today),
        ...(category ? { categoryId: category.id } : {}),
        ...(args.text ? { keyword: args.text } : {}),
        label: "Open these records",
      }]
    : [];
  return { lines, actions, table: null, intents: ["tool:find_records"] };
}

async function comparePeriodsBlock(
  profile: BusinessProfile,
  today: Date,
  args: Extract<ToolCall, { name: "compare_periods" }>["args"],
): Promise<RichBlock> {
  const first = periodFromArg(args.first, today);
  const second = periodFromArg(args.second, today);
  if (!first) return unreadablePeriod("compare_periods", args.first);
  if (!second) return unreadablePeriod("compare_periods", args.second);
  const read = async (period: QuestionPeriod) => {
    const date = periodDateFilter(period, today);
    const [expenses, sales] = await Promise.all([
      prisma.expenseRecord.aggregate({ where: { businessProfileId: profile.id, date, ...COUNTED_EXPENSE }, _sum: { amount: true } }),
      prisma.salesReferenceRecord.aggregate({ where: { businessProfileId: profile.id, date }, _sum: { amount: true } }),
    ]);
    return { expenses: Number(expenses._sum.amount ?? 0), sales: Number(sales._sum.amount ?? 0) };
  };
  const [a, b] = await Promise.all([read(first), read(second)]);
  const lines = ["", `=== PERIOD COMPARISON: ${first.label} and ${second.label} ===`];
  const pair = (subject: string, before: number, after: number) => {
    lines.push(`- ${subject} in ${first.label}: ${peso(before)}`, `- ${subject} in ${second.label}: ${peso(after)}`);
    lines.push(
      Math.abs(after - before) < 0.005
        ? `- ${subject} is the same in ${first.label} and ${second.label}.`
        : `- ${subject} change from ${first.label} to ${second.label}: ${after > before ? "up" : "down"} ${peso(Math.abs(after - before))}`,
    );
  };
  pair("Total counted expenses", a.expenses, b.expenses);
  pair("Total sales recorded", a.sales, b.sales);
  lines.push("FinSight calculated these totals and differences. Use them as given; do not add or subtract figures yourself.");
  return { ...EMPTY_RICH, lines, intents: ["tool:compare_periods"] };
}

/**
 * The period a single-period lookup runs for. When the question named none
 * and the page's period applies, the planner had no period words to copy and
 * filled one in itself, so the page's period wins, unless the planner's words
 * really are in the question (a phrasing lib/questionPeriod does not read).
 */
function lookupPeriod(arg: string, today: Date, pagePeriod: PagePeriodForLookups | null): QuestionPeriod | null {
  if (pagePeriod && !pagePeriod.question.toLowerCase().includes(arg.trim().toLowerCase())) return pagePeriod.period;
  return periodFromArg(arg, today);
}

interface PagePeriodForLookups {
  period: QuestionPeriod;
  question: string;
}

async function runLookup(
  userId: number,
  profile: BusinessProfile,
  today: Date,
  call: ToolCall,
  refs: ReferenceRegistry,
  pagePeriod: PagePeriodForLookups | null = null,
): Promise<RichBlock> {
  switch (call.name) {
    case "expense_totals":
    case "sales_totals": {
      const period = lookupPeriod(call.args.period, today, pagePeriod);
      if (!period) return unreadablePeriod(call.name, call.args.period);
      const data = await loadBreakdown(profile, today, {
        subject: call.name === "sales_totals" ? "sales" : "expense",
        groupBy: call.args.group_by,
        order: call.args.order,
        selection: period.selection,
        periodLabel: period.label,
      });
      return richBlockOf(data, `tool:${call.name}:${call.args.group_by}`);
    }
    case "find_records":
      return findRecordsBlock(profile, today, call.args, refs, pagePeriod);
    case "compare_periods":
      return comparePeriodsBlock(profile, today, call.args);
    case "get_budget":
      return { ...EMPTY_RICH, lines: await budgetLines(userId, profile), intents: ["tool:get_budget"] };
    case "open_findings":
      return { ...EMPTY_RICH, lines: await recordsReviewLines(profile, refs), intents: ["tool:open_findings"] };
  }
}

/**
 * The lookups the planner asked for, run for THIS session's business profile.
 * The planner only chose names and arguments (validated in chatTools.ts); every
 * query is scoped by `profile.id`, which came from the authenticated session.
 * One failing lookup is dropped, not fatal: the fixed blocks still answer.
 */
async function lookupBlock(
  userId: number,
  profile: BusinessProfile,
  today: Date,
  question: string,
  plan: (question: string, today: string) => Promise<ToolCall[]>,
  refs: ReferenceRegistry,
  pagePeriod: PagePeriodForLookups | null = null,
): Promise<RichBlock> {
  const calls = await plan(question, utcDateKey(today));
  if (calls.length === 0) return EMPTY_RICH;
  const results = await Promise.all(
    calls.map((call) =>
      runLookup(userId, profile, today, call, refs, pagePeriod).catch((err: unknown) => {
        logger.warn({ err, lookup: call.name }, "Ask FinSight lookup failed; answering without it");
        return EMPTY_RICH;
      }),
    ),
  );
  return {
    lines: results.flatMap((result) => result.lines),
    actions: results.flatMap((result) => result.actions).slice(0, MAX_LOOKUP_ACTIONS),
    table: results.find((result) => result.table)?.table ?? null,
    intents: results.flatMap((result) => result.intents),
  };
}

/** Below this many sales records the ratio is noise, not a pattern. */
const MIN_SALES_FOR_BALANCE_CHECK = 50;
/** Sales records per expense record at which expenses may be under-recorded. */
const SALES_PER_EXPENSE_WARNING = 5;

/**
 * "Is my business thriving?" was answered from sales of 6.6M against expenses
 * of 3.6M, with no word that 57,205 sales records sat beside only 7,195
 * expense records. Missing expenses make profit look bigger than it is, so a
 * lopsided count is worth naming. It is a prompt to check, not a finding: some
 * shops log every sale but only their weekly bills.
 */
export function recordBalanceLines(basis: AnswerBasis, periodLabel: string): string[] {
  const { salesRecords, expenseRecords } = basis;
  if (salesRecords < MIN_SALES_FOR_BALANCE_CHECK) return [];
  const count = (n: number) => n.toLocaleString("en-US");
  let finding: string;
  if (expenseRecords === 0) {
    finding = `- Records for ${periodLabel}: ${count(salesRecords)} sales records but no counted expense records at all.`;
  } else {
    const ratio = salesRecords / expenseRecords;
    if (ratio < SALES_PER_EXPENSE_WARNING) return [];
    finding =
      `- Records for ${periodLabel}: ${count(salesRecords)} sales records but only ${count(expenseRecords)} counted expense records, ` +
      `about ${Math.round(ratio)} sales records for every expense record.`;
  }
  return [
    "",
    "=== RECORD BALANCE ===",
    finding,
    "- That can be normal (some shops record every sale but only their regular bills), but it can also mean expenses are missing. " +
      "Missing expenses make profit look bigger than it really is.",
    "- When the owner asks how the business is doing, whether it is profitable or thriving, or about profit, say this in one sentence " +
      "and suggest checking that every expense is recorded. Do not call the records wrong.",
  ];
}

/** How many records the period's figures were drawn from, for the "Figures from…" line under an answer. */
async function answerBasis(profile: BusinessProfile, today: Date, period: QuestionPeriod | null): Promise<AnswerBasis> {
  const window = resolveReportingWindow(period?.selection ?? { kind: "rolling", days: DEFAULT_PERIOD_DAYS }, today);
  const date = windowDateFilter(window, today);
  const [expenseRecords, salesRecords] = await Promise.all([
    prisma.expenseRecord.count({ where: { businessProfileId: profile.id, date, ...COUNTED_EXPENSE } }),
    prisma.salesReferenceRecord.count({ where: { businessProfileId: profile.id, date } }),
  ]);
  return {
    expenseRecords,
    salesRecords,
    from: window.start ? utcDateKey(window.start) : null,
    to: utcDateKey(window.end && window.end < today ? window.end : today),
  };
}

const RECOVERY_QUESTION = /\b(?:recovery (?:target|progress)|break[\s-]?even|broke even|contribution margin|sales gap|bawi(?: na)? (?:ba|na)|makabawi)\b/i;

async function recoveryContext(
  userId: number, profileId: number, requested: QuestionPeriod | null, periodSource: PeriodSource | null, today: Date,
): Promise<ModuleContext> {
  const key = requested?.selection.kind === "month" ? requested.selection.month : null;
  const result = await getRecoveryTarget(userId, profileId, key && key < utcDateKey(today).slice(0, 7)
    ? { startMonth: key, endMonth: key } : 3);
  const { month, asOf, status, costs, target, marginBasis, excluded, pending } = result;
  const from = month + "-01";
  const base = {
    references: new Map<string, RecordReference>(), table: null, period: requested?.label ?? null,
    periodSource, intents: ["recovery"],
  };
  if (requested && (requested.selection.kind !== "month" || requested.selection.month !== month)) {
    const selection = requested.selection;
    const row = selection.kind === "month" ? result.history.find((item) => item.month === selection.month) : null;
    const verdict = row && row.target && (row.status === "below_target" || row.status === "reached")
      ? `In ${row.month}, sales of ${peso(row.sales)} ${row.status === "reached" ? "covered" : "fell short of"} the ${peso(row.target)} break-even target.`
      : "I can't confirm a monthly break-even result for that period. Check the monthly history in Recovery Target.";
    return { ...base, basis: null, actions: [], context: JSON.stringify({ verdict }) };
  }
  const amount = target === null ? null : peso(target);
  let verdict = "Check this month's records before relying on a break-even target.";
  if (marginBasis === "previous_month" && amount) {
    verdict = `This month's provisional estimate of ${amount} uses the margin from ${result.marginBasisMonth}.`;
  } else if (status === "no_positive_margin" || result.marginWarning) {
    verdict = "Sales leave nothing for monthly bills after supplies and sales costs. There is no break-even target at this margin.";
  } else if (status === "no_fixed_costs") {
    verdict = "There are no monthly bills to cover in your records yet.";
  } else if (status === "insufficient_data") {
    verdict = "There are too few records to calculate this month's break-even target.";
  } else if (status === "below_target" && amount && result.remaining !== null) {
    verdict = `You need ${peso(result.remaining)} more in sales to reach this month's target of ${amount}.`;
  } else if ((status === "reached" || status === "exceeded") && amount && (result.marginRatio ?? 0) > 0) {
    verdict = `Sales of ${peso(result.sales)} have covered this month's break-even target of ${amount}.`;
  }
  const comparable = status === "below_target" || status === "reached" || status === "exceeded";
  const facts = {
    verdict, check: result.reviewReasons.join(" "),
    costs: `Monthly bills total ${peso(costs.fixed)}. Supplies and sales costs total ${peso(costs.variable)}.`,
    sales: `Sales recorded through ${asOf} total ${peso(result.sales)}.`,
    formula: "FinSight divides monthly bills by the share of sales left after supplies and sales costs.",
    ...(comparable && result.progress !== null && (status !== "below_target" || result.progress < 100)
      && { progress: `Sales cover ${result.progress}% of the monthly target.` }),
    ...(comparable && { profit: `The estimated operating ${result.estimatedProfit < 0 ? "loss" : "profit"} is ${peso(Math.abs(result.estimatedProfit))}.` }),
    ...(marginBasis === "this_month" && result.marginPercent && { margin: `This month's contribution margin is ${result.marginPercent}%.` }),
    ...(costs.expectedBills > 0 && { bills: `Monthly bills already include ${peso(costs.expectedBills)} in expected payments.` }),
    ...(excluded.count && { excluded: `FinSight left ${peso(excluded.amount)} in non-operating payments out of this target.` }),
    ...(pending.count && { pending: `Expenses worth ${peso(pending.amount)} are waiting for review and are outside this target.` }),
    records: "Check that Records includes this month's sales, supplies and bills, each entered only once.",
  };
  return {
    ...base, context: JSON.stringify(facts), basis: { ...result.basis, from, to: asOf },
    actions: [{ kind: "open-records", recordType: "expense", dateFrom: from, dateTo: asOf, label: "Review this month's expenses" }],
  };
}

export async function buildModuleContext(
  userId: number,
  profile: BusinessProfile,
  module: InteractionModule,
  question: string,
  reductionOpportunity?: ReductionOpportunity,
  options: {
    focus?: ChatFocus | null;
    /** A focus that fails to resolve 404s (first message) rather than being dropped (later ones). */
    strictFocus?: boolean;
    /** Earlier questions in this conversation, oldest first — a short follow-up borrows the last one's topic and period. */
    priorQuestions?: string[];
    /** Picks extra lookups for a question the fixed blocks may not cover. Absent = none (tests, old callers). */
    planLookups?: (question: string, today: string) => Promise<ToolCall[]>;
    /**
     * The period the page's selector showed when this conversation started.
     * Used only when the question names, borrows and implies none, and only
     * on the screens whose figures follow that selector.
     */
    pagePeriod?: PeriodSelection | null;
  } = {}
): Promise<ModuleContext> {
  // Business-local, not server-UTC: the budget, the dashboard and the
  // "Today's date" line the model is given all resolve "today" this way. A raw
  // utcToday() would drift for part of every day, whenever the business's local
  // date has turned over but the server's UTC date hasn't.
  const today = resolveBusinessToday(profile.timezone);
  // Spending Impact always parses the message. Anywhere else a what-if is
  // calculated only for an unmistakable planned purchase with an amount, so
  // "how much did I spend on rice?" or "what if I sell 3,000 a day?" never
  // turns into a purchase simulation.
  const extracted = extractScenario(question);
  // A cost-cut what-if is not a planned purchase, even when it says "spending".
  const reductionIf = module === "Spending Impact" ? null : reductionWhatIf(question);
  const otherWhatIf = reductionIf !== null;
  const askedWhatIf =
    module !== "Spending Impact" &&
    !otherWhatIf &&
    extracted.amount !== null &&
    HYPOTHETICAL_CUE.test(question) &&
    PURCHASE_WORD.test(question);
  const scenario = module === "Spending Impact" || askedWhatIf ? extracted : undefined;
  // The period the question names ("January", "last month", "ngayong linggo"),
  // or null for the default rolling window. Budget figures are month-to-date
  // by definition and deliberately ignore it.
  //
  // "What about last year?" names a period but no topic: it borrows the topic
  // (and, when it names none, the period) of the question before it.
  const resolved = resolveQuestion(
    question, today, options.priorQuestions, !(askedWhatIf || otherWhatIf || module === "Spending Impact"),
  );
  const { followUp, topicText, listedMonths, breakdown } = resolved;
  const asksAboutNet = module === "Dashboard" && /\bnet\b/i.test(topicText);
  // Precedence: named in the question > borrowed by a follow-up > implied by a
  // breakdown ("by month" = this year) > the page's selector > the default window.
  const fromPage = !resolved.period && options.pagePeriod && PAGE_PERIOD_MODULES.has(module)
    ? questionPeriodFromSelection(options.pagePeriod)
    : null;
  const period = resolved.period ?? fromPage;
  // Where the period came from, for the answer's "How Fin got this" list. Mirrors resolveQuestion's order.
  const periodSource: PeriodSource | null = !period
    ? null
    : fromPage
      ? "page"
      : extractQuestionPeriod(question, today)
        ? "question"
        : followUp && options.priorQuestions?.length && extractQuestionPeriod(options.priorQuestions.at(-1)!, today)
          ? "follow-up"
          : "breakdown";
  // Recovery is always monthly. An unrelated dashboard filter or budget allowance would misstate it.
  if (!options.focus && RECOVERY_QUESTION.test(topicText)) {
    return recoveryContext(userId, profile.id, resolved.period, fromPage ? null : periodSource, today);
  }
  const refs = new ReferenceRegistry();
  const intents = [
    ...(followUp ? ["follow-up"] : []),
    ...(breakdown ? [`breakdown:${breakdown.subject}:${breakdown.groupBy}`] : []),
    ...(options.focus ? [`focus:${options.focus.kind}`] : []),
  ];

  // One expense-behaviour read per message, shared by the snapshot and the
  // Expense Insights block (identical arguments, so a second read could only
  // return the same rows at more cost).
  const loadBehavior = once(() => loadExpenseBehaviorForContext(userId, profile.id, periodSelectionOf(period)));


  // The focus resolves first and on its own: when it is strict and does not
  // belong to this owner, nothing else should be read or billed.
  const focus = options.focus
    ? await focusLines(profile, options.focus, refs, options.strictFocus ?? false)
    : { lines: [], actions: [] };

  const comparedMonths = extractComparedMonths(question, today);
  const checksCompleteness = module === "Dashboard" || COMPLETENESS_CUE.test(question);
  // The planner is a billed model call, so it runs only when a fixed block has
  // not already answered: no breakdown, no month comparison, no what-if, no
  // flag in focus, and the question asks for a ranking, filter or comparison.
  const plansLookups =
    options.planLookups !== undefined &&
    !breakdown && !comparedMonths && !askedWhatIf && !otherWhatIf && !options.focus &&
    module !== "Spending Impact" &&
    LOOKUP_CUE.test(question);
  const onlyMonths = listedMonths.length >= 3
    ? listedMonths.map((month) => (month.selection.kind === "month" ? month.selection.month : "")).filter(Boolean)
    : undefined;
  const [
    grouped, lookups, basis,
    snapshot, matches, filtered, whatIf, costCut, comparison, vendors, completeness,
    recorded, recurring, activity, alerts, upcoming, ...details
  ] = await Promise.all([
    breakdown
      ? breakdownBlock(profile, today, breakdown, period ?? { selection: { kind: "rolling", days: DEFAULT_PERIOD_DAYS }, label: periodLabelOf(null) }, onlyMonths)
      : Promise.resolve(EMPTY_RICH),
    plansLookups
      ? lookupBlock(userId, profile, today, topicText, options.planLookups!, refs, fromPage ? { period: fromPage, question } : null)
      : Promise.resolve(EMPTY_RICH),
    answerBasis(profile, today, period),
    buildFinancialSnapshot(
      userId,
      profile,
      today,
      { behavior: loadBehavior },
      { refs, period }
    ),
    matchingRecordLines(profile, topicText, today, period, refs),
    // A what-if amount is a plan, not a filter on past records.
    askedWhatIf || otherWhatIf || module === "Spending Impact"
      ? Promise.resolve<string[]>([])
      : amountFilterLines(profile, question, today, period, refs),
    askedWhatIf ? spendingImpactLines(userId, profile, extracted) : Promise.resolve<string[]>([]),
    reductionIf && module !== "Budget Target" ? reductionWhatIfLines(userId, profile, question, reductionIf, period) : Promise.resolve<string[]>([]),
    comparedMonths ? monthComparisonLines(profile, today, comparedMonths) : Promise.resolve<string[]>([]),
    topVendorLines(profile, today, period),
    checksCompleteness ? completenessLines(profile, today) : Promise.resolve<string[]>([]),
    recordedTransactionBlock(profile, today, question, refs),
    RECURRING_CUE.test(question) ? recurringCandidateBlock(profile) : Promise.resolve(EMPTY_BLOCK),
    recentActivityLines(profile),
    unreadAlertLines(userId, profile, module !== "Dashboard"),
    upcomingPaymentLines(profile, today),
    ...moduleDetailPromises(userId, profile, module, scenario, loadBehavior, reductionOpportunity, refs, period, asksAboutNet),
  ]);

  const actions: ChatAction[] = [...focus.actions, ...recorded.actions, ...recurring.actions, ...grouped.actions, ...lookups.actions];
  if (scenario?.amount != null && scenario.amount > 0) {
    actions.push({ kind: "open-spending-impact", amount: scenario.amount, label: "Open this in Spending Impact" });
  }

  // What the question asked for comes straight after the snapshot, so the
  // budget drops background blocks before it drops the answer.
  //
  // A question in a starter's exact wording gets that starter's evidence block
  // moved up to sit after the focus, so the budget cannot drop the one fact
  // the question was picked for (lib/askStarters).
  const starterSignal = starterSignalOf(question);
  if (starterSignal) logger.info({ event: "ask_starter_asked", module, signal: starterSignal }, "Ask FinSight starter asked");
  const blocks = promoteEvidence([
    snapshot,
    recordBalanceLines(basis, periodLabelOf(period)),
    grouped.lines,
    lookups.lines,
    recorded.lines,
    matches,
    filtered,
    whatIf,
    costCut,
    comparison,
    recurring.lines,
    completeness,
    vendors,
    activity,
    alerts,
    ...details,
    // Last on purpose: the budget drops from the end, so this goes first.
    upcoming,
  ], starterSignal ? EVIDENCE_HEADER[starterSignal] : asksAboutNet ? DASHBOARD_NET_HEADER : null);
  const priorityLines = [
    ...profileLines(profile),
    ...focus.lines,
    ...blocks.flat(),
  ];
  const requiredTailLines = [
    "",
    steeringLine(module, module === "Expense Insights" && Boolean(reductionOpportunity), askedWhatIf),
    ...(focus.lines.length > 0
      ? ["The owner opened this chat from the specific item described under \"THE FLAG/RECORD THE OWNER IS ASKING ABOUT\" above. That item comes first."]
      : []),
    fromPage
      ? `The owner did not name a period. The page they asked from shows ${fromPage.label}, so figures labelled with that period cover it; budget figures are always the current month to date. Say "${fromPage.label}" when you give those figures.`
      : period
      ? `The owner asked about ${period.label}. Figures labelled with that period cover it; budget figures are always the current month to date.`
      : `No period was named, so figures cover the last ${DEFAULT_PERIOD_DAYS} days unless labelled otherwise.`,
    `Today's date: ${utcDateKey(today)}. All amounts are Philippine pesos.`,
  ];

  const context = contextWithinBudget(tagFinancialFacts(priorityLines), requiredTailLines);
  // A table is shown only when its block survived the budget: the answer must
  // never sit beside a list the model was not given.
  const tableBlock = [grouped, lookups].find((block) => block.table && context.includes(block.lines[1] ?? " "));
  return {
    context,
    scenario,
    references: new Map([...refs.entries].filter(([tag]) => context.includes(tag))),
    actions,
    period: period?.label ?? null,
    periodSource,
    table: tableBlock?.table ?? null,
    basis,
    intents: [...intents, ...whatIfIntents(context, scenario?.amount != null), ...lookups.intents],
  };
}
