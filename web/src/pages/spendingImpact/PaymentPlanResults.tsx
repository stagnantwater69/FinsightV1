import { formatCalendarDate } from "../../lib/dates";
import { formatMoney } from "../../lib/money";
import type { InstallmentOption, InstallmentComparison } from "../../lib/spendingImpactPlans";

function TermRow({ option }: { option: InstallmentOption }) {
  const { term, firstShortfall, firstBelowReserve, monthlyPayment, lastPayment, interest, totalCost, lastDue, lowestFunds } = option;
  const warning = firstShortfall ?? firstBelowReserve;
  return (
    <li className="grid min-w-0 grid-cols-2 items-start gap-x-4 gap-y-2 px-3 py-4 text-sm [overflow-wrap:anywhere] sm:px-4 lg:grid-cols-[1fr_1.2fr_1fr_1.1fr_1.4fr] lg:items-center">
      <div>
        <h4 className="font-semibold text-ink-900">{term} {term === 1 ? "month" : "months"}</h4>
        <p className="text-xs text-ink-500">Ends {formatCalendarDate(lastDue)}</p>
      </div>
      <div className="text-right">
        <span className="figure text-lg font-bold text-tone-brand">{formatMoney(monthlyPayment)}</span>
        <span className="text-xs text-ink-600 lg:hidden"> / mo</span>
        {monthlyPayment !== lastPayment && <p className="text-xs text-ink-600">Last {formatMoney(lastPayment)}</p>}
      </div>
      <div className="figure text-ink-700 lg:text-right">
        <span className="block text-xs text-ink-500 lg:hidden">Interest</span>{formatMoney(interest)}
      </div>
      <div className="figure text-right font-semibold text-ink-900">
        <span className="block text-xs font-normal text-ink-500 lg:hidden">Total cost</span>{formatMoney(totalCost)}
      </div>
      <div className="col-span-2 flex flex-wrap justify-between gap-x-2 lg:col-span-1 lg:block lg:text-right">
        <span className="text-xs text-ink-500 lg:hidden">Lowest balance</span>
        <span className={`figure font-semibold ${firstShortfall ? "text-tone-danger" : firstBelowReserve ? "text-tone-accent" : "text-ink-800"}`}>{formatMoney(lowestFunds)}</span>
        {warning && <p className={`w-full text-xs ${firstShortfall ? "text-tone-danger" : "text-tone-accent"}`}>{firstShortfall ? "Shortfall" : "Below reserve"} on {formatCalendarDate(warning.date)}</p>}
      </div>
    </li>
  );
}

export function InstallmentResults({ comparison }: { comparison: InstallmentComparison }) {
  const options = comparison.installmentOptions;
  if (!options?.length) return <p role="alert">Installment estimates are unavailable. Try again in a moment.</p>;
  const first = options[0]!;
  return (
    <section aria-label="Installment estimates" className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-1">
        <h3 className="text-base font-bold text-ink-900">Monthly installments</h3>
        <p className="text-sm text-ink-700">First payment <strong>{formatCalendarDate(first.firstDue)}</strong></p>
      </div>
      <div className="overflow-hidden rounded-xl border border-paper-200">
        <div className="hidden grid-cols-[1fr_1.2fr_1fr_1.1fr_1.4fr] gap-4 bg-tint-brand px-4 py-3 text-right text-xs font-semibold text-tone-brand lg:grid">
          <span className="text-left">Term</span><span>Monthly payment</span><span>Interest</span><span>Total cost</span><span>Lowest balance</span>
        </div>
        <ul className="divide-y divide-paper-200">
          {options.map(option => <TermRow key={option.term} option={option} />)}
        </ul>
      </div>
      <p className="text-xs leading-relaxed text-ink-600">
        Lowest balance starts from {formatMoney(comparison.startingFunds)} and covers each term through its final month.
        {" "}{comparison.recurringBillsIncluded ? "Scheduled bills are included." : "Scheduled bills are excluded."}
        {" "}{comparison.weeklyInflow ? `Includes ${formatMoney(comparison.weeklyInflow)} each week.` : comparison.monthlyInflow ? `Includes ${formatMoney(comparison.monthlyInflow)} at month-end.` : "No future income assumed."}
      </p>
    </section>
  );
}
