import { lazy, Suspense, useEffect, useState } from "react";
import { Button } from "../../components/Button";
import { Field, SelectInput } from "../../components/Field";
import { formatMoney } from "../../components/Money";
import { api } from "../../lib/api";
import { formatCalendarDate } from "../../lib/dates";
import { getErrorMessage } from "../../lib/errors";
import { monthLabel } from "../../lib/reportingPeriod";
import type { BudgetHistory, BudgetTarget } from "../../lib/types";

const BudgetTrend = lazy(() => import("./BudgetTrend"));

export default function History({ profileId, budget }: { profileId: number; budget: BudgetTarget }) {
  const [months, setMonths] = useState(6);
  const [month, setMonth] = useState(budget.month);
  const [categoryId, setCategoryId] = useState("");
  const [result, setResult] = useState<BudgetHistory | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    const params = { businessProfileId: profileId, months, month, ...(categoryId ? { categoryId: Number(categoryId) } : {}) };
    setLoading(true);
    setError(null);
    void api.get<BudgetHistory>("/insights/budget/history", { params, signal })
      .then(({ data }) => { if (!signal.aborted) setResult(data); })
      .catch(err => { if (!signal.aborted) setError(getErrorMessage(err)); })
      .finally(() => { if (!signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [profileId, months, month, categoryId, attempt, budget]);

  return (
    <div className="min-w-0 space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Compare">
          <SelectInput value={months} onChange={e => { setMonths(Number(e.target.value)); setMonth(budget.month); setCategoryId(""); }}>
            {[3, 6, 12].map(n => <option key={n} value={n}>Last {n} months</option>)}
          </SelectInput>
        </Field>
        <Field label="Chart month">
          <SelectInput value={month} onChange={e => setMonth(e.target.value)}>
            {result?.months.length ? [...result.months].reverse().map(m => <option key={m.month} value={m.month}>{monthLabel(m.month)}</option>) :
              <option value={month}>{monthLabel(month)}</option>}
          </SelectInput>
        </Field>
        <Field label="Category">
          <SelectInput value={categoryId} onChange={e => setCategoryId(e.target.value)}>
            <option value="">All categories</option>
            {(result?.categories ?? budget.categories).map(c => <option key={c.categoryId} value={c.categoryId}>{c.name}</option>)}
          </SelectInput>
        </Field>
      </div>
      {error ? (
        <div role="alert" className="text-sm text-tone-danger">
          {error} <Button variant="ghost" size="sm" onClick={() => setAttempt(a => a + 1)}>Try again</Button>
        </div>
      ) : loading || !result ? <p role="status">Loading history…</p> : (
        <>
          <div>
            <p className="font-semibold text-ink-900">Cumulative spending in {monthLabel(result.month)}</p>
            <p className="mb-3 text-xs text-ink-600">Planned dates are estimates. Corrections can change earlier spending totals.</p>
            {!result.days.length ? <p>No daily data for this month.</p> : typeof ResizeObserver === "function" ? (
              <Suspense fallback={<p role="status">Loading chart…</p>}><BudgetTrend history={result} /></Suspense>
            ) : null}
            <details className="mt-2">
              <summary className="tap-inline cursor-pointer text-sm font-semibold text-ink-700">Daily totals</summary>
              <div className="max-h-72 overflow-auto" tabIndex={0} role="region" aria-label="Scroll daily totals">
                <table className="w-full text-right text-sm text-ink-800" aria-label="Daily totals">
                  <thead className="sticky top-0 bg-paper">
                    <tr><th className="text-left">Date</th><th>Planned</th><th>Actual</th><th>Forecast</th></tr>
                  </thead>
                  <tbody>
                    {result.days.map(day => (
                      <tr key={day.date} className="figure border-t border-paper-200">
                        <th scope="row" className="whitespace-nowrap py-2 text-left font-normal">{formatCalendarDate(day.date)}</th>
                        <td className="pl-3">{formatMoney(day.planned)}</td>
                        <td className="pl-3">{day.actual === null ? "N/A" : formatMoney(day.actual)}</td>
                        <td className="pl-3">{day.forecast === null ? "N/A" : formatMoney(day.forecast)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          </div>
          <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Scroll monthly comparison">
            <table aria-label="Monthly comparison" className="w-full text-right text-sm text-ink-800 sm:whitespace-nowrap">
              <thead className="sr-only sm:not-sr-only"><tr>
                <th className="py-2 pr-3 text-left">Month</th><th className="pl-3">Actual</th>
                <th className="pl-3">Original budget</th><th className="pl-3">Latest budget</th>
              </tr></thead>
              <tbody>
                {[...result.months].reverse().map(m => (
                    <tr key={m.month} className="figure grid gap-2 border-t border-paper-200 py-3 sm:table-row">
                      <th scope="row" className="text-left font-semibold sm:py-2 sm:pr-3">
                        {monthLabel(m.month)}
                        {m.source !== "approved" ? <span className="ml-2 text-xs font-normal text-ink-500 sm:ml-0 sm:block">{m.source === "captured" ? "First captured" : "Estimate"}</span> : null}
                      </th>
                      <td className="flex flex-wrap justify-between gap-1 sm:table-cell sm:pl-3">
                        <span aria-hidden className="sm:hidden">Actual</span>{formatMoney(m.actual)}
                      </td>
                      <ComparisonCell label="Original budget" actual={m.actual} limit={m.original} />
                      <ComparisonCell label="Latest budget" actual={m.actual} limit={m.revised} />
                    </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

function ComparisonCell({ label, limit, actual }: { label: string; limit: number | null; actual: number }) {
  const difference = limit === null ? null : Math.round((actual - limit) * 100) / 100;
  return (
    <td className="flex flex-wrap items-baseline justify-between gap-1 sm:table-cell sm:py-2 sm:pl-3">
      <span aria-hidden className="sm:hidden">{label}</span>
      <span>
        {limit === null ? "Unknown" : formatMoney(limit)}
        {difference !== null ? (
          <span className={`block text-xs ${difference > 0 ? "font-semibold text-tone-danger" : "text-ink-500"}`}>
            {difference === 0 ? "On budget" : `${formatMoney(Math.abs(difference))} ${difference > 0 ? "over" : "under"}`}
          </span>
        ) : null}
      </span>
    </td>
  );
}
