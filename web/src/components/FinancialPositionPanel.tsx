import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { InfoTip } from "./InfoTip";
import { FinancialPositionGuide } from "../lib/figureGuides";
import { useBusinessProfiles } from "../context/BusinessProfileContext";
import { getErrorMessage } from "../lib/errors";
import { monthLabel } from "../lib/reportingPeriod";
import type { BusinessProfile, FinancialPosition } from "../lib/types";
import type { DashboardPosition, MonthlyForecast } from "../lib/monthlyCosts";
import { useDashboardExplanation } from "../lib/useDashboardExplanation";
import { useServerStateRefresh } from "../lib/useServerStateRefresh";
import { Button } from "./Button";
import { FormError } from "./Field";
import { formatMoney } from "./Money";
import { Card } from "./ui";

export function FinancialPositionDisclosure({ profile, initiallyOpen }: { profile: BusinessProfile; initiallyOpen: boolean }) {
  const [open, setOpen] = useState(initiallyOpen);
  const ref = useRef<HTMLDetailsElement>(null);

  useEffect(() => {
    if (initiallyOpen) ref.current?.scrollIntoView?.({ block: "start" });
  }, [initiallyOpen]);

  return (
    <details
      ref={ref}
      id="financial-position"
      open={open}
      className="mt-6 scroll-mt-6 border-y border-paper-200"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="disclosure">Review recorded financial position</summary>
      {open ? <FinancialPositionPanel profile={profile} /> : null}
    </details>
  );
}

function dateLabel(dateKey: string): string {
  return new Date(`${dateKey}T00:00:00.000Z`).toLocaleDateString(undefined, {
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
}

export function FinancialPositionPanel({ profile }: { profile: BusinessProfile }) {
  const { getFinancialPosition } = useBusinessProfiles();
  const [position, setPosition] = useState<DashboardPosition | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [loadVersion, setLoadVersion] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    void getFinancialPosition(profile.id, controller.signal)
      .then((next) => {
        if (controller.signal.aborted) return;
        setPosition(next);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(getErrorMessage(err));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
    // Financial invalidations below cover same-profile changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile.id, loadVersion]);

  useServerStateRefresh(
    [{
      resource: `/business-profiles/${profile.id}/financial-position`,
      businessProfileId: profile.id,
      tags: ["financial"],
    }],
    () => setLoadVersion((version) => version + 1),
  );
  if (loading && !position) {
    return (
      <Card className="p-5 shadow-none sm:p-7">
        <div className="skeleton h-5 w-44 rounded" aria-hidden />
        <div className="skeleton mt-5 h-16 rounded-xl" aria-hidden />
        <div className="skeleton mt-3 h-24 rounded-xl" aria-hidden />
        <span className="sr-only" role="status" aria-busy="true">
          Loading recorded financial position…
        </span>
      </Card>
    );
  }

  if (!position) {
    return (
      <Card className="p-5 shadow-none sm:p-7">
        <PanelHeading />
        <div className="mt-5">
          <FormError>{error ?? "Recorded financial position could not be loaded."}</FormError>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="mt-3"
            onClick={() => setLoadVersion((version) => version + 1)}
          >
            Try again
          </Button>
        </div>
      </Card>
    );
  }

  const funds = position.availableFunds;
  const last = position.previousMonth;
  const forecast = position.forecast;
  return (
    <Card className="p-5 shadow-none sm:p-7">
      <PanelHeading position={position} />

      <div className="mt-6 grid gap-6 lg:grid-cols-2 lg:gap-8">
        <section className="min-w-0">
          <h3 className="text-sm font-semibold text-ink-700">
            Recorded available funds
          </h3>
          <p className="figure mt-2 text-2xl font-semibold tracking-[-0.02em] text-ink-900 [overflow-wrap:anywhere] sm:text-3xl">
            {formatMoney(funds.calculatedAmount)}
          </p>
          <dl className="mt-4 max-w-sm space-y-2 text-sm">
            <CalculationRow label="Opening balance" amount={funds.baselineAmount} />
            {funds.ownerFundsAdded && funds.ownerFundsAdded > 0 ? (
              <CalculationRow label="Plus funds you added" amount={funds.ownerFundsAdded} />
            ) : null}
            <CalculationRow label="Plus reviewed sales" amount={funds.confirmedSalesAdded} />
            <CalculationRow label="Less reviewed expenses" amount={funds.confirmedExpensesDeducted} />
          </dl>
          <p className="mt-4 max-w-[70ch] text-xs leading-relaxed text-ink-500">
            Records dated {dateLabel(funds.baselineDate)} to {dateLabel(funds.asOfDate)}.
            Records waiting for review are not counted.
          </p>
        </section>

        <section className="min-w-0 border-t border-paper-200 pt-6 lg:border-l lg:border-t-0 lg:pl-8 lg:pt-0">
          {loading ? <p role="status">Updating estimate…</p> : error || !forecast ? (
            <p className="text-sm text-ink-600">The monthly estimate is unavailable right now.</p>
          ) : (
            <ExpenseForecast key={profile.id + forecast.version} businessProfileId={profile.id} forecast={forecast} />
          )}
          {last.missingBills.length > 0 ? (
            <ul className="mt-3 space-y-1 text-sm text-ink-600">
              {last.missingBills.map((bill) => (
                <li key={bill.label}>
                  No {bill.label} recorded in {monthLabel(last.month)}. You recorded it in each of the last{" "}
                  {bill.monthsRecorded} months.
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      </div>

      {error ? <div className="mt-3"><FormError>{error}</FormError></div> : null}
    </Card>
  );
}

function ExpenseForecast({ businessProfileId, forecast }: { businessProfileId: number; forecast: MonthlyForecast }) {
  const { status, amount, recorded, unpaid, remaining, months, version } = forecast;
  const period = monthLabel(forecast.asOf.slice(0, 7));
  const body = status === "ready" && version
    ? JSON.stringify({ businessProfileId, section: "forecast", evidence: { version } }) : null;
  const explanation = useDashboardExplanation(businessProfileId, body)?.detail;
  return (
    <>
      <h3 className="text-sm font-semibold text-ink-700">
        {amount === null ? `Reviewed expenses · ${period}` : `Estimated monthly expenses · ${period}`}
      </h3>
      <p className="figure mt-2 text-2xl font-semibold tracking-[-0.02em] text-ink-900 [overflow-wrap:anywhere] sm:text-3xl">
        {amount === null && recorded === 0 ? "No reviewed expenses yet" : formatMoney(amount ?? recorded)}
      </p>
      <dl className="mt-4 max-w-sm space-y-2 text-sm">
        {amount !== null && <CalculationRow label="Recorded this month" amount={recorded} />}
        {unpaid > 0 && <CalculationRow label="Scheduled bills still due" amount={unpaid} />}
        {remaining !== null && remaining > 0 && <CalculationRow label="Other spending expected" amount={remaining} />}
      </dl>
      <div className="mt-3 max-w-[60ch] space-y-2 text-sm leading-relaxed text-ink-600 [overflow-wrap:anywhere]">
        {status === "ready" && (
          <p>Based on {months} earlier months{forecast.usesPace ? " and your spending pace so far" : ""}.
            {forecast.driver && !explanation?.scenario && ` ${forecast.driver} makes up the largest part of other expected spending.`}</p>
        )}
        {status === "history" && <p>FinSight needs more history to estimate the full month. It looks for spending across at least two earlier months.</p>}
        {status === "sparse" && <p>There are gaps in this month’s records. The estimate will update as you add expenses.</p>}
        {status === "review" && (
          <p>{forecast.pending} {forecast.pending === 1 ? "expense needs" : "expenses need"} review before the estimate can update.{" "}
            <Link to="/records/flagged" className="tap-inline font-semibold link-action">Review expenses</Link></p>
        )}
        {status === "bills" && <p>A scheduled payment needs checking. Review the payment dates before relying on a monthly total.</p>}
        {status === "month_end" && <p>It’s the last day of the month. No further everyday spending is projected.</p>}
        {forecast.nextBill && <p>Next bill to check · {forecast.nextBill}</p>}
        {!forecast.billsIncluded && <p className="text-xs">Scheduled bills aren’t checked separately.</p>}
        <div aria-live="polite">
          {explanation ? <p><span className="font-semibold text-ink-800">Fin’s AI analysis</span>{" "}
            {explanation.finding} {explanation.scenario} {explanation.check}</p> : forecast.concentrated ? (
              <p>One entry accounts for over a third of this month’s spending. FinSight hasn’t treated it as a daily purchase.</p>
            ) : null}
        </div>
      </div>
    </>
  );
}

function PanelHeading({ position }: { position?: FinancialPosition }) {
  return (
    <div className="min-w-0">
      <div className="flex items-center gap-2">
        <h2 className="font-display text-lg font-semibold text-ink-900">
          Recorded financial position
        </h2>
        {position ? (
          <InfoTip title="How these figures are worked out" label="How the recorded financial position is worked out">
            <FinancialPositionGuide position={position} />
          </InfoTip>
        ) : null}
      </div>
      <p className="mt-1 max-w-[70ch] text-sm leading-relaxed text-ink-500">
        Available funds use reviewed records. The estimate updates separately.
      </p>
    </div>
  );
}

function CalculationRow({ label, amount }: { label: string; amount: number }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,auto)] items-baseline gap-4">
      <dt className="text-ink-500">{label}</dt>
      <dd className="figure text-right font-medium text-ink-700 [overflow-wrap:anywhere]">
        {formatMoney(amount)}
      </dd>
    </div>
  );
}
