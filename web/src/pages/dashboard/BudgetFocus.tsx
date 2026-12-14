import { formatMoney } from "../../components/Money";
import { monthLabel } from "../../lib/reportingPeriod";
import { BUDGET_ICON, BUDGET_STATUS, BUDGET_TEXT, budgetHeadline, byUrgency, leftText } from "../budget/budgetUi";
import { SpendBar } from "../budget/SpendBar";
import { useBudget } from "../budget/useBudget";
import { ArrowLink } from "./DashboardBits";

/** This month's budget at a glance. Always the current month, whatever period the dashboard shows. */
export function BudgetFocus({ businessProfileId }: { businessProfileId: number }) {
  const { data, error } = useBudget(businessProfileId);
  if (error && !data) return null;
  if (!data) return <div aria-hidden className="card h-40 animate-pulse rounded-2xl bg-paper motion-reduce:animate-none" />;

  const { total } = data;
  const empty = total.budget === 0 && total.spent === 0 && !data.categories.some(c => c.overridden);
  const headline = budgetHeadline(data);
  const StatusIcon = BUDGET_ICON[total.status];
  // The one category to look at: the worst one that is over or heading over.
  const worst = byUrgency(data.categories).find((c) => c.status === "over" || c.status === "at_risk");
  const WorstIcon = worst ? BUDGET_ICON[worst.status] : null;
  return (
    <section aria-labelledby="dashboard-budget" className="card rounded-2xl bg-paper p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="dashboard-budget" className="text-lg font-semibold text-ink-900">Budget</h2>
          <p className="text-xs text-ink-500">{monthLabel(data.month)}</p>
        </div>
        {empty ? null : (
          <p className={`flex items-center gap-1.5 text-sm font-semibold ${BUDGET_TEXT[total.status]}`}>
            <StatusIcon aria-hidden size={18} className="shrink-0" />
            {BUDGET_STATUS[total.status].label}
          </p>
        )}
      </div>
      {empty ? (
        <p className="mt-3 max-w-prose text-sm leading-relaxed text-ink-600">
          No finished months to average yet. Set a budget for each category.
        </p>
      ) : (
        <>
          <p className="mt-4 flex flex-wrap items-baseline gap-x-2">
            <span className={`figure text-[1.75rem] font-semibold leading-none ${headline.negative ? "text-tone-danger" : "text-ink-900"}`}>
              {formatMoney(headline.amount)}
            </span>
            <span className="text-sm font-semibold text-ink-600">{headline.label}</span>
          </p>
          {data.availability?.billCoverage === "disabled" ? <p className="mt-1 text-xs text-ink-500">Excludes scheduled bills.</p> : null}
          {data.availability?.status === "review" ? <p className="mt-1 text-xs text-tone-accent">Check upcoming bills before spending.</p> : null}
          <div className="mt-3">
            <SpendBar
              spent={total.spent}
              budget={total.budget}
              projected={total.projected}
              status={total.status}
              label={`${formatMoney(total.spent)} spent of a ${formatMoney(total.budget)} budget`}
            />
          </div>
          <p className="mt-1.5 text-xs text-ink-500">
            <span className="figure text-ink-700">{formatMoney(total.spent)}</span> of{" "}
            <span className="figure text-ink-700">{formatMoney(total.budget)}</span>
          </p>
          {worst && WorstIcon ? (
            <p className="mt-3 flex items-center gap-2 border-t border-paper-200 pt-3 text-sm">
              <WorstIcon aria-hidden size={16} className={`shrink-0 ${BUDGET_TEXT[worst.status]}`} />
              <span className="min-w-0 flex-1 truncate font-semibold text-ink-900">{worst.name}</span>
              <span className={`figure shrink-0 font-semibold ${BUDGET_TEXT[worst.status]}`}>{leftText(worst.remaining)}</span>
            </p>
          ) : null}
        </>
      )}
      <div className="mt-4">
        <ArrowLink to="/insights/budget" className="text-sm">{empty ? "Set your budget" : "Open budget"}</ArrowLink>
      </div>
    </section>
  );
}
