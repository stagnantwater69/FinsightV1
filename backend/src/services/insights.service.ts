import { prisma } from "../config/prisma";
import type { Prisma } from "@prisma/client";
import { requireOwnedBusinessProfile } from "../lib/ownership";
import { effectiveCostType } from "../lib/expenseCostBehavior";
import { ApiError } from "../middleware/error.middleware";
import { impactBand, scanUnusualExpenses } from "./analysis.service";

// All day boundaries are UTC — record dates are date-only values stored at
// UTC midnight, so local-time boundaries drop or double-count the edge days.
// See lib/dates.ts.
//
// Which calendar day counts as "today" is a separate question, and the answer
// is the business's own IANA timezone (resolveBusinessToday), not the server's
// clock. It still produces a
// UTC-midnight-encoded Date, so it plugs into these same date-only boundary
// helpers unchanged.
import {
  resolveBusinessToday,
  utcAddDays,
  utcDateKey,
  utcEndOfDay,
  utcMonthKey,
  utcStartOfMonth,
} from "../lib/dates";
import {
  describeWindow,
  resolveReportingWindow,
  windowDateFilter,
  type PeriodSelection,
} from "../lib/reportingPeriod";
import {
  loadBoundedCategoryHistory,
  loadBoundedCategoryHistoryForCategories,
  loadCategoryHistoryCoverage,
} from "./anomalyDetection/categoryStatistics.service";
import { DEFAULT_DETECTION_CONFIG } from "./anomalyDetection/config";
import { MAXIMUM_WINDOW_RECORDS } from "./anomalyDetection/trend.service";
import {
  calculateAvailableFundsForOwnedBusiness,
  COUNTED_EXPENSE,
} from "./financialPosition.service";
import {
  requireOwnedBusinessContext,
  type OwnedBusinessContext,
} from "./ownedBusinessContext.service";
import { nonnegativeMoneyAmountSchema } from "../lib/money";

// ============================================================
// Expense Behavior Analysis
// ============================================================

/**
 * The most recent expense a business has, or null.
 *
 * WHAT IT IS FOR. Every window on this page is measured back from a point, and
 * that point has always been today. For a business that is recording daily
 * that is right. For one whose history was imported — the case CSV import now
 * actively invites — today can be a year past the last record, and every window
 * lands in a gap: the page loads, finds nothing, and says "no expenses
 * recorded", which for someone who has just imported hundreds is simply false.
 *
 * Returning the date lets the client OFFER the window that has data, by name,
 * instead of leaving the owner to guess that a control exists and which value
 * to give it.
 */
async function latestExpenseDate(businessProfileId: number, latest: Date): Promise<Date | null> {
  const row = await prisma.expenseRecord.findFirst({
    // Up to the business's today: a future-dated record is not the latest expense.
    where: { businessProfileId, date: { lte: utcEndOfDay(latest) } },
    orderBy: { date: "desc" },
    select: { date: true },
  });
  return row?.date ?? null;
}

/**
 * Spending over the window as a chart series, one point per day, or per month
 * when the window is all time.
 *
 * Every day in range is emitted, including the ones with no spending: dropping
 * empty days would silently compress the x-axis and turn a quiet fortnight
 * into a flat line that looks like steady spending.
 *
 * A week or month still in progress stops at today (or at the last record, if
 * one is dated later). Plotting the rest of September as zero-spend days
 * would pull the chart's "usual day" line down with days that have not
 * happened. A legacy rolling window keeps its full length, as it always has.
 *
 * All time is bucketed by calendar month, from the first month with an expense
 * to the last: three years of daily points is a solid bar, not a chart.
 */
export function spendSeries(
  window: ReturnType<typeof resolveReportingWindow>,
  today: Date,
  byDay: { date: Date; _sum: { amount: Prisma.Decimal | number | null }; _count: number }[],
): { dailyTotals: { date: string; total: number; count: number }[]; dailyBucket: "day" | "month" } {
  if (!window.start || !window.end) {
    if (byDay.length === 0) return { dailyTotals: [], dailyBucket: "month" };
    const times = byDay.map((group) => group.date.getTime());
    const first = utcStartOfMonth(new Date(Math.min(...times)));
    const last = utcStartOfMonth(new Date(Math.max(...times)));
    const monthly = new Map<string, { total: number; count: number }>();
    for (let d = first; d <= last; d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1))) {
      monthly.set(utcMonthKey(d), { total: 0, count: 0 });
    }
    for (const group of byDay) {
      const entry = monthly.get(utcMonthKey(group.date));
      if (entry) {
        entry.total += Number(group._sum.amount ?? 0);
        entry.count += group._count;
      }
    }
    return {
      dailyTotals: [...monthly.entries()].map(([month, v]) => ({ date: `${month}-01`, total: v.total, count: v.count })),
      dailyBucket: "month",
    };
  }

  let seriesEnd = window.end;
  if (window.kind !== "rolling" && today < window.end) {
    const latestRecord = byDay.reduce<Date | null>((latest, group) => (!latest || group.date > latest ? group.date : latest), null);
    const lastShown = latestRecord && latestRecord > today ? latestRecord : today;
    seriesEnd = lastShown < window.start ? window.start : lastShown;
  }

  const dailyMap = new Map<string, { total: number; count: number }>();
  for (let d = window.start; d <= seriesEnd; d = utcAddDays(d, 1)) {
    dailyMap.set(utcDateKey(d), { total: 0, count: 0 });
  }
  for (const group of byDay) {
    const entry = dailyMap.get(utcDateKey(group.date));
    if (entry) {
      entry.total = Number(group._sum.amount ?? 0);
      entry.count = group._count;
    }
  }
  return {
    dailyTotals: [...dailyMap.entries()].map(([date, v]) => ({ date, total: v.total, count: v.count })),
    dailyBucket: "day",
  };
}

export async function getExpenseBehaviorForOwnedBusiness(
  context: OwnedBusinessContext,
  /**
   * The period to read. A number is the legacy rolling window of that many
   * days, which the mobile client and the AI context still ask for; the web
   * period filter sends a selection (this week, a calendar month, all time).
   * See lib/reportingPeriod.ts for what each one covers.
   */
  period: number | PeriodSelection,
  /**
   * The day a legacy rolling window ENDS on. Defaults to today, which is every
   * existing caller's behaviour. Ignored when `period` is a selection.
   */
  endDate?: Date,
  options: { maximumAnalysisCategories?: number; includeComparisonCounts?: boolean } = {},
) {
  const { profile } = context;
  const businessProfileId = profile.id;

  // The business's own calendar day, not the server's: between local midnight
  // and 08:00 in Manila, a UTC "today" put the owner's newest expense outside
  // both the current window and the previous one, so a morning's spending
  // showed up in neither the period total nor the comparison against it.
  const businessToday = resolveBusinessToday(profile.timezone);
  const selection: PeriodSelection =
    typeof period === "number" ? { kind: "rolling", days: period, ...(endDate ? { endDate } : {}) } : period;
  const window = resolveReportingWindow(selection, businessToday);
  // Where the unusual-expense baseline is anchored: the end of a finished
  // period, otherwise today. A past month is judged against what was normal
  // then, not against spending that came after it.
  const today = window.end && window.end < businessToday ? window.end : businessToday;
  const periodDays = window.days ?? 0;

  const dateFilter = windowDateFilter(window, businessToday);
  const currentWindow = { businessProfileId, ...COUNTED_EXPENSE, ...(dateFilter ? { date: dateFilter } : {}) };
  const previousWindow = window.previous
    ? { businessProfileId, ...COUNTED_EXPENSE, date: windowDateFilter(window.previous, businessToday) }
    : null;
  const maximumAnalysisCategories = options.maximumAnalysisCategories === undefined
    ? null
    : Math.max(1, Math.floor(options.maximumAnalysisCategories));
  const cappedCurrentByCategory = maximumAnalysisCategories === null
    ? null
    : await prisma.expenseRecord.groupBy({
        by: ["categoryId"],
        where: currentWindow,
        _sum: { amount: true },
        _count: true,
        orderBy: [{ _sum: { amount: "desc" } }, { categoryId: "asc" }],
        take: maximumAnalysisCategories,
      });
  let selectedAnalysisCategoryIds: number[] | null = cappedCurrentByCategory
    ? cappedCurrentByCategory.map((group) => group.categoryId)
    : null;
  if (
    selectedAnalysisCategoryIds !== null
    && maximumAnalysisCategories !== null
    && selectedAnalysisCategoryIds.length < maximumAnalysisCategories
    && previousWindow
  ) {
    const remaining = maximumAnalysisCategories - selectedAnalysisCategoryIds.length;
    const previousOnly = await prisma.expenseRecord.groupBy({
      by: ["categoryId"],
      where: {
        ...previousWindow,
        ...(selectedAnalysisCategoryIds.length > 0
          ? { categoryId: { notIn: selectedAnalysisCategoryIds } }
          : {}),
      },
      _sum: { amount: true },
      orderBy: [{ _sum: { amount: "desc" } }, { categoryId: "asc" }],
      take: remaining,
    });
    selectedAnalysisCategoryIds = [
      ...selectedAnalysisCategoryIds,
      ...previousOnly.map((group) => group.categoryId),
    ];
  }
  const selectedCategoryFilter = selectedAnalysisCategoryIds
    ? { categoryId: { in: selectedAnalysisCategoryIds } }
    : {};
  const selectedCurrentWindow = { ...currentWindow, ...selectedCategoryFilter };
  const selectedPreviousWindow = previousWindow
    ? { ...previousWindow, ...selectedCategoryFilter }
    : null;
  const coverageCurrentWindow = {
    ...(dateFilter.gte ? { start: dateFilter.gte } : {}),
    end: dateFilter.lte,
  };
  const coveragePreviousWindow = previousWindow
    ? {
        ...(previousWindow.date.gte ? { start: previousWindow.date.gte } : {}),
        end: previousWindow.date.lte,
      }
    : undefined;

  // Capped AI calls restrict category detail queries to the selected ids.
  // Separate aggregates keep the period totals exact across every category.
  const [
    currentRecords,
    currentByCategory,
    currentByDay,
    previousByCategory,
    categories,
    boundedCategoryHistory,
    categoryHistoryCoverage,
    currentTotal,
    previousTotal,
    latestExpense,
  ] = await Promise.all([
    prisma.expenseRecord.findMany({
      // Explicit projection, not the whole row. A 366-day window on a busy
      // account is thousands of records, and every column this does not name
      // is bytes over the wire and a Decimal/Date object built for nothing.
      // These five are exactly what the unusual-expense scan and its output read.
      where: selectedCurrentWindow,
      select: { id: true, categoryId: true, amount: true, date: true, description: true },
      // Bounded on the trend detector's ceiling, newest first: past it, an
      // account loses the oldest end of the window, not what was just entered.
      orderBy: [{ date: "desc" }, { id: "desc" }],
      take: MAXIMUM_WINDOW_RECORDS,
    }),
    cappedCurrentByCategory
      ?? prisma.expenseRecord.groupBy({
        by: ["categoryId"],
        where: currentWindow,
        _sum: { amount: true },
        _count: true,
      }),
    // Record dates are date-only values stored at UTC midnight, so the column
    // itself is the daily bucket — no truncation or raw SQL needed.
    prisma.expenseRecord.groupBy({ by: ["date"], where: currentWindow, _sum: { amount: true }, _count: true }),
    // All time has nothing before it to compare with.
    selectedPreviousWindow
      ? prisma.expenseRecord.groupBy({
          by: ["categoryId"],
          where: selectedPreviousWindow,
          _sum: { amount: true },
          _count: true,
        })
      : Promise.resolve([] as { categoryId: number; _sum: { amount: Prisma.Decimal | null }; _count: number }[]),
    prisma.expenseCategory.findMany({
      where: {
        businessProfileId,
        ...(selectedAnalysisCategoryIds ? { id: { in: selectedAnalysisCategoryIds } } : {}),
      },
    }),
    selectedAnalysisCategoryIds
      ? loadBoundedCategoryHistoryForCategories(
          businessProfileId,
          today,
          selectedAnalysisCategoryIds,
          DEFAULT_DETECTION_CONFIG.baselineDays,
          DEFAULT_DETECTION_CONFIG.maximumCategoryRecords,
        )
      : loadBoundedCategoryHistory(
          businessProfileId,
          today,
          DEFAULT_DETECTION_CONFIG.baselineDays,
          DEFAULT_DETECTION_CONFIG.maximumCategoryRecords,
        ),
    selectedAnalysisCategoryIds
      ? loadCategoryHistoryCoverage(
          businessProfileId,
          today,
          DEFAULT_DETECTION_CONFIG.baselineDays,
          coverageCurrentWindow,
          coveragePreviousWindow,
        )
      : Promise.resolve(null),
    selectedAnalysisCategoryIds
      ? prisma.expenseRecord.aggregate({ where: currentWindow, _sum: { amount: true } })
      : Promise.resolve(null),
    selectedAnalysisCategoryIds && previousWindow
      ? prisma.expenseRecord.aggregate({ where: previousWindow, _sum: { amount: true } })
      : Promise.resolve(null),
    latestExpenseDate(businessProfileId, businessToday),
  ]);

  const categoryName = new Map(categories.map((c) => [c.id, c.name]));
  // [ADDED] Plan §5.2/§15 Phase 5 — owner-controlled cost-behavior classification.
  // `categories` already loads the full row (no `select`), so this is a plain
  // in-memory lookup, not an extra query. Lowercased to match this codebase's
  // existing enum-to-API convention (e.g. `direction`/`detectedBy` below).
  const categoryCostBehavior = new Map(categories.map((c) => [c.id, effectiveCostType(c.costBehavior, c.name, profile.type, c.costBehaviorIsManual)]));

  const currentTotals = new Map(currentByCategory.map((g) => [g.categoryId, Number(g._sum.amount ?? 0)]));
  // How many expenses make up each category's total. A category can be large
  // because of one big purchase or because of forty small ones, and those are
  // completely different problems — the count is what tells them apart.
  const currentCounts = new Map(currentByCategory.map((g) => [g.categoryId, g._count]));
  const previousTotals = new Map(previousByCategory.map((g) => [g.categoryId, Number(g._sum.amount ?? 0)]));

  const categoryIds = new Set([...currentTotals.keys(), ...previousTotals.keys()]);
  const categoryTrends = [...categoryIds]
    .map((categoryId) => {
      const current = currentTotals.get(categoryId) ?? 0;
      const previous = previousTotals.get(categoryId) ?? 0;
      const direction: "up" | "down" | "flat" = current > previous ? "up" : current < previous ? "down" : "flat";
      // null = "new spending this period, no prior baseline to compare against" —
      // distinct from 0%, which means genuinely unchanged.
      const percentChange = previous > 0 ? ((current - previous) / previous) * 100 : current > 0 ? null : 0;
      return {
        categoryId,
        categoryName: categoryName.get(categoryId) ?? "Unknown",
        current,
        previous,
        direction,
        percentChange,
        recordCount: currentCounts.get(categoryId) ?? 0,
        // [ADDED] Plan §5.2/§15 Phase 5. "unclassified" (the default) when a
        // category id isn't in `categories` at all — cannot happen in
        // practice since `categoryIds` is derived from records against these
        // same categories, but keeps this total.
        costBehavior: (categoryCostBehavior.get(categoryId) ?? "UNCLASSIFIED").toLowerCase() as
          | "fixed"
          | "variable"
          | "mixed"
          | "unclassified",
        // The absolute peso movement, alongside the percentage. A 300% rise on
        // a PHP 200 category is a rounding error; a 12% rise on rent is not.
        // Percent alone routinely puts the first at the top of a "biggest
        // change" list and buries the second.
        change: current - previous,
      };
    })
    .sort((a, b) => b.current - a.current);

  // ============================================================
  // Period totals
  // ============================================================
  // Summed here rather than in the client so every surface that shows "total
  // expenses this period" reads the same number. The share percentages on the
  // client all divide by `totals.current`, which is what keeps the donut and
  // the summary table from disagreeing.
  const totalCurrent = selectedAnalysisCategoryIds
    ? Number(currentTotal?._sum.amount ?? 0)
    : [...currentTotals.values()].reduce((s, v) => s + v, 0);
  const totalPrevious = selectedAnalysisCategoryIds
    ? Number(previousTotal?._sum.amount ?? 0)
    : [...previousTotals.values()].reduce((s, v) => s + v, 0);

  // ============================================================
  // Daily spend series
  // ============================================================
  // Answers "when does the money actually leave?" — the question a category
  // breakdown cannot. Every day in the period is emitted, including the ones
  // with no spending: dropping empty days would silently compress the x-axis
  // and turn a quiet fortnight into a flat line that looks like steady
  // spending.
  const { dailyTotals, dailyBucket } = spendSeries(window, businessToday, currentByDay);

  // Unusual-expense detection: leave-one-out Z-score/IQR against a bounded
  // rolling baseline. Years-old prices no longer distort today's normal, and
  // a high-volume category cannot make this request load unlimited history.
  // Current-period candidates are merged even when they sit just outside the
  // baseline (the API permits a 366-day view), so a visible row is never
  // silently omitted from eligibility checks.
  //
  // THE MERGE CARRIES THE SAME PER-CATEGORY CEILING THE BASELINE DOES.
  // `loadBoundedCategoryHistory` caps each category in SQL; the merge used to
  // add the selected period on top without a limit, so a category with 20,000
  // records in the window handed all 20,000 to a leave-one-out scan on a
  // synchronous path an authenticated GET holds. `maximumCategoryRecords` is
  // the ceiling every sibling detector applies. Newest first, so what it can
  // drop is the oldest end of the window, not spending just entered.
  const maximumPerCategory = DEFAULT_DETECTION_CONFIG.maximumCategoryRecords;
  const recordsByCategory = new Map<number, Map<number, { id: number; amount: number }>>();
  for (const categoryId of selectedAnalysisCategoryIds ?? []) {
    recordsByCategory.set(categoryId, new Map());
  }
  for (const r of boundedCategoryHistory) {
    const records = recordsByCategory.get(r.categoryId) ?? new Map();
    records.set(r.id, { id: r.id, amount: Number(r.amount) });
    recordsByCategory.set(r.categoryId, records);
  }
  const currentNewestFirst = [...currentRecords].sort(
    (a, b) => b.date.getTime() - a.date.getTime() || b.id - a.id,
  );
  const selectedAnalysisCategories = selectedAnalysisCategoryIds
    ? new Set(selectedAnalysisCategoryIds)
    : null;
  for (const r of currentNewestFirst) {
    if (selectedAnalysisCategories && !selectedAnalysisCategories.has(r.categoryId)) continue;
    const records = recordsByCategory.get(r.categoryId) ?? new Map();
    if (!records.has(r.id) && records.size >= maximumPerCategory) continue;
    records.set(r.id, { id: r.id, amount: Number(r.amount) });
    recordsByCategory.set(r.categoryId, records);
  }
  const byCategory = new Map(
    [...recordsByCategory].map(([categoryId, records]) => [categoryId, [...records.values()]]),
  );
  const currentRecordById = new Map(currentRecords.map((r) => [r.id, r]));

  /*
   * Unusual by z-score OR by IQR, AND materially different in peso terms — see
   * isUnusualExpense. The two statistical tests are blind in different places,
   * and the peso floor is what stops either of them reporting a difference too
   * small for an owner to care about.
   *
   * The leave-one-out arithmetic itself now lives in `scanUnusualExpenses`,
   * which amortises it across the category instead of rebuilding (and
   * re-sorting) every candidate's baseline from scratch. Same tests, same
   * thresholds, same numbers — see the note above that function for why the
   * one input family an O(1) update cannot handle is still computed the old
   * way. Only candidates inside the selected period are reportable, which is
   * what `currentRecordById.has` expresses; the whole bounded history still
   * forms the baseline.
   */
  const scan = scanUnusualExpenses(byCategory, (id) => currentRecordById.has(id));

  const unusualExpenses = scan.unusual.map((hit) => {
    const currentRecord = currentRecordById.get(hit.id)!;
    return {
      id: hit.id,
      description: currentRecord.description,
      amount: hit.amount,
      date: currentRecord.date,
      categoryId: hit.categoryId,
      categoryName: categoryName.get(hit.categoryId) ?? "Unknown",
      zScore: hit.zScore,
      categoryMean: hit.categoryMean,
      categoryStdDev: hit.categoryStdDev,
      // Which test caught it. A flag an owner can be shown the reason for
      // is worth more than one they have to take on trust.
      detectedBy: hit.detectedBy,
    };
  });
  const insufficientHistoryCategories = scan.insufficientHistory.map((entry) => ({
    categoryId: entry.categoryId,
    categoryName: categoryName.get(entry.categoryId) ?? "Unknown",
    historyCount: entry.historyCount,
  }));
  const analysisCoverage = categoryHistoryCoverage
    ? {
        eligibleCategoryCount: categoryHistoryCoverage.eligibleCategoryCount,
        analyzedCategoryCount: selectedAnalysisCategoryIds?.length ?? byCategory.size,
        omittedCategoryCount: Math.max(
          0,
          categoryHistoryCoverage.eligibleCategoryCount - (selectedAnalysisCategoryIds?.length ?? byCategory.size),
        ),
        insufficientHistoryCategoryCount: Math.max(
          categoryHistoryCoverage.insufficientHistoryCategoryCount,
          insufficientHistoryCategories.length,
        ),
      }
    : null;

  unusualExpenses.sort((a, b) => Math.abs(b.zScore) - Math.abs(a.zScore));

  const recordDays = currentByDay.map((group) => group.date.getTime());
  return {
    // All time spans what the business actually has, not an invented range.
    periodStart: window.start ?? (recordDays.length ? new Date(Math.min(...recordDays)) : businessToday),
    periodEnd: window.end ?? (recordDays.length ? new Date(Math.max(...recordDays)) : businessToday),
    previousPeriodStart: window.previous?.start ?? null,
    previousPeriodEnd: window.previous?.end ?? null,
    periodDays,
    /** The resolved window, as date keys. */
    period: describeWindow(window),
    totals: { current: totalCurrent, previous: totalPrevious },
    ...(options.includeComparisonCounts ? {
      previousCounts: new Map(previousByCategory.map(row => [row.categoryId, row._count])),
    } : {}),
    dailyTotals,
    /** "month" when the series is too long to read one point per day (all time). */
    dailyBucket,
    categoryTrends,
    unusualExpenses,
    insufficientHistoryCategories,
    ...(analysisCoverage ? { analysisCoverage } : {}),
    /**
     * Where this business's expenses actually are, independent of the window
     * above — so an empty period can tell the owner the difference between
     * "you have never recorded an expense" and "you have plenty, just none
     * lately", which are opposite situations that looked identical.
     */
    latestExpenseDate: latestExpense,
  };
}

export type ExpenseBehaviorResult = Awaited<ReturnType<typeof getExpenseBehaviorForOwnedBusiness>>;

export async function getExpenseBehavior(
  userId: number,
  businessProfileId: number,
  period: number | PeriodSelection,
  endDate?: Date,
  options: { maximumAnalysisCategories?: number } = {},
): Promise<ExpenseBehaviorResult> {
  const context = await requireOwnedBusinessContext(userId, businessProfileId);
  return getExpenseBehaviorForOwnedBusiness(context, period, endDate, options);
}

// ============================================================
// Spending-Impact Assessment (pure calculation, nothing persisted)
// ============================================================

export async function simulateSpendingImpact(
  userId: number,
  businessProfileId: number,
  plannedAmount: number,
  /** A legacy rolling `periodDays`, or a period filter selection. */
  period: number | PeriodSelection = 30
) {
  const parsedAmount = nonnegativeMoneyAmountSchema.safeParse(plannedAmount);
  if (!parsedAmount.success) {
    throw new ApiError(400, parsedAmount.error.issues[0]?.message ?? "Planned amount is invalid");
  }

  const context = await requireOwnedBusinessContext(userId, businessProfileId);
  const { profile } = context;

  // Business-local "today" — see getExpenseBehavior above. The recent-spending
  // baseline this compares a planned purchase against must not silently drop
  // the day the owner is standing in.
  const today = resolveBusinessToday(profile.timezone);
  const selection: PeriodSelection = typeof period === "number" ? { kind: "rolling", days: period } : period;
  const window = resolveReportingWindow(selection, today);
  const dates = windowDateFilter(window, today);
  const periodDays = window.days ?? 0;
  const periodStart = window.start;

  const [expenseAgg, availableFundsCalculation] = await Promise.all([
    // Same records Available Funds deducts: no pending review, flagged
    // duplicate, unfinished import or unconfirmed receipt.
    prisma.expenseRecord.aggregate({
      where: { businessProfileId, ...COUNTED_EXPENSE, ...(dates ? { date: dates } : {}) },
      _sum: { amount: true },
    }),
    calculateAvailableFundsForOwnedBusiness(context, today),
  ]);

  const availableFunds = availableFundsCalculation.calculatedAmount;
  const spendableFunds = Math.max(0, availableFunds);
  const resultingFunds = availableFunds - plannedAmount;
  const percentOfFunds = availableFunds > 0 ? (plannedAmount / availableFunds) * 100 : plannedAmount > 0 ? Infinity : 0;
  const exceedsFunds = plannedAmount > spendableFunds;

  // Threshold base differs by context, deliberately: Records flags a large
  // expense against Expected Monthly Expenses (is this big for my cost
  // base?), while this simulator measures it against Available Business
  // Funds (can I absorb this right now?). Same configurable percentage
  // either way — see A2 in the build notes.
  const thresholdPercent = Number(profile.largeExpenseThresholdPercent);

  const currentPeriodExpenses = Number(expenseAgg._sum.amount ?? 0);
  const updatedPeriodExpenses = currentPeriodExpenses + plannedAmount;

  return {
    periodDays,
    periodStart,
    periodEnd: window.end ?? today,
    period: describeWindow(window),
    plannedAmount,
    thresholdPercent,
    thresholdAmount: spendableFunds * (thresholdPercent / 100),
    // Infinity is possible here (zero funds, nonzero spend); the
    // controller caps it, since JSON has no Infinity.
    percentOfFunds,
    impactBand: Number.isFinite(percentOfFunds)
      ? impactBand(percentOfFunds, thresholdPercent)
      : ("High Impact" as const),
    exceedsFunds,
    funds: { before: availableFunds, after: resultingFunds },
    availableFundsCalculation,
    periodExpenses: { before: currentPeriodExpenses, after: updatedPeriodExpenses },
    // Retained for the existing callers that read these flat names.
    availableFunds,
    resultingFunds,
  };
}


// ============================================================
// Price context — "is this a fair price?", answered from their own records
// ============================================================

/**
 * What this owner has actually paid, next to what they are about to pay.
 *
 * WHY THIS IS NOT AN AI ANSWER. "Is ₱11,000 the right price for a display
 * fridge?" is a question about the Cebu appliance market on the day it is
 * asked, and a language model does not know that — it would produce a
 * confident range with nothing behind it, which is the one failure this
 * codebase spends most of its grounding rules preventing. What FinSight
 * genuinely knows is the owner's OWN history: what they paid the last time
 * they bought something described this way, and what a purchase in this
 * category usually costs them. That is a real answer to "is this normal for
 * me", computed here and never written by a model.
 *
 * TWO SIGNALS, strongest first:
 *   1. Records whose description contains the same significant words — the
 *      closest thing to "the last time I bought this exact thing".
 *   2. The spread of amounts in the category the item would be filed under.
 *
 * A business with no history gets `comparison: "no-history"` and the card says
 * so, rather than a comparison against a median of nothing.
 */

export type PriceComparison = "no-history" | "no-amount" | "below" | "in-line" | "above" | "far-above";

export interface SimilarPurchase {
  description: string;
  amount: number;
  date: Date;
  categoryName: string;
}

export interface PurchasePriceContext {
  categoryId: number | null;
  categoryName: string | null;
  /** Records in that category over the window, whatever the description. */
  recordCount: number;
  /** The median, which a single ₱80,000 outlier cannot drag around. */
  typicalAmount: number | null;
  smallestAmount: number | null;
  largestAmount: number | null;
  /** The planned amount over the median. Null without an amount or a history. */
  multipleOfTypical: number | null;
  comparison: PriceComparison;
  /** Up to three past records that look like the same item, newest first. */
  similar: SimilarPurchase[];
  /** How far back this looked. */
  windowDays: number;
}

/** A year: long enough to catch an annual repurchase, short enough to still be today's prices. */
const PRICE_HISTORY_DAYS = 365;

/**
 * The words worth searching on.
 *
 * "Display fridge for the drinks" searches for "display" and "fridge" and
 * ignores the rest — three-letter-and-under words match half the ledger, and
 * a handful of common filler words ("for", "the", "new") are worse than
 * useless because they match everything while looking specific.
 */
const PRICE_STOP_WORDS = new Set([
  "and", "for", "the", "with", "new", "old", "our", "from", "this", "that", "one", "two",
  "buy", "buying", "purchase", "get", "some", "more", "extra", "pcs", "set", "unit", "units",
]);

export function significantWords(description: string): string[] {
  return description
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((word) => word.length > 3 && !PRICE_STOP_WORDS.has(word))
    // Three is plenty: each one is a LIKE over the description column, and the
    // fourth word of a phrase rarely narrows anything the first three did not.
    .slice(0, 3);
}

/**
 * The term handed to SQL for a search word.
 *
 * A plural and its singular are the same purchase — an owner who typed
 * "chairs" means the record that says "chair". The prefilter searches the
 * shorter form so both come back, and `describesSameItem` below decides
 * which of them actually count.
 */
export function searchTerm(word: string): string {
  return word.endsWith("s") && word.length > 4 ? word.slice(0, -1) : word;
}

const WORD_SPLIT = /[^a-z0-9]+/;

/** `chair` and `chairs`, `box` and `boxes` — the same thing, typed differently. */
function sameWord(a: string, b: string): boolean {
  return a === b || a + "s" === b || b + "s" === a || a + "es" === b || b + "es" === a;
}

/**
 * Does this record describe the item the owner asked about?
 *
 * THIS EXISTS BECAUSE `contains` IS A SUBSTRING MATCH, AND A SUBSTRING MATCH
 * LIES. An owner pricing a "house" was shown a snack receipt, because one of
 * its lines read "Piattos Roadhouse BBQ" and "Roadhouse" contains "house".
 * The same trap catches "oven" in "proven", "rice" in "price", "cart" in
 * "cartons" and "pack" in "backpack" — all of them ordinary words in an
 * ordinary ledger.
 *
 * That kind of wrong answer is worse here than anywhere else in FinSight: the
 * card presents this half as counted from the owner's own records rather than
 * written by AI, which is exactly the label that tells them to trust it.
 *
 * So the SQL `contains` stays as a cheap prefilter, and every candidate is
 * re-checked here against whole words before it is allowed to count.
 */
export function describesSameItem(description: string, words: string[]): boolean {
  if (words.length === 0) return false;
  const tokens = description.toLowerCase().split(WORD_SPLIT).filter(Boolean);
  return words.every((word) => tokens.some((token) => sameWord(token, word)));
}

/**
 * A description holding a whole basket rather than one purchase.
 *
 * A confirmed receipt scan writes every line it read into one record: "Piattos
 * Roadhouse BBQ (40g) - Bag, Mr. Chips Nacho Cheese (24g) - Bag, Presto Creams
 * Peanut Butter (30g) - Pack of 10, ...". The amount on that record is the
 * whole shop, so quoting it as what the owner paid "last time you bought
 * something like this" overstates the item's price by however many other
 * things were in the basket — even when the word match is genuine.
 *
 * Four or more comma-separated parts is the signal. Three or fewer is the
 * ordinary way anyone writes one thing down: "Rice, 25kg sack, premium".
 */
export function looksLikeBasket(description: string): boolean {
  return description.split(",").filter((part) => part.trim().length > 0).length >= 4;
}

/**
 * Where the planned amount sits against what this owner usually pays.
 *
 * The bands are deliberately wide. Prices move, sizes differ, and a 15%
 * difference from a median of four records is noise — calling that "above
 * what you usually pay" would train the owner to ignore the line entirely.
 */
export function comparePrice(plannedAmount: number | null, typicalAmount: number | null): PriceComparison {
  if (plannedAmount === null) return "no-amount";
  if (typicalAmount === null || typicalAmount <= 0) return "no-history";
  const multiple = plannedAmount / typicalAmount;
  if (multiple < 0.7) return "below";
  if (multiple <= 1.4) return "in-line";
  if (multiple <= 2.5) return "above";
  return "far-above";
}

function median(sorted: number[]): number | null {
  if (sorted.length === 0) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1]! + sorted[middle]!) / 2 : sorted[middle]!;
}

export async function buildPurchasePriceContext(
  userId: number,
  businessProfileId: number,
  description: string,
  plannedAmount: number | null,
  categoryId: number | null,
): Promise<PurchasePriceContext> {
  const profile = await requireOwnedBusinessProfile(userId, businessProfileId);

  const businessToday = resolveBusinessToday(profile.timezone);
  const since = utcAddDays(businessToday, -PRICE_HISTORY_DAYS);
  // Price history is what was actually paid, so it stops at today.
  const historyDates = { gte: since, lte: utcEndOfDay(businessToday) };
  const words = significantWords(description);

  /*
   * Every query here is scoped to this business profile, which the ownership
   * check above has already tied to this user. A description search that
   * reached across profiles would be a data leak wearing a helpful face.
   */
  const [candidateRecords, categoryRecords] = await Promise.all([
    words.length
      ? prisma.expenseRecord.findMany({
          where: {
            businessProfileId,
            date: historyDates,
            // AND, not OR: "display fridge" should find the fridge, not every
            // record with the word "display" in it.
            //
            // This is only the PREFILTER. `contains` is a substring match, so
            // it also returns "Roadhouse" for "house"; describesSameItem below
            // is what decides. Searching the singular stem keeps a plural and
            // its singular in the same result set for it to judge.
            AND: words.map((word) => ({
              description: { contains: searchTerm(word), mode: "insensitive" as const },
            })),
          },
          select: { description: true, amount: true, date: true, category: { select: { name: true } } },
          orderBy: { date: "desc" },
          // Deliberately more than the three that are shown: most of what the
          // substring prefilter returns is about to be thrown away, and taking
          // three here would mean three false matches crowding out the real
          // one further down the list.
          take: 30,
        })
      : Promise.resolve([]),
    categoryId
      ? prisma.expenseRecord.findMany({
          where: { businessProfileId, categoryId, date: historyDates },
          select: { amount: true },
          // Bounded: a busy category can hold thousands, and a median over the
          // most recent 200 is the same answer for a fraction of the read.
          orderBy: { date: "desc" },
          take: 200,
        })
      : Promise.resolve([]),
  ]);

  const category = categoryId
    ? await prisma.expenseCategory.findFirst({
        where: { id: categoryId, businessProfileId },
        select: { id: true, name: true },
      })
    : null;

  /*
   * What survives both checks, newest first, capped at the three the card
   * shows. An empty list here is the honest outcome when the only records
   * mentioning the word were mentioning a different thing: the card falls
   * back to the category spread, and says it has no matching purchase rather
   * than offering one it cannot stand behind.
   */
  const similarRecords = candidateRecords
    .filter((r) => describesSameItem(r.description, words) && !looksLikeBasket(r.description))
    .slice(0, 3);

  const amounts = categoryRecords.map((r) => Number(r.amount)).sort((a, b) => a - b);
  const typicalAmount = median(amounts);

  return {
    categoryId: category?.id ?? null,
    categoryName: category?.name ?? null,
    recordCount: amounts.length,
    typicalAmount,
    smallestAmount: amounts[0] ?? null,
    largestAmount: amounts[amounts.length - 1] ?? null,
    multipleOfTypical:
      plannedAmount !== null && typicalAmount && typicalAmount > 0
        ? Number((plannedAmount / typicalAmount).toFixed(2))
        : null,
    comparison: comparePrice(plannedAmount, typicalAmount),
    similar: similarRecords.map((r) => ({
      description: r.description,
      amount: Number(r.amount),
      date: r.date,
      categoryName: r.category.name,
    })),
    windowDays: PRICE_HISTORY_DAYS,
  };
}
