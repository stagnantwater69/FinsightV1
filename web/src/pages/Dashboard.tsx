import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { InfoTip } from "../components/InfoTip";
import { NetGuide } from "../lib/figureGuides";
import { Link } from "react-router-dom";
import { useAuth } from "../context/AuthContext";
import { useBusinessProfiles } from "../context/BusinessProfileContext";
import { useExpenseCategories } from "../context/ExpenseCategoryContext";
import { ReportingPeriodScope, useReportingPeriod } from "../context/ReportingPeriodContext";
import { CategoryComparisonChart } from "../components/CategoryComparisonChart";
import { AskFinSightButton } from "../components/AskFinSightButton";
import { SkeletonChart, SkeletonDashboard } from "../components/Skeleton";
import { EmptyState, SetupProgress } from "../components/EmptyState";
import { GreetingHero } from "../components/GreetingHero";
import { TourInvite } from "../components/tour/TourInvite";
import { Button, ButtonLink } from "../components/Button";
import { useAddRecordPopups } from "../components/useAddRecordPopups";
import { formatMoney } from "../components/Money";
import { roundMoneyToCentavos } from "../lib/money";
import { DonutChart } from "../components/DonutChart";
import { PeriodFilter } from "../components/PeriodFilter";
import { Callout, Panel, PageHead, Pill } from "../components/ui";
import { IconArrowRight } from "../components/icons";
import { ALL_TIME, formatDayRange, periodKey, periodLabel, periodPhrase, previousLabel } from "../lib/reportingPeriod";
import { formatCalendarDate } from "../lib/dates";
import {
  ArrowDownLeft,
  BarChart3,
  ChevronRight,
  FileUp,
  GitCompareArrows,
  History,
  Info,
  Minus,
  PieChart,
  Plus,
  Receipt,
  RefreshCw,
  Scale,
  ScanLine,
  TrendingDown,
  TrendingUp,
  Wallet,
  X,
  type LucideIcon,
} from "lucide-react";
import { ArrowLink, IconTile, PanelTitle } from "./dashboard/DashboardBits";
import { CashflowChart } from "./dashboard/CashflowChart";
import { FeedNotice } from "./dashboard/FeedNotice";
import { NetImprovementAction } from "./dashboard/NetImprovementDialog";
import { useDashboardOverview } from "./dashboard/useDashboardOverview";
import { useCashflow, type CashflowGranularity } from "./dashboard/useDashboardFeeds";

export function Dashboard() {
  return (
    <ReportingPeriodScope scope="dashboard">
      <DashboardPage />
    </ReportingPeriodScope>
  );
}

function KpiCell({
  label,
  icon: Icon,
  value,
  caption,
  action,
  delta = null,
  valueTone,
  info,
}: {
  label: string;
  info?: ReactNode;
  icon: LucideIcon;
  value: string;
  caption: ReactNode;
  action?: ReactNode;
  delta?: { percent: number | null; amount: number; against: string; upIsBad: boolean } | null;
  valueTone?: "danger" | "brand";
}) {
  const amount = roundMoneyToCentavos(delta?.amount ?? 0);
  const up = amount > 0;
  const bad = delta ? (up ? delta.upIsBad : !delta.upIsBad) : false;
  const Trend = up ? TrendingUp : TrendingDown;
  let changeLabel = "No change";
  if (delta && amount !== 0) {
    const magnitude = delta.percent === null
      ? formatMoney(Math.abs(amount))
      : `${Math.abs(delta.percent).toLocaleString(undefined, { maximumFractionDigits: 1 })}%`;
    changeLabel = `${magnitude} ${up ? "increase" : "decrease"}`;
  }
  return (
    <div data-alert={valueTone === "danger" || undefined} className="stat-tile row-span-4 grid grid-rows-[subgrid] gap-y-0">
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <p className="text-[13px] font-semibold leading-5 text-ink-700">{label}</p>
          {info}
        </div>
        <IconTile icon={Icon} size="md" />
      </div>
      <div className="mb-3 mt-2 [container-type:inline-size]">
        <p className={`figure text-[clamp(1.125rem,12cqi,1.875rem)] font-semibold leading-none tracking-[-0.02em] [overflow-wrap:anywhere] ${
          valueTone === "danger" ? "text-tone-danger" : valueTone === "brand" ? "text-tone-brand" : "text-ink-900"
        }`}>
          {value}
        </p>
      </div>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-t border-paper-200 pt-3 text-xs leading-relaxed text-ink-500">
        <p className="min-w-0">{caption}</p>
        {action}
      </div>
      {delta ? (
        <p className="mt-2 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 self-start text-xs leading-relaxed text-ink-500">
          <span className={`figure inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-semibold ring-1 ring-inset ${amount === 0 ? "bg-tint-neutral text-tone-neutral ring-edge-neutral" : bad ? "bg-tint-danger text-tone-danger ring-edge-danger" : "bg-tint-brand text-tone-brand ring-edge-brand"}`}>
            {amount === 0 ? <Minus aria-hidden className="h-3 w-3 shrink-0" /> : <Trend aria-hidden className="h-3 w-3 shrink-0" />}
            {changeLabel}
          </span>
          <span>vs {delta.against}</span>
        </p>
      ) : null}
    </div>
  );
}

function DashboardPage() {
  const { selected } = useBusinessProfiles();
  // This preference only controls the daily dashboard message.
  const { preferences } = useAuth();
  const { categories } = useExpenseCategories();
  const { selection, setSelection, ready: periodReady } = useReportingPeriod();
  const [showDetails, setShowDetails] = useState(false);
  const [granularity, setGranularity] = useState<CashflowGranularity>("monthly");
  const cashflow = useCashflow(selected?.id ?? null, granularity);
  const allTime = selection.kind === "all";
  const {
    summary, overviewUpdatedAt, loading, error, reload,
    comparison, comparisonState,
    overviewRefreshError, reloadExpenseOverview,
  } = useDashboardOverview(selected?.id ?? null, selection, periodReady);
  const isInitialLoad = loading && !summary;
  const isRefreshing = loading && !!summary;

  // Setup completion uses lifetime records, with a fallback for older servers.
  const hasAnyRecords = summary?.lifetime
    ? summary.lifetime.recordCount > 0
    : !!summary && (summary.overview.totalExpenses > 0 || summary.overview.totalSalesReference > 0);

  const periodIsEmpty =
    !!summary &&
    hasAnyRecords &&
    summary.overview.totalExpenses === 0 &&
    summary.overview.totalSalesReference === 0;
  const latestRecordDate = summary?.lifetime?.latestRecordDate ?? null;
  const fundsCalculation = summary?.overview.availableFundsCalculation;
  const fundsProvenance = fundsCalculation
    ? [
        `Started at ${formatMoney(fundsCalculation.baselineAmount)} on ${formatCalendarDate(fundsCalculation.baselineDate)}.`,
        fundsCalculation.ownerFundsAdded && fundsCalculation.ownerFundsAdded > 0
          ? `You added ${formatMoney(fundsCalculation.ownerFundsAdded)}.`
          : null,
        `Added ${formatMoney(fundsCalculation.confirmedSalesAdded)} from ${fundsCalculation.confirmedSalesRecordCount} confirmed ${fundsCalculation.confirmedSalesRecordCount === 1 ? "sale" : "sales"}.`,
        `Deducted ${formatMoney(fundsCalculation.confirmedExpensesDeducted)} from ${fundsCalculation.confirmedExpenseRecordCount} confirmed ${fundsCalculation.confirmedExpenseRecordCount === 1 ? "expense" : "expenses"}.`,
      ].filter(Boolean).join(" ")
    : "From your business profile";
  const periodCaption = periodLabel(selection);
  // The dashboard stays on screen behind the popup, so it refreshes itself.
  const addRecord = useAddRecordPopups(() => {
    reload();
    reloadExpenseOverview();
    cashflow.reload();
  });

  const comparisonTrends = comparison?.categoryTrends.filter((t) => t.current > 0 || t.previous > 0) ?? [];
  const net = summary ? roundMoneyToCentavos(summary.overview.totalSalesReference - summary.overview.totalExpenses) : 0;
  const netWindowKey = allTime ? "" : `${summary?.periodStart ?? ""}:${summary?.periodEnd ?? ""}`;
  const comparedWith = previousLabel(comparison?.period);
  const changePercent =
    comparison && comparison.totals.previous > 0
      ? ((comparison.totals.current - comparison.totals.previous) / comparison.totals.previous) * 100
      : null;
  const periodComparison = summary?.periodComparison;
  const previousPeriodCaption = periodComparison
    ? periodComparison.previousStart.slice(0, 4) === periodComparison.previousEnd.slice(0, 4)
      ? `${formatDayRange(periodComparison.previousStart.slice(0, 10), periodComparison.previousEnd.slice(0, 10))}, ${periodComparison.previousStart.slice(0, 4)}`
      : `${formatCalendarDate(periodComparison.previousStart)} to ${formatCalendarDate(periodComparison.previousEnd)}`
    : null;
  const summaryDelta = (kind: "sales" | "expenses" | "net") => periodComparison && previousPeriodCaption
    ? {
        percent: periodComparison[kind].changePercent,
        amount: periodComparison[kind].changeAmount,
        against: previousPeriodCaption,
        upIsBad: kind === "expenses",
      }
    : null;

  return (
    <div>
      <PageHead
        title="Dashboard"
        subtitle={selected ? <b className="font-semibold text-ink-700">{selected.name}</b> : "Set up your business to see figures."}
      />

      {isRefreshing ? (
        <p role="status" aria-live="polite" className="sr-only">
          Refreshing dashboard…
        </p>
      ) : null}

      {/* First so it is seen above the fold on a phone; renders nothing unless offered. */}
      <TourInvite />

      {selected && preferences.showDashboardMascotMessage ? (
        <div data-tour="dashboard-summary">
          <GreetingHero summary={isInitialLoad ? null : summary} action={summary && summary.recordsNeedingReview > 0 ? (
            <Link to="/records/flagged" className="tap-inline group inline-flex items-center gap-0.5 text-xs font-semibold underline decoration-current/40 decoration-[1.5px] underline-offset-[3px] hover:decoration-current">
              Review {summary.recordsNeedingReview} {summary.recordsNeedingReview === 1 ? "record" : "records"}
              <ChevronRight aria-hidden className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5 motion-reduce:transition-none" />
            </Link>
          ) : undefined} shortcuts={
            <nav aria-label="Quick actions" data-tour="quick-add" className="grid grid-cols-4 gap-1 sm:w-[23rem] sm:gap-2">
              {[
                { onClick: addRecord.openSales, label: "Add sale", icon: Plus },
                { onClick: addRecord.openExpense, label: "Add expense", icon: Receipt },
                { to: "/records/receipts/new", label: "Scan receipt", icon: ScanLine },
                { to: "/records/csv-imports/new", label: "Import CSV", icon: FileUp },
              ].map(({ to, onClick, label, icon }) => {
                const className = "group flex min-h-tap flex-col items-center gap-2 rounded-xl px-1 py-3 text-center text-xs font-semibold text-ink-700 transition-colors hover:bg-paper-50 hover:text-ink-900";
                return to ? (
                  <Link key={label} to={to} className={className}>
                    <IconTile icon={icon} />
                    {label}
                  </Link>
                ) : (
                  <button key={label} type="button" onClick={onClick} className={className}>
                    <IconTile icon={icon} />
                    {label}
                  </button>
                );
              })}
            </nav>
          } />
        </div>
      ) : null}

      {/* Zero-size marker for the tour's auto-start gate: present only once the
          dashboard fetch has settled, so the tour never opens over a skeleton. */}
      {!loading ? <span data-tour="dashboard-loaded" aria-hidden className="hidden" /> : null}

      {!loading && (summary || !selected) ? (
        <SetupProgress
          steps={[
            { label: "Set up your business profile", done: !!selected, href: "/onboarding" },
            { label: "Add an expense category", done: categories.length > 0, href: selected ? "/records/categories" : undefined },
            { label: "Record your first expense or sale", done: hasAnyRecords, onClick: selected ? addRecord.openExpense : undefined },
          ]}
        />
      ) : null}

      {!loading && periodIsEmpty ? (
        <div className="mb-6">
          <Callout tone="info">
            <b className="font-semibold">No records {periodPhrase(selection)}.</b>{" "}
            {latestRecordDate ? (
              <>
                Latest record:{" "}
                <span className="figure font-semibold text-ink-700">
                  {/* UTC: date-only columns stored at midnight UTC. */}
                  {new Date(latestRecordDate).toLocaleDateString(undefined, {
                    year: "numeric",
                    month: "short",
                    day: "numeric",
                    timeZone: "UTC",
                  })}
                </span>
                .{" "}
              </>
            ) : null}
            <button
              type="button"
              onClick={() => setSelection(ALL_TIME)}
              className="tap-inline link"
            >
              Show all time
            </button>
          </Callout>
        </div>
      ) : null}

      {error ? (
        <div role="alert" className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-tint-danger p-4 text-sm text-tone-danger ring-1 ring-edge-danger">
          <div>
            <b className="font-semibold">
              {summary ? "Dashboard couldn’t refresh." : "Dashboard couldn’t load."}
            </b>
            <p className="mt-0.5">{error}</p>
          </div>
          <button type="button" onClick={reload} className="tap rounded-lg bg-paper px-3 py-2 font-semibold text-ink-800 shadow-sm">
            Try again
          </button>
        </div>
      ) : null}

      {comparison && overviewRefreshError ? (
        <div className="mb-4">
          <Callout tone="warn">
            <b className="font-semibold">Dashboard details couldn’t refresh.</b>{" "}
            Showing recently loaded comparison data. {overviewRefreshError}
            <button type="button" onClick={reloadExpenseOverview} className="tap-inline ml-2 font-semibold underline underline-offset-2">Reload dashboard details</button>
          </Callout>
        </div>
      ) : null}

      {isInitialLoad ? (
        <SkeletonDashboard />
      ) : !selected ? (
        <EmptyState
          image="/mascot/01-onboarding/emptydashboard.webp"
          title="Nothing to show yet"
          action={
            <ButtonLink to="/onboarding" variant="primary">
              Finish business setup
            </ButtonLink>
          }
        >
          Add your business details to see your figures.
        </EmptyState>
      ) : !summary ? null
      : (
        <div
          className="space-y-6"
          aria-busy={isRefreshing}
        >
          {/* Everything below the selector follows it. */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-display text-lg font-semibold text-ink-900">{periodCaption}</h2>
            <PeriodFilter />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-1 text-xs leading-relaxed text-ink-500">
            <p className="inline-flex items-center gap-1.5"><RefreshCw aria-hidden className={`h-3.5 w-3.5 ${isRefreshing ? "animate-spin motion-reduce:animate-none" : ""}`} />{isRefreshing ? "Refreshing overview…" : overviewUpdatedAt ? <>Overview updated <time dateTime={new Date(overviewUpdatedAt).toISOString()}>{new Date(overviewUpdatedAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</time></> : "Overview update time unavailable"}</p>
            <p className="inline-flex items-center gap-1.5"><History aria-hidden className="h-3.5 w-3.5" />Latest transaction recorded: {latestRecordDate ? <time dateTime={latestRecordDate.slice(0, 10)}>{formatCalendarDate(latestRecordDate)}</time> : summary.lifetime?.recordCount === 0 ? "No records yet" : "Unavailable"}</p>
          </div>

          <section
            aria-label="Key figures"
            data-tour={preferences.showDashboardMascotMessage ? undefined : "dashboard-summary"}
            className="grid grid-cols-1 gap-3 min-[360px]:grid-cols-2 sm:gap-4 xl:grid-cols-4"
          >
            <KpiCell
              label="Business funds"
              info={<FundsExplainer>{fundsProvenance}</FundsExplainer>}
              icon={Wallet}
              value={formatMoney(fundsCalculation?.calculatedAmount ?? summary.overview.availableFunds)}
              caption={fundsCalculation ? <>Balance as of <time dateTime={fundsCalculation.asOfDate.slice(0, 10)}>{formatCalendarDate(fundsCalculation.asOfDate)}</time></> : "From your business profile"}
            />
            <KpiCell
              label="Sales"
              icon={ArrowDownLeft}
              value={formatMoney(summary.overview.totalSalesReference)}
              caption={periodCaption}
              delta={summaryDelta("sales")}
            />
            <KpiCell
              label="Expenses"
              icon={Receipt}
              value={formatMoney(summary.overview.totalExpenses)}
              caption={periodCaption}
              delta={
                summaryDelta("expenses") ?? (periodComparison === undefined && changePercent !== null && comparedWith && comparison
                  ? { percent: changePercent, amount: comparison.totals.current - comparison.totals.previous, against: comparedWith, upIsBad: true }
                  : null
                )
              }
            />
            <KpiCell
              label="Net"
              info={
                <InfoTip title="What Net means" label="About Net">
                  <NetGuide sales={summary.overview.totalSalesReference} expenses={summary.overview.totalExpenses} net={net} />
                </InfoTip>
              }
              icon={Scale}
              value={formatMoney(net, { signed: true })}
              valueTone={net < 0 ? "danger" : net > 0 ? "brand" : undefined}
              delta={summaryDelta("net")}
              caption={
                net < 0 ? "Expenses exceeded sales"
                  : summary.overview.totalSalesReference > 0
                  ? `${Math.round((net / summary.overview.totalSalesReference) * 100)}% of sales kept`
                  : "Sales minus expenses"
              }
              action={
                <NetImprovementAction
                  key={`${selected.id}:${periodKey(selection)}:${netWindowKey}`}
                  businessProfileId={selected.id}
                  businessName={selected.name}
                  period={selection}
                  summary={summary}
                  net={net}
                  previousPeriodLabel={previousPeriodCaption}
                  comparison={comparison}
                  comparisonState={comparisonState}
                  retryDetails={reloadExpenseOverview}
                />
              }
            />
          </section>

          <div className="lg:hidden">
            <button
              type="button"
              aria-expanded={showDetails}
              onClick={() => setShowDetails((value) => !value)}
              className="tap flex min-h-tap w-full items-center justify-between rounded-xl border border-paper-200 bg-paper px-4 text-sm font-semibold text-ink-700 shadow-sm"
            >
              {showDetails ? "Hide charts" : "Show charts"}
              <IconArrowRight className={`h-4 w-4 transition-transform ${showDetails ? "rotate-90" : ""}`} />
            </button>
          </div>

          <div className={`${showDetails ? "grid" : "hidden"} gap-5 lg:grid ${allTime ? "" : "lg:grid-cols-12"}`}>
            <Panel
              title={<PanelTitle icon={PieChart}>Spending by category</PanelTitle>}
              className="min-w-0 lg:col-span-6"
              action={<ArrowLink to="/insights/expense-behavior">Expense insight</ArrowLink>}
            >
              {summary.expenseCategoryBreakdown.length === 0 ? (
                <EmptyState compact title={`No expenses ${periodPhrase(selection)}`} icon="◔" />
              ) : (
                <DonutChart breakdown={summary.expenseCategoryBreakdown} />
              )}
            </Panel>

            {/* All time has nothing before it to compare with. */}
            {!allTime ? (
              <Panel
                title={<PanelTitle icon={GitCompareArrows}>Expense comparison</PanelTitle>}
                className="min-w-0 lg:col-span-6"
                action={
                  changePercent !== null && comparedWith ? (
                    <Pill tone={changePercent > 0 ? "warn" : "ok"}>
                      {changePercent === 0 ? "No change" : `${Math.abs(changePercent).toFixed(0)}% ${changePercent > 0 ? "increase" : "decrease"}`} vs {comparedWith}
                    </Pill>
                  ) : null
                }
              >
                {comparisonState === "loading" ? (
                  <SkeletonChart label="Loading comparison…" className="h-48" />
                ) : comparisonState === "error" ? (
                  <EmptyState
                    compact
                    title="Comparison couldn’t load"
                    action={
                      <button type="button" onClick={reloadExpenseOverview} className="tap rounded-lg border border-paper-200 bg-paper px-3 py-2 text-sm font-semibold text-brand-700">
                        Try again
                      </button>
                    }
                  />
                ) : comparisonTrends.length === 0 ? (
                  <EmptyState compact title="Nothing to compare yet" icon="◔" />
                ) : (
                  <CategoryComparisonChart
                    trends={comparison!.categoryTrends}
                    currentLabel={periodCaption}
                    previousLabel={comparedWith ?? "Before"}
                  />
                )}
              </Panel>
            ) : null}
          </div>

          {/* A fixed recent window with its own range control; the period selector above does not apply. */}
          <section aria-labelledby="dashboard-trend" className="space-y-3 border-t border-paper-200 pt-5">
            <h2 id="dashboard-trend" className="eyebrow">Trend</h2>
            <div className="grid gap-5 lg:grid-cols-12">
              <Panel
                title={<PanelTitle icon={BarChart3}>Cash flow</PanelTitle>}
                className="min-w-0 lg:col-span-12"
                action={
                  <div role="group" aria-label="Cash flow range" className="inline-flex rounded-lg bg-paper-100 p-0.5 ring-1 ring-paper-200">
                    {(["monthly", "daily"] as const).map((g) => (
                      <button
                        key={g}
                        type="button"
                        aria-pressed={granularity === g}
                        onClick={() => setGranularity(g)}
                        className="min-h-tap rounded-md px-3 text-xs font-semibold text-ink-600 transition-colors aria-pressed:bg-paper aria-pressed:text-ink-900 aria-pressed:shadow-sm"
                      >
                        {g === "daily" ? "7 days" : "6 months"}
                      </button>
                    ))}
                  </div>
                }
              >
                <p className="mb-4 text-xs text-ink-500">{granularity === "daily" ? "Last 7 days" : "Last 6 months"}, through today</p>
                {cashflow.state.status === "error" && cashflow.state.data ? <FeedNotice label="Cash flow" onRetry={cashflow.reload} retained /> : null}
                {cashflow.state.status === "error" && !cashflow.state.data ? (
                  <FeedNotice label="Cash flow" onRetry={cashflow.reload} />
                ) : !cashflow.state.data ? (
                  <SkeletonChart label="Loading cash flow…" className="h-[17rem]" />
                ) : cashflow.state.data.points.every((p) => p.sales === 0 && p.expenses === 0) ? (
                  <div className="py-14 text-center">
                    <p className="text-sm text-ink-600">
                      No sales or expenses in the {granularity === "daily" ? "last 7 days" : "last 6 months"}.
                    </p>
                    {granularity === "daily" ? (
                      <button
                        type="button"
                        onClick={() => setGranularity("monthly")}
                        className="tap-inline mt-2 text-sm link-action"
                      >
                        Show the last 6 months
                      </button>
                    ) : null}
                  </div>
                ) : (
                  <CashflowChart points={cashflow.state.data.points} granularity={cashflow.state.data.granularity} />
                )}
              </Panel>

            </div>
          </section>

          {!hasAnyRecords ? (
            <EmptyState
              image="/mascot/01-onboarding/emptydashboard.webp"
              title="No records yet"
              action={
                <Button variant="primary" onClick={addRecord.openExpense}>
                  Add your first expense
                </Button>
              }
            >
              Record an expense or import a CSV to see your figures.
            </EmptyState>
          ) : null}
        </div>
      )}

      {addRecord.popups}
      <AskFinSightButton originModule="Dashboard" />
    </div>
  );
}

/**
 * "How it's calculated" for the funds tile. The answer opens over the tile's
 * own face rather than below it: the tiles share a grid row, so a panel that
 * grew this one stretched all four.
 */
function FundsExplainer({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const close = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (open) close.current?.focus();
  }, [open]);

  const shut = () => {
    setOpen(false);
    trigger.current?.focus();
  };

  return (
    <>
      <button
        ref={trigger}
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen(true)}
        aria-label="How it’s calculated"
        title="How it’s calculated"
        className="-m-3 inline-flex min-h-tap min-w-tap shrink-0 items-center justify-center rounded-lg text-ink-500 transition-colors hover:text-ink-800"
      >
        <Info aria-hidden className="h-4 w-4" strokeWidth={1.75} />
      </button>
      {open ? (
        <div
          id={panelId}
          role="region"
          aria-label="How business funds are calculated"
          onKeyDown={(e) => {
            if (e.key === "Escape") shut();
          }}
          className="absolute inset-0 z-10 flex flex-col overflow-y-auto bg-paper p-4 motion-safe:animate-fade-up sm:p-5 xl:p-6"
        >
          <div className="flex items-start justify-between gap-3">
            <p className="text-xs font-semibold text-ink-900">How it’s calculated</p>
            <button
              ref={close}
              type="button"
              onClick={shut}
              aria-label="Close how it’s calculated"
              className="-m-2 inline-flex min-h-tap min-w-tap items-center justify-center rounded-lg text-ink-500 transition-colors hover:bg-paper-100 hover:text-ink-900"
            >
              <X aria-hidden className="h-4 w-4" />
            </button>
          </div>
          <p className="mt-1 text-xs leading-relaxed text-ink-600">Available funds are the money you set aside for your business.</p>
          <p className="figure mt-1 text-xs leading-relaxed text-ink-600">{children}</p>
        </div>
      ) : null}
    </>
  );
}
