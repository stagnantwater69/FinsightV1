import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { InfoTip } from "../components/InfoTip";
import { SpendingChecksGuide } from "../lib/figureGuides";
import { IconTile } from "../components/IconTile";
import {
  ArrowDownRight,
  ArrowUpRight,
  Boxes,
  ShieldCheck,
  TrendingUp,
} from "lucide-react";
import { useBusinessProfiles } from "../context/BusinessProfileContext";
import { cachedApiGet, peekCachedApiData } from "../lib/serverStateApi";
import { expenseOverviewDetailRequest } from "../lib/screenRequests";
import { getErrorMessage } from "../lib/errors";
import { InsightsTabs } from "../components/AppShell";
import { AskFinSightButton } from "../components/AskFinSightButton";
import { SkeletonPanel, SkeletonStatTile } from "../components/Skeleton";
import { EmptyState } from "../components/EmptyState";
import { FinancialPositionDisclosure } from "../components/FinancialPositionPanel";
import { Button, ButtonLink } from "../components/Button";
import { useAddRecordPopups } from "../components/useAddRecordPopups";
import { formatMoney } from "../components/Money";
import { roundMoneyToCentavos } from "../lib/money";
import { CATEGORICAL_PALETTE } from "../lib/chartPalette";
import { RecurringAgenda } from "../components/RecurringAgenda";
import { ScheduleFormModal } from "./RecurringScheduleForm";
import { PageHead, Panel, Callout } from "../components/ui";
import { PeriodFilter } from "../components/PeriodFilter";
import { SeeAllFooter } from "../components/SeeAllFooter";
import { CandidateRow } from "./expenseInsight/reviewItems";
import { ExpenseCheck } from "./expenseInsight/ExpenseCheck";
import {
  CANDIDATES_PREVIEW_COUNT,
  EXPENSE_RECURRING_PATH,
  SCHEDULES_PREVIEW_COUNT,
  dismissRecurringPattern,
  openFindingsRequest,
  recurringPatternsRequest,
  recurringSchedulesRequest,
  watchRecurringPattern,
} from "./expenseInsight/reviewRequests";
import {
  ReportingPeriodScope,
  useReportingPeriod,
} from "../context/ReportingPeriodContext";
import {
  THIS_WEEK,
  periodLabel as periodCaptionOf,
  periodPhrase,
  previousLabel as previousLabelOf,
  type PeriodSelection,
} from "../lib/reportingPeriod";
import type {
  AnomalyFinding,
  AnomalyFindingPage,
  ExpenseBehavior as ExpenseInsightData,
  FlaggedRecordCounts,
  RecurringPattern,
  RecurringSchedule,
} from "../lib/types";
import type { DetailExpenseOverview } from "../lib/expenseOverview";
import { useServerStateRefresh } from "../lib/useServerStateRefresh";
import { KpiTile, PairBars, ShareBar } from "./expenseInsight/ExpenseVisuals";
import { useListDisclosure } from "../components/ListDisclosure";
import {
  loadPanel,
  type SupplementState,
  failedSupplementState,
  isDefinitiveScheduleUnavailable,
} from "./expenseInsight/supplement";
import { CategorySummary } from "./expenseInsight/CategorySummary";
import { ExpenseAnalysis } from "./expenseInsight/ExpenseAnalysis";
import { CashFlowSection } from "./expenseInsight/CashFlowSection";
import { SupplementNotice } from "./expenseInsight/ExpenseReview";

// The donut colours categories by rank, so the largest one is always slot 1.
// Slot 1 is byte-identical in the light and dark palettes (see the table in
// chartPalette.ts), which is why it can be read here without the theme hook.
const TOP_CATEGORY_COLOR = CATEGORICAL_PALETTE[0]!;

/**
 * Expense Insight.
 *
 * The audience is a small-business owner, not an accountant. So every panel
 * here answers a plain question in the order someone actually asks it:
 *
 *   1. How much did I spend, and is that a lot?      — the KPI row
 *   2-4. Where did it go, what changed, exactly      — Category summary table
 *   5. Anything I should act on?                     — Review status
 *
 * No panel assumes a term the reader might not have; increases lead with
 * pesos before percentages.
 *
 * Every share percentage on this screen divides by the SAME server-computed
 * `totals.current`. That sounds obvious and is exactly what mixed-denominator
 * dashboards get wrong — a donut saying 59.6% beside a table saying 45.7% for
 * the same category destroys trust in every other number on the page.
 */

export function ExpenseInsight() {
  return (
    <ReportingPeriodScope scope="expense-insight">
      <ExpenseInsightPage />
    </ReportingPeriodScope>
  );
}

function ExpenseInsightPage() {
  const { selected } = useBusinessProfiles();
  const location = useLocation();
  const {
    selection: sharedSelection,
    setSelection,
    ready: sharedPeriodReady,
  } = useReportingPeriod();
  // Normalize unsupported All time before this page builds a request.
  const selection: PeriodSelection = sharedSelection.kind === "all" ? THIS_WEEK : sharedSelection;
  const periodReady = sharedPeriodReady;
  const periodKey = JSON.stringify(selection);
  const allTime = selection.kind === "all";
  const expenseScopeKey = JSON.stringify({
    businessProfileId: selected?.id ?? null,
    period: selection,
    periodReady,
  });
  const activeExpenseScopeRef = useRef(expenseScopeKey);
  activeExpenseScopeRef.current = expenseScopeKey;

  useLayoutEffect(() => {
    if (sharedSelection.kind === "all") setSelection(THIS_WEEK);
  }, [setSelection, sharedSelection.kind]);

  const [data, setData] = useState<(ExpenseInsightData & Pick<DetailExpenseOverview, "expenseCheck">) | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [flaggedExpenseCount, setFlaggedExpenseCount] = useState<number | null>(null);
  const [flaggedCountState, setFlaggedCountState] = useState<SupplementState>("loading");
  const [findings, setFindings] = useState<AnomalyFinding[]>([]);
  /** The schedule open in the edit popup; null with the popup open is "add". */
  const [editingSchedule, setEditingSchedule] = useState<RecurringSchedule | null>(null);
  const [scheduleFormOpen, setScheduleFormOpen] = useState(false);
  const [findingsState, setFindingsState] = useState<SupplementState>("loading");
  const [recurringPatterns, setRecurringPatterns] = useState<
    RecurringPattern[]
  >([]);
  const [patternsState, setPatternsState] = useState<SupplementState>("loading");
  /**
   * Owner-declared schedules — the agenda. Distinct from the patterns above,
   * which are only what the detector suspects.
   *
   * NULL IS NOT THE EMPTY LIST. Null means there is no usable schedules
   * snapshot, so the agenda is hidden outright. A failed refresh keeps an
   * existing snapshot and marks it stale instead of turning known payments
   * into a false empty or unavailable state.
   */
  const [recurringSchedules, setRecurringSchedules] = useState<
    RecurringSchedule[] | null
  >(null);
  const [schedulesState, setSchedulesState] = useState<SupplementState>("loading");
  function applyExpenseOverview(overview: DetailExpenseOverview) {
    setRefreshError(null);
    if (overview.behavior.status === "available") {
      setData({ ...overview.behavior.data, expenseCheck: overview.expenseCheck });
      setError(null);
    } else {
      setData(null);
      setError("The expense behavior panel is temporarily unavailable.");
    }
  }

  async function loadExpenseOverview(signal?: AbortSignal, force = false) {
    const requestScopeKey = expenseScopeKey;
    if (activeExpenseScopeRef.current !== requestScopeKey) return;
    if (!selected || !periodReady) return;
    const { url, params, scope } = expenseOverviewDetailRequest(selected.id, selection);
    const cached = peekCachedApiData<DetailExpenseOverview>(url, { params }, scope);

    if (cached) {
      applyExpenseOverview(cached.data);
    } else if (!force) {
      setData(null);
      setError(null);
      setRefreshError(null);
    }
    setLoading(!cached || cached.stale || force);

    try {
      const { data: overview } = await cachedApiGet<DetailExpenseOverview>(
        url,
        { signal, params },
        scope,
        { force },
      );
      if (activeExpenseScopeRef.current !== requestScopeKey) return;
      applyExpenseOverview(overview);
    } catch (err) {
      if (
        signal?.aborted ||
        (err as { name?: string })?.name === "AbortError" ||
        activeExpenseScopeRef.current !== requestScopeKey
      ) return;
      const message = getErrorMessage(err);
      if (cached?.data.behavior.status === "available" || (force && data)) {
        setRefreshError(message);
      } else if (!cached) {
        setData(null);
        setError(message);
      }
    } finally {
      if (!signal?.aborted && activeExpenseScopeRef.current === requestScopeKey) {
        setLoading(false);
      }
    }
  }

  async function loadSupplementPanels(signal?: AbortSignal, force = false) {
    const requestScopeKey = expenseScopeKey;
    if (activeExpenseScopeRef.current !== requestScopeKey) return;
    if (!selected || !periodReady) return;
    const businessProfileId = selected.id;
    const flaggedCountParams = { businessProfileId };
    const flaggedCountScope = {
      businessProfileId,
      filters: { flagged: true },
      tags: ["records", "financial"],
    };
    const { params: findingsParams, scope: findingsScope } =
      openFindingsRequest(businessProfileId);
    const cachedFlaggedCount = peekCachedApiData<FlaggedRecordCounts>(
      "/records/flagged/count",
      { params: flaggedCountParams },
      flaggedCountScope,
    );
    const cachedFindings = peekCachedApiData<AnomalyFindingPage>(
      "/insights/findings",
      { params: findingsParams },
      findingsScope,
    );
    if (cachedFlaggedCount) {
      setFlaggedExpenseCount(cachedFlaggedCount.data.expenses);
      setFlaggedCountState("ready");
    } else if (!force) {
      setFlaggedExpenseCount(null);
      setFlaggedCountState("loading");
    }
    if (cachedFindings) {
      setFindings(cachedFindings.data.items);
      setFindingsState("ready");
    } else if (!force) {
      setFindings([]);
      setFindingsState("loading");
    }

    // Fired together; each supplement still settles independently.
    await Promise.all([
      loadPanel(
        cachedApiGet<FlaggedRecordCounts>(
          "/records/flagged/count",
          { signal, params: flaggedCountParams },
          flaggedCountScope,
          { force },
        ),
        (counts) => {
          if (activeExpenseScopeRef.current === requestScopeKey) {
            setFlaggedExpenseCount(counts.expenses);
            setFlaggedCountState("ready");
          }
        },
        () => {
          if (activeExpenseScopeRef.current === requestScopeKey) {
            setFlaggedCountState(failedSupplementState);
          }
        },
        signal,
      ),
      loadPanel(
        cachedApiGet<AnomalyFindingPage>(
          "/insights/findings",
          { signal, params: findingsParams },
          findingsScope,
          { force },
        ),
        (page) => {
          if (activeExpenseScopeRef.current === requestScopeKey) {
            setFindings(page.items);
            setFindingsState("ready");
          }
        },
        () => {
          if (activeExpenseScopeRef.current === requestScopeKey) {
            setFindingsState(failedSupplementState);
          }
        },
        signal,
      ),
    ]);
  }

  async function load(signal?: AbortSignal, forceOverview = false) {
    const requestScopeKey = expenseScopeKey;
    if (activeExpenseScopeRef.current !== requestScopeKey) return;
    /*
     * No business — an owner who chose "Skip for now". Settles instead of
     * bailing: `loading` starts true and `isInitialLoad` is `loading && !data`,
     * so a silent return left this page under its skeleton for good.
     */
    if (!selected) {
      setData(null);
      setError(null);
      setRefreshError(null);
      setLoading(false);
      setFlaggedExpenseCount(null);
      setFindings([]);
      setRecurringPatterns([]);
      setRecurringSchedules(null);
      setFlaggedCountState("ready");
      setFindingsState("ready");
      setPatternsState("ready");
      setSchedulesState("ready");
      return;
    }
    // Wait for the period's default so the page loads once, for the right period.
    if (!periodReady) {
      setData(null);
      setError(null);
      setRefreshError(null);
      setLoading(true);
      setFlaggedExpenseCount(null);
      setFindings([]);
      setRecurringPatterns([]);
      setRecurringSchedules(null);
      setFlaggedCountState("loading");
      setFindingsState("loading");
      setPatternsState("loading");
      setSchedulesState("loading");
      return;
    }

    await Promise.all([
      loadExpenseOverview(signal, forceOverview),
      loadSupplementPanels(signal, forceOverview),
      loadRecurring(signal, forceOverview),
    ]);
  }

  /**
   * Promotes a detector candidate into an owner-owned schedule.
   *
   * A POST to /confirm, not the old PATCH to `{ status: "CONFIRMED" }`. That
   * PATCH marked the pattern confirmed and nothing else, which made it vanish
   * from this panel with no schedule behind it and nowhere in the app to see it
   * again — the exact defect the agenda below exists to close. The server does
   * both writes in one transaction and seeds the label from the pattern's own
   * description, so nothing is sent in the body.
   */
  async function confirmPattern(id: number) {
    const requestScopeKey = expenseScopeKey;
    setError(null);
    try {
      await watchRecurringPattern(selected!.id, id);
      if (activeExpenseScopeRef.current !== requestScopeKey) return;
      // Both lists move: the candidate leaves this panel and a schedule appears
      // in the agenda. Refetched rather than patched in state because the new
      // schedule's `dueState` is server-computed and this page must not guess it.
      await loadRecurring();
    } catch (err) {
      if (activeExpenseScopeRef.current !== requestScopeKey) return;
      // 409 when the pattern already has a schedule — which happens if the
      // owner has this page open in two tabs. Said out loud rather than left
      // as an unhandled rejection with a button that appears to do nothing.
      setError(getErrorMessage(err));
    }
  }

  async function dismissPattern(id: number) {
    const requestScopeKey = expenseScopeKey;
    setError(null);
    try {
      await dismissRecurringPattern(selected!.id, id);
      if (activeExpenseScopeRef.current !== requestScopeKey) return;
      setRecurringPatterns((current) =>
        current.map((pattern) =>
          pattern.id === id ? { ...pattern, status: "DISMISSED" } : pattern,
        ),
      );
    } catch (err) {
      if (activeExpenseScopeRef.current !== requestScopeKey) return;
      setError(getErrorMessage(err));
    }
  }

  async function loadRecurringSchedules(signal?: AbortSignal, force = false) {
    const requestScopeKey = expenseScopeKey;
    if (activeExpenseScopeRef.current !== requestScopeKey) return;
    if (!selected) return;
    const businessProfileId = selected.id;
    const { params: schedulesParams, scope: schedulesScope } =
      recurringSchedulesRequest(businessProfileId);
    const cachedSchedules = peekCachedApiData<RecurringSchedule[]>(
      "/insights/recurring-schedules",
      { params: schedulesParams },
      schedulesScope,
    );
    if (cachedSchedules) {
      setRecurringSchedules(cachedSchedules.data);
      setSchedulesState("ready");
    } else if (!force) {
      setRecurringSchedules(null);
      setSchedulesState("loading");
    }

    await loadPanel(
      cachedApiGet<RecurringSchedule[]>(
        "/insights/recurring-schedules",
        { signal, params: schedulesParams },
        schedulesScope,
        { force },
      ),
      (schedules) => {
        if (activeExpenseScopeRef.current === requestScopeKey) {
          setRecurringSchedules(schedules);
          setSchedulesState("ready");
        }
      },
      (error) => {
        if (activeExpenseScopeRef.current !== requestScopeKey) return;
        if (isDefinitiveScheduleUnavailable(error)) {
          setRecurringSchedules(null);
          setSchedulesState("unavailable");
          return;
        }
        setSchedulesState(failedSupplementState);
      },
      signal,
    );
  }

  /**
   * The two recurring reads settle independently because schedules can be
   * feature-gated while detector patterns remain available.
   */
  async function loadRecurring(signal?: AbortSignal, force = false) {
    const requestScopeKey = expenseScopeKey;
    if (activeExpenseScopeRef.current !== requestScopeKey) return;
    if (!selected) return;
    const businessProfileId = selected.id;
    const { params: patternsParams, scope: patternsScope } =
      recurringPatternsRequest(businessProfileId);
    const cachedPatterns = peekCachedApiData<RecurringPattern[]>(
      "/insights/recurring-patterns",
      { params: patternsParams },
      patternsScope,
    );
    if (cachedPatterns) {
      setRecurringPatterns(cachedPatterns.data);
      setPatternsState("ready");
    } else if (!force) {
      setRecurringPatterns([]);
      setPatternsState("loading");
    }

    await Promise.all([
      loadPanel(
        cachedApiGet<RecurringPattern[]>(
          "/insights/recurring-patterns",
          { signal, params: patternsParams },
          patternsScope,
          { force },
        ),
        (patterns) => {
          if (activeExpenseScopeRef.current === requestScopeKey) {
            setRecurringPatterns(patterns);
            setPatternsState("ready");
          }
        },
        () => {
          if (activeExpenseScopeRef.current === requestScopeKey) {
            setPatternsState(failedSupplementState);
          }
        },
        signal,
      ),
      loadRecurringSchedules(signal, force),
    ]);
  }

  useLayoutEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.id, periodKey, periodReady]);

  useServerStateRefresh(
    [{
      resource: "/insights/expense-overview",
      businessProfileId: selected?.id ?? null,
      period: selection,
      tags: ["expense-insight", "financial", "expense-overview"],
    }],
    (signal) => void loadExpenseOverview(signal, true),
  );

  useServerStateRefresh(
    [
      {
        resource: "/records/flagged/count",
        businessProfileId: selected?.id ?? null,
        tags: ["records", "financial"],
      },
      {
        resource: "/insights/findings",
        businessProfileId: selected?.id ?? null,
        tags: ["insights-findings", "financial"],
      },
    ],
    (signal) => void loadSupplementPanels(signal, true),
  );

  useServerStateRefresh(
    [
      {
        resource: "/insights/recurring-patterns",
        businessProfileId: selected?.id ?? null,
        tags: ["recurring-patterns", "financial"],
      },
      {
        resource: "/insights/recurring-schedules",
        businessProfileId: selected?.id ?? null,
        tags: ["recurring-schedules", "financial"],
      },
    ],
    (signal) => void loadRecurring(signal, true),
  );

  // A refetch with data already on screen is a refresh, not a load — see the
  // note on the skeleton below.
  const isInitialLoad = loading && !data;
  const isRefreshing = loading && !!data;

  const periodCaption = periodCaptionOf(selection);
  const periodText = periodPhrase(selection);
  /** What changes are measured against: "August 2026", or the same days of it. */
  const comparedWith = previousLabelOf(data?.period) ?? "Previous period";
  /**
   * The schedules read doubles as the availability probe for everything that
   * WRITES a schedule — confirming a candidate creates one, and the server gates
   * both together. So if the agenda could not be read, "Watch this" cannot work
   * either, and it is not offered.
   */
  const canWatchPatterns = recurringSchedules !== null;
  const candidatePatterns = recurringPatterns.filter(
    (pattern) => pattern.status === "CANDIDATE",
  );
  const hasCandidates = candidatePatterns.length > 0;
  const categoryDisclosure = useListDisclosure({
    total: data?.categoryTrends.length ?? 0,
    resetKey: expenseScopeKey,
  });
  // Saving refreshes this page through its server-state subscriptions.
  const addRecord = useAddRecordPopups();
  // With no agenda and no candidates the whole block is an empty container.
  const showRecurringBlock =
    recurringSchedules !== null ||
    hasCandidates ||
    patternsState === "stale" ||
    patternsState === "unavailable";

  const flaggedTotal = flaggedExpenseCount ?? 0;
  const unusualCount = data?.unusualExpenses.length ?? 0;
  const showAllClear =
    flaggedCountState === "ready" && flaggedTotal === 0 && unusualCount === 0 &&
    findingsState === "ready" && findings.length === 0 && !refreshError && !data?.expenseCheck;
  const showReview = showAllClear || flaggedCountState === "stale" || flaggedCountState === "unavailable";

  // ---- headline figures, all from one denominator ----
  const summary = useMemo(() => {
    if (!data) return null;
    const total = data.totals.current;
    const spending = data.categoryTrends.filter((t) => t.current > 0);
    const top = spending[0] ?? null; // already sorted by current, descending

    // Biggest increase by PESO movement, not by percentage — a 300% rise on a
    // PHP 200 category is noise, and percentage ranking puts it first.
    const risen = [...data.categoryTrends]
      .filter((t) => roundMoneyToCentavos(t.change) > 0)
      .sort((a, b) => b.change - a.change);

    const periodDelta = roundMoneyToCentavos(total - data.totals.previous);
    // All time has no earlier period; its fourth figure is the monthly average.
    const monthsCovered = data.dailyBucket === "month" ? data.dailyTotals.length : 0;
    const periodPercent =
      data.totals.previous > 0
        ? (periodDelta / data.totals.previous) * 100
        : null;

    return {
      total,
      expenseCount: data.categoryTrends.reduce((sum, trend) => sum + trend.recordCount, 0),
      categoryCount: spending.length,
      top,
      topShare: top && total > 0 ? (top.current / total) * 100 : 0,
      biggestIncrease: risen[0] ?? null,
      periodDelta,
      periodPercent,
      monthlyAverage: monthsCovered > 0 ? total / monthsCovered : null,
    };
  }, [data]);

  /*
   * No `if (!selected) return <NoBusinessProfile />` any more. This page only
   * READS, so with no business it renders its own chrome — heading, period
   * picker, insights tabs — around its own empty state, rather than a gate
   * card. The `!selected` branch in the body below both supplies that state
   * and narrows `selected` for everything after it.
   */

  const lowerRowCount =
    Number(showRecurringBlock && recurringSchedules !== null) +
    Number(
      showRecurringBlock &&
        (hasCandidates || patternsState === "stale" || patternsState === "unavailable"),
    );

  return (
    <div>
      <PageHead
        eyebrow="Insights"
        title="Expense insight"
        info={
          <InfoTip title="What FinSight watches" label="What FinSight watches in your spending">
            <SpendingChecksGuide />
          </InfoTip>
        }
        actions={<PeriodFilter showAllTime={false} />}
      />

      <InsightsTabs />

      {error ? (
        <div
          role="alert"
          className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-tint-danger px-3.5 py-3 text-sm text-tone-danger ring-1 ring-edge-danger"
        >
          <div className="min-w-0">
            <p className="font-semibold">Expense insight couldn’t load</p>
            <p className="mt-0.5 text-xs opacity-90">{error}</p>
          </div>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => void load(undefined, true)}
            disabled={loading}
          >
            {loading ? "Retrying…" : "Retry"}
          </Button>
        </div>
      ) : null}

      {refreshError ? (
        <div
          role="alert"
          className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-tint-accent px-3.5 py-3 text-sm text-tone-accent ring-1 ring-edge-accent"
        >
          <div className="min-w-0">
            <p className="font-semibold">Expense insight couldn’t refresh</p>
            <p className="mt-0.5 text-xs opacity-90">
              Showing recently loaded figures. {refreshError}
            </p>
          </div>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => void loadExpenseOverview(undefined, true)}
            disabled={loading}
          >
            {loading ? "Retrying…" : "Retry refresh"}
          </Button>
        </div>
      ) : null}

      {/* Skeleton only when this exact business and period have no cached data.
          A scoped cached result stays in place at reduced opacity while it is
          refreshed; data from another business or period is never reused. */}
      {isInitialLoad ? (
        <div className="space-y-6" aria-busy="true" aria-live="polite">
          <span className="sr-only">Loading expense insights…</span>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-[1.35fr_1fr_1fr]">
            <SkeletonStatTile />
            <SkeletonStatTile />
            <SkeletonStatTile />
          </div>
          <SkeletonPanel lines={5} />
        </div>
      ) : !selected ? (
        /*
         * Nothing to analyse, because there is nothing at all yet. Same shape
         * as the "no expenses recorded" state below — this is that state one
         * step earlier, and only the action that closes it differs.
         */
        <EmptyState
          title="No expenses yet"
          icon="◔"
          action={
            <ButtonLink to="/onboarding" variant="primary">
              Finish business setup
            </ButtonLink>
          }
        >
          Set up your business to record expenses.
        </EmptyState>
      ) : !data || !summary ? null : summary.total === 0 ? (
        /*
          TWO DIFFERENT EMPTINESSES. "Never recorded an expense" and "has
          hundreds, none in this period" must not get the same advice: telling
          an owner who just imported 527 expenses to import some is the app
          contradicting what they just did.
        */
        data.latestExpenseDate ? (
          <EmptyState
            title={`No expenses ${periodText}`}
            icon="◔"
          >
            Latest expense:{" "}
            {new Date(data.latestExpenseDate).toLocaleDateString(undefined, {
              year: "numeric",
              month: "long",
              day: "numeric",
              timeZone: "UTC",
            })}
          </EmptyState>
        ) : (
          <EmptyState
            title="No expenses yet"
            icon="◔"
            action={
              <>
                <Button variant="primary" onClick={addRecord.openExpense}>
                  Add an expense
                </Button>
                <ButtonLink to="/records/csv-imports/new" variant="secondary">
                  Import CSV
                </ButtonLink>
              </>
            }
          />
        )
      ) : (
        <div
          className={`space-y-6 transition-opacity duration-200 ${
            isRefreshing ? "pointer-events-none opacity-60" : ""
          }`}
          aria-busy={isRefreshing}
        >
          {/* The total leads on its own dark band; the three tiles beside it
              explain it, each with a small picture of its own figure. */}
          <section
            id="expense-overview"
            aria-label="Expense summary"
            className="grid scroll-mt-6 gap-4 sm:grid-cols-2 xl:grid-cols-[1.35fr_1fr_1fr]"
          >
            <h2 className="sr-only">Total expenses</h2>
            <div className="relative isolate flex min-w-0 flex-col overflow-hidden rounded-2xl bg-gradient-to-br from-brand-800 via-brand-900 to-brand-950 p-5 text-white shadow-md sm:col-span-2 xl:col-span-1">
              <p className="text-xs font-semibold uppercase tracking-[0.08em] text-brand-200">
                Total spent
              </p>
              <p className="figure mt-2 text-3xl font-bold text-white">
                {formatMoney(summary.total)}
              </p>
              <p className="mt-1 text-xs text-brand-100">
                {summary.expenseCount} {summary.expenseCount === 1 ? "expense" : "expenses"} · {summary.categoryCount}{" "}
                {summary.categoryCount === 1 ? "category" : "categories"}
              </p>
            </div>

            <KpiTile
              icon={Boxes}
              tone="info"
              label="Largest category"
              order={2}
              visual={
                summary.top ? (
                  <ShareBar
                    percent={summary.topShare}
                    color={TOP_CATEGORY_COLOR}
                    trackClassName="bg-paper"
                  />
                ) : undefined
              }
            >
              <p className="mt-2 truncate text-xl font-bold text-ink-900">
                {summary.top?.categoryName ?? "—"}
              </p>
              <p className="figure mt-1 text-xs text-ink-600">
                {summary.top
                  ? `${summary.topShare.toFixed(1)}% · ${formatMoney(summary.top.current)}`
                  : "No spending yet"}
              </p>
            </KpiTile>

            {allTime ? (
              <KpiTile icon={TrendingUp} tone="neutral" label="Average per month" order={3}>
                <p className="figure mt-2 text-xl font-bold text-ink-900">
                  {summary.monthlyAverage === null ? "—" : formatMoney(summary.monthlyAverage)}
                </p>
                <p className="mt-1 text-xs text-ink-600">
                  {data.dailyTotals.length} month{data.dailyTotals.length === 1 ? "" : "s"}
                </p>
              </KpiTile>
            ) : (
              <KpiTile
                icon={
                  summary.periodDelta > 0
                    ? ArrowUpRight
                    : summary.periodDelta < 0
                      ? ArrowDownRight
                      : TrendingUp
                }
                tone={
                  summary.periodDelta > 0
                    ? "danger"
                    : summary.periodDelta < 0
                      ? "brand"
                      : "neutral"
                }
                label={`vs ${comparedWith}`}
                order={3}
                visual={
                  <PairBars
                    rows={[
                      {
                        label: periodCaption,
                        value: summary.total,
                        color:
                          summary.periodDelta > 0
                            ? "rgb(var(--tone-danger))"
                            : "rgb(var(--tone-brand))",
                      },
                      {
                        label: comparedWith,
                        value: data.totals.previous,
                        color: "rgb(var(--ink-300))",
                      },
                    ]}
                  />
                }
              >
                {summary.periodDelta !== 0 ? (
                  <>
                    <p
                      className={`figure mt-2 text-xl font-bold ${
                        summary.periodDelta > 0
                          ? "text-tone-danger"
                          : "text-tone-brand"
                      }`}
                    >
                      {summary.periodDelta > 0 ? "+" : "−"}
                      {formatMoney(Math.abs(summary.periodDelta))}
                    </p>
                    <p className="mt-1 text-xs text-ink-600">
                      {summary.periodPercent === null
                        ? "No earlier data"
                        : `${Math.abs(summary.periodPercent).toFixed(0)}% ${
                            summary.periodDelta > 0 ? "more" : "less"
                          }`}
                    </p>
                  </>
                ) : (
                  <>
                    <p className="mt-2 text-xl font-bold text-ink-900">
                      No change
                    </p>
                    <p className="mt-1 text-xs text-ink-600">Same total</p>
                  </>
                )}
              </KpiTile>
            )}
          </section>

          <ExpenseAnalysis businessProfileId={selected.id} data={data} selection={selection}
            refreshing={isRefreshing || Boolean(refreshError)} />
          <CashFlowSection key={selected.id} businessProfileId={selected.id} timeZone={selected.timezone} />

          <CategorySummary
            data={data}
            summary={summary}
            disclosure={categoryDisclosure}
            businessName={selected.name}
            periodText={periodText}
            periodCaption={periodCaption}
            comparedWith={comparedWith}
            allTime={allTime}
          />

          {data.expenseCheck && !isRefreshing && !refreshError ? (
            <ExpenseCheck
              key={expenseScopeKey + data.expenseCheck.version}
              check={data.expenseCheck}
              businessProfileId={selected.id}
              refresh={() => void load(undefined, true)}
            />
          ) : null}
          {showReview ? (
            <section
              id="expense-review"
              aria-label="Expense review status"
              className="scroll-mt-6"
            >
              {showAllClear ? (
                <div className="flex items-center gap-3 card rounded-2xl bg-paper px-5 py-4">
                  <IconTile icon={ShieldCheck} />
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-ink-900">All clear</p>
                    <p className="text-xs text-ink-500">
                      No large, unusual or open findings {periodText}.
                    </p>
                  </div>
                </div>
              ) : (
                <SupplementNotice state={flaggedCountState} label="flagged expense counts" />
              )}
            </section>
          ) : null}
        </div>
      )}

      {selected ? (
        <FinancialPositionDisclosure
          key={location.hash === "#financial-position" ? `${selected.id}:${location.key}` : selected.id}
          profile={selected}
          initiallyOpen={location.hash === "#financial-position"}
        />
      ) : null}

      {/*
        THE RECURRING BLOCK SITS OUTSIDE THE PERIOD-SCOPED PAGE ABOVE, on
        purpose. Everything above is a reading of one window of expenses; a
        schedule is not — an overdue salary run is overdue whether or not
        anything was recorded in the last thirty days. Nested inside, it
        disappeared for exactly the owner most likely to have forgotten a
        payment: the one with an empty window.

        Agenda first, candidates second. The agenda is what the owner asked
        FinSight to watch; the candidates are FinSight asking a question back.
      */}
      {isInitialLoad || !showRecurringBlock ? null : (
        <div className="mt-6 space-y-5">
          {showRecurringBlock && schedulesState === "stale" ? (
            <Callout tone="warn">
              <div>
                <p role="status">
                  <b className="font-semibold">Recurring payments couldn’t refresh.</b>{" "}
                  Showing recently loaded schedules.
                </p>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="mt-2"
                  onClick={() => void loadRecurringSchedules(undefined, true)}
                >
                  Retry schedules
                </Button>
              </div>
            </Callout>
          ) : null}

          {/* One row, equal-height cards: the agenda, then the candidates. */}
          <div
            id={showRecurringBlock ? "expense-recurring" : undefined}
            className={`grid gap-5 scroll-mt-6 ${
              lowerRowCount === 2
                  ? "lg:grid-cols-2"
                  : ""
            }`}
          >
            {/* Hidden when there is no successful snapshot or the server
                definitively reports that schedules are unavailable. */}
            {showRecurringBlock && recurringSchedules !== null ? (
              <RecurringAgenda
                schedules={recurringSchedules}
                resetKey={expenseScopeKey}
                className="h-full min-w-0"
                previewLimit={SCHEDULES_PREVIEW_COUNT}
                seeAllTo={EXPENSE_RECURRING_PATH}
                onEdit={(schedule) => {
                  setEditingSchedule(schedule);
                  setScheduleFormOpen(true);
                }}
                onAdd={() => {
                  setEditingSchedule(null);
                  setScheduleFormOpen(true);
                }}
              />
            ) : null}

            {showRecurringBlock && hasCandidates ? (
              <Panel title="Possible recurring expenses" className="h-full min-w-0">
                <SupplementNotice state={patternsState} label="recurring expense suggestions" />
                <ul className="space-y-2">
                  {candidatePatterns.slice(0, CANDIDATES_PREVIEW_COUNT).map((pattern) => (
                    <CandidateRow
                      key={pattern.id}
                      pattern={pattern}
                      canWatch={canWatchPatterns}
                      onWatch={(id) => void confirmPattern(id)}
                      onDismiss={(id) => void dismissPattern(id)}
                    />
                  ))}
                </ul>
                {candidatePatterns.length > CANDIDATES_PREVIEW_COUNT ? (
                  <SeeAllFooter
                    shown={CANDIDATES_PREVIEW_COUNT}
                    total={candidatePatterns.length}
                    noun="recurring suggestions"
                    to={`${EXPENSE_RECURRING_PATH}#recurring-suggestions`}
                  />
                ) : null}
              </Panel>
            ) : patternsState === "stale" || patternsState === "unavailable" ? (
              <Panel title="Recurring expense suggestions" className="h-full min-w-0">
                <SupplementNotice state={patternsState} label="recurring expense suggestions" />
              </Panel>
            ) : null}
          </div>
        </div>
      )}

      <ScheduleFormModal
        open={scheduleFormOpen}
        schedule={editingSchedule}
        onClose={() => setScheduleFormOpen(false)}
        onSaved={() => void loadRecurring(undefined, true)}
      />

      {addRecord.popups}
      <AskFinSightButton originModule="Expense Insights" />
    </div>
  );
}
