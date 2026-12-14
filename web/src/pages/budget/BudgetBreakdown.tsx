import { budgetRecordsPath } from "./budgetUi";
import { ChevronDown } from "lucide-react";
import { Link } from "react-router-dom";
import { Button } from "../../components/Button";
import { formatMoney } from "../../components/Money";
import { formatCalendarDate } from "../../lib/dates";
import type { BudgetTarget } from "../../lib/types";

export function BudgetBreakdown({ data, onRetry }: { data: BudgetTarget; onRetry: () => void }) {
  const info = data.availability;
  if (!info) return null;
  if (info.status === "unavailable") {
    return (
      <p className="mt-2 text-sm text-tone-accent">
        We couldn't check upcoming expenses. <Button variant="ghost" size="sm" onClick={onRetry}>Retry</Button>
      </p>
    );
  }
  if (info.status === "no_budget") {
    return <p className="mt-2 text-sm text-ink-600">Set a category budget to see your daily allowance.</p>;
  }
  const review = info.status === "review";
  const allocations = info.protectedByCategory.map((entry) => {
    const bills = info.bills.filter(b => b.categoryId === entry.categoryId).reduce((sum, b) => sum + b.amount, 0);
    return {
      ...entry,
      name: data.categories.find(c => c.categoryId === entry.categoryId)?.name,
      amount: Math.round((entry.amount - bills) * 100) / 100,
    };
  }).filter(c => c.amount > 0);

  return (
    <div className="mt-2 text-sm text-ink-600">
      {review ? (
        <p className="text-tone-accent">Check which bills you paid before using a daily allowance.{" "}
          <Link className="tap-inline link" to="/insights/expense-behavior/recurring">Review bills</Link>
        </p>
      ) : (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          {info.dailyAmount !== null && info.daysRemaining > 0 ? (
            <p><strong className="figure font-semibold text-ink-900">{formatMoney(info.dailyAmount)}</strong> per {info.dayBasis === "operating" ? "open" : "calendar"} day after today</p>
          ) : null}
          {info.protectedAmount > 0 ? <p><span className="figure font-semibold text-ink-900">{formatMoney(info.protectedAmount)}</span> set aside</p> : null}
        </div>
      )}
      {info.billCoverage === "disabled" ? <p className="mt-1">Estimate based on category budgets only. Scheduled bills are unavailable.</p> : null}
      <details className="group mt-1">
        <summary className="tap-inline inline-flex cursor-pointer list-none items-center gap-1 font-semibold text-ink-800">
          See breakdown
          <ChevronDown aria-hidden size={16} className="transition-transform group-open:rotate-180 motion-reduce:transition-none" />
        </summary>
        <div className="mt-1 max-w-xl border-l-2 border-paper-200 pl-4">
          <dl className="space-y-1.5">
            <Amount label="Monthly budget" amount={data.total.budget} />
            <Amount label="Recorded expenses" amount={data.total.spent} />
            <Amount label="Budget remaining" amount={data.total.remaining} strong />
          </dl>
          {info.bills.length || allocations.length ? (
            <dl className="mt-3 space-y-2 border-t border-paper-200 pt-3">
              {info.bills.map(bill => (
                <div key={`${bill.scheduleId}:${bill.dueDate}`} className="flex flex-wrap items-baseline justify-between gap-x-2">
                  <dt className="min-w-0 break-words">
                    <Link className="tap-inline link" to={budgetRecordsPath(data, bill.categoryId)}>{bill.label}</Link>{" "}
                    <span className="text-xs text-ink-500">due {formatCalendarDate(bill.dueDate)}</span>
                    {bill.needsReview ? <span className="ml-2 text-xs font-semibold text-tone-accent">Check payment</span> : null}
                    {bill.matchingRecords?.map(record => (
                      <Link key={record.id} className="link flex min-h-tap items-center text-xs" to={`/records?highlightRecordId=${record.id}`}>
                        Check expense from {formatCalendarDate(record.date)}
                      </Link>
                    ))}
                  </dt>
                  <dd className="figure text-ink-900">{formatMoney(bill.amount)}</dd>
                </div>
              ))}
              {!review ? allocations.map(c => <Amount key={c.categoryId} label={`${c.name ?? "Other"} allocation`} amount={c.amount} />) : null}
              {!review ? <Amount label="Total set aside" amount={info.protectedAmount} strong /> : null}
            </dl>
          ) : null}
          {info.available !== null ? (
            <dl className="mt-3 border-t border-paper-200 pt-3">
              <Amount label="Available for everyday expenses" amount={info.available} strong />
            </dl>
          ) : null}
          <p className="mt-2 text-xs text-ink-500">Check your cash balance separately before spending.</p>
        </div>
      </details>
    </div>
  );
}

function Amount({ label, amount, strong }: { label: string; amount: number; strong?: boolean }) {
  return (
    <div className={`flex flex-wrap items-baseline justify-between gap-x-2 ${strong ? "font-semibold text-ink-900" : ""}`}>
      <dt className="min-w-0 break-words">{label}</dt><dd className="figure">{formatMoney(amount)}</dd>
    </div>
  );
}
