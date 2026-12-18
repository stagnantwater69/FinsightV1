import { useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { useAskFinSight } from "../../components/AskFinSightButton";
import { Button } from "../../components/Button";
import { Modal } from "../../components/Modal";
import { Money } from "../../components/Money";
import { useAiChat } from "../../context/AiChatContext";
import { formatCalendarDate } from "../../lib/dates";
import type { DashboardExpenseComparison } from "../../lib/expenseOverview";
import { periodLabel, periodPhrase, type PeriodSelection } from "../../lib/reportingPeriod";
import type { DashboardSummary } from "../../lib/types";

interface Props {
  businessName: string;
  period: PeriodSelection;
  summary: DashboardSummary;
  net: number;
  previousPeriodLabel: string | null;
  comparison: DashboardExpenseComparison | null;
  comparisonState: "ready" | "loading" | "error";
  retryDetails: () => void;
}

const sectionHeading = "text-base font-semibold text-ink-900";

function ResultLine({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 py-1.5">
      <dt className="text-ink-700">{label}</dt>
      <dd className="ml-auto min-w-0 text-right font-semibold text-ink-900 [overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

export function NetImprovementAction(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        className={`tap-inline inline-flex min-w-tap items-center text-left underline decoration-current/50 underline-offset-2 hover:decoration-current ${props.net < 0 ? "font-bold text-tone-danger" : "font-semibold text-ink-700"}`}
        onClick={() => setOpen(true)}
      >
        How can I improve this?
      </button>
      <NetImprovementDialog {...props} open={open} onClose={() => setOpen(false)} />
    </>
  );
}

function NetImprovementDialog({ open, onClose, businessName, period, summary, net, previousPeriodLabel, comparison, comparisonState, retryDetails }: Props & { open: boolean; onClose: () => void }) {
  const askFinSight = useAskFinSight("Dashboard");
  const { newChat } = useAiChat();
  const allTime = period.kind === "all";
  const { totalSalesReference: sales, totalExpenses: expenses } = summary.overview;
  const previous = summary.periodComparison;
  const hasBaseline = !!previous && (previous.sales.previous !== 0 || previous.expenses.previous !== 0);
  const comparable = !allTime && previous && previousPeriodLabel && hasBaseline ? previous : null;
  const comparisonWindow = comparison?.period;
  const matchesCurrentDates = !!comparisonWindow &&
    comparisonWindow.start === (summary.period?.start ?? summary.periodStart?.slice(0, 10)) &&
    comparisonWindow.end === (summary.period?.end ?? summary.periodEnd?.slice(0, 10));
  const outdatedDetails = !!comparisonWindow?.start && !!comparisonWindow.end && !matchesCurrentDates;
  const canCompareCategories = !!comparable && !!comparison && matchesCurrentDates &&
    comparisonWindow.previous?.start === comparable.previousStart.slice(0, 10) &&
    comparisonWindow.previous.end === comparable.previousEnd.slice(0, 10);
  const increases = canCompareCategories
    ? comparison.categoryTrends.filter((category) => category.change > 0)
      .sort((a, b) => b.change - a.change || a.categoryId - b.categoryId).slice(0, 3)
    : [];
  const largest = summary.expenseCategoryBreakdown.filter((category) => category.total > 0)
    .sort((a, b) => b.total - a.total || a.categoryId - b.categoryId).slice(0, 3);
  const categories = canCompareCategories
    ? increases.map(({ categoryId, categoryName, change }) => ({ categoryId, categoryName, amount: change }))
    : largest.map(({ categoryId, categoryName, total }) => ({ categoryId, categoryName, amount: total }));

  function openChat() {
    const phrase = allTime ? "across all time" : periodPhrase(period);
    flushSync(onClose);
    newChat();
    askFinSight(`How can I improve my Net ${phrase}?`);
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Improve your Net"
      size="wide"
      subtitle={open ? (
        <p>
          <span className="font-semibold">{businessName}</span> · {allTime ? periodLabel(period) : (
            <>{formatCalendarDate(summary.periodStart)} to {formatCalendarDate(summary.periodEnd)}</>
          )}
        </p>
      ) : null}
      footer={open ? (
        <div className="flex flex-col sm:flex-row sm:justify-end">
          <Button type="button" variant="primary" onClick={openChat}>Ask FinSight</Button>
        </div>
      ) : null}
    >
      {open ? (
        <div className="space-y-6">
          <section aria-label="Recorded net" className={`grid items-center gap-4 rounded-xl p-4 sm:grid-cols-2 sm:gap-6 sm:p-5 ${net < 0 ? "bg-tint-danger" : net > 0 ? "bg-tint-brand" : "bg-paper-50"}`}>
            <div>
              <p className="text-sm font-semibold text-ink-800">
                {net < 0 ? "Expenses exceeded sales by" : net > 0 ? "Sales exceeded expenses by"
                  : sales === 0 && expenses === 0 ? "No recorded sales or expenses" : "Recorded sales and expenses were equal"}{" "}
                <Money
                  value={Math.abs(net)}
                  className={`mt-1 block text-3xl font-bold leading-none [overflow-wrap:anywhere] sm:text-4xl ${net < 0 ? "text-tone-danger" : net > 0 ? "text-tone-brand" : "text-ink-900"}`}
                />
              </p>
              {sales === 0 && expenses > 0 ? (
                <p className="mt-2 text-xs text-ink-700">Check whether any sales are missing from this period.</p>
              ) : null}
            </div>
            <dl className="divide-y divide-ink-500/20 border-t border-ink-500/20 pt-2 text-sm sm:border-l sm:border-t-0 sm:pl-5 sm:pt-0">
              <ResultLine label="Recorded sales"><Money value={sales} /></ResultLine>
              <ResultLine label="Recorded expenses"><Money value={expenses} /></ResultLine>
            </dl>
          </section>

          <div className={comparable ? "grid gap-5 sm:grid-cols-2 sm:gap-6" : "space-y-2"}>
            {comparable ? (
              <section>
                <h3 className={sectionHeading}>Compared with {previousPeriodLabel}</h3>
                <dl className="mt-2 divide-y divide-paper-200 text-sm">
                  <ResultLine label="Sales change"><Money value={comparable.sales.changeAmount} signed={comparable.sales.changeAmount !== 0} /></ResultLine>
                  <ResultLine label="Expense change"><Money value={comparable.expenses.changeAmount} signed={comparable.expenses.changeAmount !== 0} /></ResultLine>
                </dl>
              </section>
            ) : !allTime && (sales > 0 || expenses > 0) ? (
              <p className="text-sm text-ink-600">There isn’t enough earlier data to compare with this period.</p>
            ) : null}

            <section className={comparable ? "border-t border-paper-200 pt-4 sm:border-l sm:border-t-0 sm:pl-5 sm:pt-0" : undefined}>
              <h3 className={sectionHeading}>{canCompareCategories ? "Biggest expense increases" : "Largest recorded expense categories"}</h3>
              {categories.length > 0 ? (
                <ul className="mt-2 divide-y divide-paper-200 text-sm">
                  {categories.map(({ categoryId, categoryName, amount }) => (
                    <li key={categoryId} className="flex flex-wrap items-baseline gap-x-3 py-1.5">
                      <span className="min-w-0 flex-1 basis-24 break-words text-ink-700">{categoryName}</span>
                      <Money value={amount} signed={canCompareCategories} className="ml-auto min-w-0 text-right font-semibold text-ink-900 [overflow-wrap:anywhere]" />
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-2 text-sm text-ink-600">{canCompareCategories ? "No expense category increased." : "No expenses were recorded for this period."}</p>
              )}
              {!allTime && comparisonState === "loading" ? (
                <p className="mt-2 text-sm text-ink-600" role="status">Loading expense comparison…</p>
              ) : !allTime && (comparisonState === "error" || outdatedDetails) ? (
                <div className="mt-1 flex flex-wrap items-center gap-x-2">
                  <p className="text-sm text-ink-600" role="status">{outdatedDetails ? "Refresh to compare expenses for this period." : "Expense comparison couldn’t load."}</p>
                  <Button type="button" variant="ghost" size="sm" onClick={retryDetails}>Retry comparison</Button>
                </div>
              ) : null}
            </section>
          </div>
        </div>
      ) : null}
    </Modal>
  );
}
