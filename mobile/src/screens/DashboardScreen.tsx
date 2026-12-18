import { ContentScrollView } from "../components/ContentScrollView";
import { useCallback, useEffect, useState } from "react";
import { RefreshControl, View } from "react-native";
import { Button, Callout, EmptyState, ErrorNote, ListCardRow, Screen, SetupProgress, T } from "../components/ui";
import { HomeHeader } from "../components/HomeHeader";
import { RecentRecords, UpcomingExpenses } from "../components/DashboardFeeds";
import { MoneyFlowPanel, SpendingSplitCard } from "../components/HomeVisuals";
import { NetImprovementSheet } from "../components/NetImprovementSheet";
import { SectionTitle } from "../components/CoachKit";
import { FutureDatedNotice } from "../components/FutureDatedNotice";
import { PlusReminder } from "../components/PlusReminder";
import { GreetingHero } from "../components/GreetingHero";
import { openReviewTab } from "../lib/flaggedRecordsNavigation";
import { AskFinSightFab } from "../components/AskFinSightFab";
import { useFabClearance } from "../components/floatingTabBarLayout";
import { AskFinSight } from "../components/AskFinSight";
import { SkeletonDashboard } from "../components/Skeleton";
import { PeriodPill, PeriodStatus } from "../components/PeriodSelector";
import { mascotSource } from "../components/MascotState";
import { useAuth } from "../context/AuthContext";
import { useBusinessProfiles } from "../context/BusinessProfileContext";
import { useTourHomeStage } from "../context/TourContext";
import { useTourScrollView, useTourTarget } from "../components/tour/targets";
import { ConnectionNotice, FreshnessStatus } from "../components/ConnectionNotice";
import { describeLoadFailure, toLoadFailure } from "../lib/connectionState";
import type { DashboardExpenseOverview } from "../lib/expenseOverview";
import { ALL_TIME, monthLabel, periodParams, periodPhrase } from "../lib/reportingPeriod";
import { formatMoney } from "../lib/money";
import { previousRangeShort, summaryDelta } from "../lib/dashboardFigures";
import { useInsight } from "../lib/useInsight";
import { ReportingPeriodScope, useReportingPeriod } from "../context/ReportingPeriodContext";
import { availableFundsProvenance } from "../lib/financialPosition";
import { font, space } from "../theme/tokens";
import type { RecoveryTarget } from "./RecoveryTargetScreen";
import { useTheme } from "../context/ThemeContext";
import type { DashboardSummary } from "../lib/types";
import type { DashboardScreenProps } from "../navigation/types";
import { Reveal } from "../components/Reveal";
import { openInTab } from "../navigation/openInTab";


export function DashboardScreen(props: DashboardScreenProps<"DashboardHome">) {
  return (
    <ReportingPeriodScope scope="dashboard">
      <DashboardContent {...props} />
    </ReportingPeriodScope>
  );
}

function recoverySummary(data: RecoveryTarget | null) {
  if (!data) return "Target unavailable";
  if (data.status === "needs_review") return "Review records before using the target";
  if (data.status === "no_positive_margin") return "Variable costs equal or exceed sales";
  if (data.status === "no_fixed_costs") return "No monthly bills recorded";
  if (!data.target || data.progress === null || data.remaining === null) return "Record sales and costs to see a target";
  const percent = data.status === "below_target" && data.progress >= 100 ? "<100" : data.progress;
  const gap = data.remaining > 0 ? `${formatMoney(data.remaining)} to go` : "Break-even reached";
  return `${percent}% of ${formatMoney(data.target)} · ${gap}`;
}

function DashboardContent({ navigation }: DashboardScreenProps<"DashboardHome">) {
  const t = useTheme();
  const fabClearance = useFabClearance();
  const { brand } = t;
  const { preferences } = useAuth();
  const { selected, profiles, categories, error: profilesError, refresh: refreshProfiles, selectProfile } =
    useBusinessProfiles();
  /**
   * The shared period (This week, a month with records, All time). The
   * selector below is always on screen, so every choice is reachable from
   * every other; the same choice holds on Expense Insights and Spending Impact.
   */
  const { selection, setSelection, ready: periodReady } = useReportingPeriod();
  const periodKeyValue = JSON.stringify(selection);

  const summaryState = useInsight<DashboardSummary>(
    "/dashboard/summary",
    { businessProfileId: selected?.id, ...periodParams(selection) },
    [selected?.id, periodKeyValue, periodReady],
    { enabled: Boolean(selected && periodReady) },
  );
  const overviewState = useInsight<DashboardExpenseOverview>(
    "/insights/expense-overview",
    { businessProfileId: selected?.id, ...periodParams(selection), view: "dashboard" },
    [selected?.id, periodKeyValue, periodReady],
    { enabled: Boolean(selected && periodReady && selection.kind !== "all") },
  );

  const recovery = useInsight<RecoveryTarget>(
    "/insights/recovery-target",
    { businessProfileId: selected?.id, months: 6 },
    [selected?.id, 6],
    { enabled: Boolean(selected) },
  );
  const target = recovery.loading || recovery.refreshing ? "Loading target…" : recoverySummary(recovery.error ? null : recovery.data);
  const targetMonth = !recovery.error && recovery.data?.month ? monthLabel(recovery.data.month) : "This month";
  const monthly = recovery.error || recovery.loading || recovery.refreshing ? null : recovery.data;
  const missing = monthly?.undetermined;
  const summary = summaryState.data;
  const loading = summaryState.loading;
  const [refreshing, setRefreshing] = useState(false);
  const failure = summaryState.rawError ? toLoadFailure(summaryState.rawError) : null;
  const overviewFailure = overviewState.rawError ? toLoadFailure(overviewState.rawError) : null;
  const clock = Date.now();
  const [askOpen, setAskOpen] = useState(false);
  const [netSheetScope, setNetSheetScope] = useState<string | null>(null);
  const netDates = selection.kind !== "all" && summary
    ? [summary.period?.start ?? summary.periodStart, summary.period?.end ?? summary.periodEnd]
    : null;
  const netScope = JSON.stringify([selected?.id, periodKeyValue, netDates]);
  useEffect(() => {
    setNetSheetScope((scope) => scope === netScope ? scope : null);
  }, [netScope]);

  /*
   * The product tour's start gate.
   *
   * Both halves are needed and neither is guessable from outside this screen:
   * that Home is the tab being looked at, and that its figures have actually
   * arrived. Starting on focus alone would spotlight a skeleton — see
   * context/TourContext.tsx.
   */
  useTourHomeStage(!loading && !!summary);

  /** The block of figures the "Dashboard overview" step points at. */
  const summaryTourTarget = useTourTarget("dashboard-summary", { scrolls: true });

  /** Lets the tour scroll this page to whatever the current step is about. */
  const tourScroll = useTourScrollView();

  const refreshSummary = summaryState.load;
  const refreshOverview = overviewState.load;
  const refreshRecovery = recovery.load;
  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await Promise.all([refreshSummary(), refreshOverview(), refreshRecovery()]);
    } finally {
      setRefreshing(false);
    }
  }, [refreshOverview, refreshSummary, refreshRecovery]);

  if (!selected) {
    return (
      <Screen safeTop>
        <View style={{ padding: space.lg }}>
          {/*
            An empty list means one of two very different things, and saying
            the wrong one is costly: telling an owner who already has
            businesses to "set up a business first" reads as though their data
            is gone, and invites them to create a duplicate. So a failed load
            says so, and offers to try again.
          */}
          {profilesError ? (
            <>
              <ErrorNote>{profilesError}</ErrorNote>
              <Button
                title="Try again"
                variant="secondary"
                onPress={() => refreshProfiles().catch(() => undefined)}
                style={{ marginTop: space.md }}
              />
            </>
          ) : (
            <EmptyState
              title="Finish setting up your business"
              image={mascotSource("emptyDashboard")}
              body="FinSight needs your business name and a few figures before it can set your budget, track your spending or flag large expenses. Anything you already typed was kept."
              action={
                <Button
                  title="Continue setup"
                  variant="primary"
                  onPress={() => navigation.navigate("Onboarding")}
                />
              }
            />
          )}
        </View>
      </Screen>
    );
  }

  /*
   * "Has this business ever recorded anything" — NOT "did it record anything
   * in the selected period". These were the same expression, and the
   * difference is not academic: an owner who imported two years of history saw
   * "Record your first expense or sale" still unticked, because none of their
   * records fell inside the last 30 days. The checklist told them the import
   * had failed. It had not.
   */
  const hasRecords = summary?.lifetime
    ? summary.lifetime.recordCount > 0
    : !!summary && (summary.overview.totalExpenses > 0 || summary.overview.totalSalesReference > 0);

  /** Records exist, just none in this window — otherwise indistinguishable from a failed import. */
  const periodIsEmpty =
    !!summary &&
    hasRecords &&
    summary.overview.totalExpenses === 0 &&
    summary.overview.totalSalesReference === 0;
  // The server's total, not the ten alerts it sends; a summary from before
  // that field existed still counts its rows.
  const unreadCount = !summary
    ? 0
    : typeof summary.unreadAlertCount === "number"
      ? summary.unreadAlertCount
      : summary.alerts.filter((a) => !a.readStatus).length;
  /*
   * Named from the window the SERVER actually returns — a rolling lookback
   * ending today — not from a calendar month it does not compute. "This month"
   * over a 22 Jul-20 Aug window is a figure an owner cannot reconcile against
   * their own August books, and nothing on the card says why.
   */
  const allTime = selection.kind === "all";
  const recentRange = summary && !allTime
    ? { dateFrom: summary.periodStart.slice(0, 10), dateTo: summary.periodEnd.slice(0, 10) }
    : null;
  const largestCategory = summary
    ? [...summary.expenseCategoryBreakdown].sort((a, b) => b.total - a.total)[0] ?? null
    : null;

  /*
   * "Couldn't refresh" and "nothing here" are different sentences.
   *
   * `hasData` is the whole distinction: with figures on screen this is a
   * warning that they are older than they look, and without them it is an
   * explanation for a blank page — which is what Home used to answer with a
   * skeleton that spun for ever.
   */
  const loadNotice = describeLoadFailure(failure, {
    hasData: !!summary,
    lastUpdatedAt: summaryState.lastUpdatedAt,
    now: clock,
    subject: "your figures",
  });
  const overviewNotice = describeLoadFailure(overviewFailure, {
    hasData: overviewState.data !== null,
    lastUpdatedAt: overviewState.lastUpdatedAt,
    now: clock,
    subject: "expense details",
  });

  return (
    <Screen safeTop>
      <ContentScrollView
        // Lets the product tour bring a step's target into view before the
        // step is shown — Home is taller than the phone, and half the tour was
        // describing things that were off screen.
        {...tourScroll}
        // The FAB floats over this list, so the scroll has to end far enough
        // up that it can never cover the last card.
        contentContainerStyle={{ padding: space.lg, paddingBottom: space.xxl + fabClearance, gap: space.xl }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={brand[600]} />}
      >
        <HomeHeader
          selected={selected}
          profiles={profiles}
          onSwitch={selectProfile}
          unreadCount={unreadCount}
          onBellPress={() => navigation.navigate("Notifications")}
          onCalendarPress={() => navigation.navigate("PaymentCalendar")}
        />

        {/*
          Greets the person, not the business — so it sits under the business
          switcher rather than above it, where it would look like a label for
          whichever profile happens to be selected.

          `summary` is passed even though the screen may still be loading: the
          date, the greeting and Fin all render immediately either way, and only
          Fin's one-line note waits on this — as a skeleton inside the panel, so
          the card does not change height when the figures land.
        */}
        {/*
          OFF IS OFF. "Show Fin's daily message" (Settings → Daily mascot
          message) hides this panel and nothing else — Fin still introduces the
          tour, still sits on the empty-dashboard illustration, and still
          answers in Ask FinSight. This is the one unprompted daily message,
          which is the only thing an owner is turning off.

          `preferences` reads as the defaults until /auth/me answers, and that
          default is ON — so the panel does not blink out of the top of Home
          for a beat on every cold start.
        */}
        {preferences.showDashboardMascotMessage ? (
          <GreetingHero summary={loading ? null : summary} />
        ) : null}

        {!loading && summary ? (
          <SetupProgress
            steps={[
              { label: "Set up your business profile", done: true },
              { label: "Add an expense category", done: categories.length > 0 },
              { label: "Record your first expense or sale", done: hasRecords },
            ]}
          />
        ) : null}

        <PeriodStatus />

        {/*
          One line above the panels rather than a "no data" note inside each of
          them: three empty cards describe the symptom three times, while this
          gives the cause. The date is the whole value — "no records in this
          period" is as opaque as the empty cards, whereas naming the most
          recent record tells the owner their import landed and where it is.
        */}
        {!loading && periodIsEmpty ? (
          <View style={{ marginBottom: space.lg }}>
            <Callout tone="info">
              No records {periodPhrase(selection)}.
              {summary!.lifetime!.latestRecordDate
                ? ` Latest record: ${new Date(summary!.lifetime!.latestRecordDate).toLocaleDateString(undefined, {
                    year: "numeric",
                    month: "short",
                    day: "numeric",
                    // Date-only columns stored at midnight UTC — formatting in
                    // local time shows the previous day west of it.
                    timeZone: "UTC",
                  })}.`
                : ""}
            </Callout>
            {/*
              The fix, not a signpost. Telling the owner their data is in
              Records answered "is it there?" and left Home permanently blank
              for them — which is the screen the insights live on.
            */}
            <Button
              title="Show all time"
              variant="secondary"
              onPress={() => setSelection(ALL_TIME)}
              style={{ marginTop: space.sm }}
            />
          </View>
        ) : null}

        <ConnectionNotice
          notice={loadNotice ?? overviewNotice}
          onRetry={onRefresh}
          busy={refreshing || summaryState.refreshing || overviewState.refreshing}
        />

        {/*
          The age of the figures, stated even when nothing is wrong.

          It sits under the banner rather than inside it so that it is still
          there on a good day: a figure with no timestamp is read as current,
          and this screen refetches on focus, which is exactly the pattern that
          makes an owner stop wondering.
        */}
        {summary ? (
          <FreshnessStatus
            refreshing={refreshing || summaryState.refreshing}
          />
        ) : null}

        {loading || (!summary && !failure) ? (
          // Shaped like the dashboard rather than a centred spinner, so the
          // layout does not jump when the figures land.
          <SkeletonDashboard />
        ) : !summary ? (
          /*
            Nothing to draw and a banner above already saying why. The skeleton
            used to stay here for ever in this state, which reads as "still
            loading" — a promise the screen had already given up on.
          */
          null
        ) : (
          <Reveal style={{ gap: space.xl }}>
            <View {...summaryTourTarget}>
              <MoneyFlowPanel
                sales={summary.overview.totalSalesReference}
                expenses={summary.overview.totalExpenses}
                funds={summary.overview.availableFundsCalculation?.calculatedAmount ?? summary.overview.availableFunds}
                periodPhrase={periodPhrase(selection)}
                provenance={
                  summary.overview.availableFundsCalculation
                    ? availableFundsProvenance(summary.overview.availableFundsCalculation)
                    : null
                }
                salesDelta={summaryDelta(summary.periodComparison, "sales")}
                expensesDelta={summaryDelta(summary.periodComparison, "expenses")}
                netDelta={summaryDelta(summary.periodComparison, "net")}
                against={summary.periodComparison ? previousRangeShort(summary.periodComparison) : null}
                periodControl={<PeriodPill />}
                onImproveNet={() => setNetSheetScope(netScope)}
              />
            </View>

            <ListCardRow
              icon="locate-outline"
              title="Recovery target"
              subtitle={<T variant="caption" style={{ fontFamily: font.mono, fontVariant: ["tabular-nums"] }}>{targetMonth} · {target}</T>}
              subtitleLines={4}
              onPress={() => openInTab(navigation, "Insights", "RecoveryTarget")}
              accessibilityLabel={`Recovery target, ${targetMonth}, ${target}`}
            />

            <PlusReminder onRenew={() => openInTab(navigation, "More", "PlanUsage")} />

            <FutureDatedNotice
              businessProfileId={selected.id}
              onOpen={(record) => openInTab(navigation, "Records", "EditRecord", { record })}
            />

            {/* A heading and one card per item, the same list language as Records. */}
            <View style={{ gap: space.sm }}>
              <SectionTitle question="What needs my attention?" icon="notifications-outline" />
              <ListCardRow
                icon="flag-outline"
                title="Records to review"
                subtitle={summary.recordsNeedingReview > 0 ? undefined : "All clear"}
                amount={summary.recordsNeedingReview}
                onPress={summary.recordsNeedingReview > 0 ? () => openReviewTab(navigation) : undefined}
                accessibilityLabel={`${summary.recordsNeedingReview} to review`}
              />
              {monthly && missing && missing.count > 0 ? (
                <ListCardRow
                  icon="pricetag-outline"
                  title="Needs category"
                  subtitle={<T variant="caption" style={{ fontFamily: font.mono, fontVariant: ["tabular-nums"] }}>
                    {missing.count} {missing.count === 1 ? "expense" : "expenses"} · {formatMoney(missing.amount)} excluded from the {targetMonth} target
                  </T>}
                  subtitleLines={3}
                  onPress={() => openInTab(navigation, "Records", "RecordsList", {
                    businessProfileId: selected.id, type: "expense", categoryStatus: "undetermined",
                    dateFrom: monthly.month + "-01", dateTo: monthly.asOf,
                  })}
                  accessibilityLabel={`${missing.count} ${missing.count === 1 ? "expense needs" : "expenses need"} a category, ${formatMoney(missing.amount)}, ${targetMonth}`}
                />
              ) : null}
              {largestCategory ? (
                <ListCardRow
                  icon="pie-chart-outline"
                  title="Largest expense"
                  subtitle={largestCategory.categoryName}
                  amount={`${Math.round(largestCategory.percent)}%`}
                  onPress={() => openInTab(navigation, "Insights", "ExpenseBehavior")}
                  accessibilityLabel={`Largest expense, ${largestCategory.categoryName}, ${Math.round(largestCategory.percent)}%`}
                />
              ) : null}
              {/* Ask FinSight is the floating button on this screen; a second one here was a duplicate. */}
              <Button
                title="Plan a purchase"
                variant="secondary"
                onPress={() => openInTab(navigation, "Insights", "SpendingImpact")}
              />
            </View>

            {/*
              One picture of where the money went, and the way to the trends.
              It replaced "More charts", which hid three charts behind an
              expander most owners never opened — see SpendingSplitCard.
            */}
            {hasRecords ? (
              <SpendingSplitCard
                rows={summary.expenseCategoryBreakdown}
                onTrends={() => openInTab(navigation, "Insights", "ExpenseBehavior")}
                onMoneyFlow={() => navigation.navigate("MoneyFlow")}
              />
            ) : null}

            <UpcomingExpenses
              businessProfileId={selected.id}
              onOpen={(schedule) =>
                openInTab(navigation, "Insights", "RecurringSchedule", { scheduleId: schedule.id })}
              onManage={() => openInTab(navigation, "Insights", "ExpenseBehavior")}
              onAdd={() => openInTab(navigation, "Insights", "RecurringSchedule", {})}
            />

            {hasRecords ? (
              <RecentRecords
                businessProfileId={selected.id}
                range={recentRange}
                periodText={periodPhrase(selection)}
                categories={categories}
                onOpen={(record) => openInTab(navigation, "Records", "EditRecord", { record })}
                onViewSource={(params) => openInTab(navigation, "Records", "RecordSourceDetails", params)}
                onViewAll={() => openInTab(navigation, "Records", "RecordsList")}
              />
            ) : null}

            {!hasRecords ? (
              <EmptyState
                title="Nothing recorded yet"
                image={mascotSource("emptyDashboard")}
                body="Your dashboard fills in as soon as you record something. Even one day of expenses gives FinSight enough to start."
                action={
                  <Button
                    title="Add your first expense"
                    variant="primary"
                    onPress={() => openInTab(navigation, "Records", "AddExpense")}
                  />
                }
              />
            ) : null}
          </Reveal>
        )}
      </ContentScrollView>

      {/*
        Outside the ScrollView so it stays put while the page moves under it.
        Bottom-right rather than centred: the raised Scan button in the tab bar
        pokes up into this corner of the screen, and two round buttons stacked
        on the same axis would read as one control.
      */}
      <AskFinSightFab onPress={() => setAskOpen(true)} />

      {summary && netSheetScope === netScope ? (
        <NetImprovementSheet
          key={netScope}
          businessName={selected.name}
          selection={selection}
          summary={summary}
          overview={overviewState.data}
          loading={refreshing || overviewState.loading || overviewState.refreshing}
          failed={overviewFailure !== null}
          onRetry={() => void onRefresh()}
          onClose={() => setNetSheetScope(null)}
          onOpenChat={() => setAskOpen(true)}
        />
      ) : null}

      <AskFinSight visible={askOpen} onClose={() => setAskOpen(false)} module="Dashboard" />
    </Screen>
  );
}
