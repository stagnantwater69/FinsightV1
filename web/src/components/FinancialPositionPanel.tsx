import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { InfoTip } from "./InfoTip";
import { FinancialPositionGuide, MarkMonthGuide } from "../lib/figureGuides";
import { useBusinessProfiles } from "../context/BusinessProfileContext";
import { getErrorMessage } from "../lib/errors";
import { monthLabel } from "../lib/reportingPeriod";
import type { BusinessProfile, CompletenessOptions, FinancialPosition } from "../lib/types";
import { monthlyCostsSource } from "../lib/monthlyCosts";
import { useServerStateRefresh } from "../lib/useServerStateRefresh";
import { Button } from "./Button";
import { Checkbox, FormError } from "./Field";
import { formatMoney } from "./Money";
import { useToast } from "./Toast";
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
  const {
    getFinancialPosition,
    setExpenseRecordsCompleteThroughMonth,
  } = useBusinessProfiles();
  const toast = useToast();
  const [position, setPosition] = useState<FinancialPosition | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadVersion, setLoadVersion] = useState(0);
  const localCompletenessWrite = useRef(false);
  const [noExpenses, setNoExpenses] = useState(false);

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
    (_signal, target) => {
      const profileOnlyInvalidation =
        target.tags?.length === 1 && target.tags[0] === "financial";
      if (localCompletenessWrite.current && profileOnlyInvalidation) return;
      setLoadVersion((version) => version + 1);
    },
  );

  async function save(write: () => Promise<FinancialPosition>, done: string) {
    setSaving(true);
    setError(null);
    localCompletenessWrite.current = true;
    try {
      setPosition(await write());
      toast(done);
      return true;
    } catch (err) {
      setError(getErrorMessage(err));
      // A refusal usually means the month changed underneath the panel; show the current facts.
      setLoadVersion((version) => version + 1);
      return false;
    } finally {
      setSaving(false);
      queueMicrotask(() => {
        localCompletenessWrite.current = false;
      });
    }
  }

  const markComplete = (month: string | null, options: CompletenessOptions, done: string) =>
    save(() => setExpenseRecordsCompleteThroughMonth(profile.id, month, options), done);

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
  const basis = position.monthlyExpenseBasis;
  const last = position.previousMonth;
  const lastLabel = monthLabel(last.month);
  const savedMonth = basis.recordsCompleteThroughMonth;
  // Only the month right before this one feeds Monthly expenses, so an older mark no longer counts.
  const lastMarked = savedMonth !== null && savedMonth >= last.month;
  const noEstimate = position.ownerEstimate.amount === null;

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
          <h3 className="text-sm font-semibold text-ink-700">
            Monthly expenses
          </h3>
          <p className="figure mt-2 text-2xl font-semibold tracking-[-0.02em] text-ink-900 [overflow-wrap:anywhere] sm:text-3xl">
            {basis.source === "owner_estimate" && noEstimate ? "Not set yet" : formatMoney(basis.amount)}
          </p>
          <p className="mt-4 max-w-[60ch] text-sm leading-relaxed text-ink-600">
            {monthlyCostsSource(basis, noEstimate)}
          </p>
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
          {lastMarked ? (
            <div className="mt-5 flex items-center gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={saving}
                onClick={() => void markComplete(null, { replacing: savedMonth! }, "Mark removed. Monthly expenses use your starting estimate")}
              >
                {saving ? "Saving…" : "Remove mark"}
              </Button>
              <InfoTip title={`${lastLabel} is marked complete`} label={`About the ${lastLabel} mark`}>
                <MarkMonthGuide position={position} marked={lastMarked} />
              </InfoTip>
            </div>
          ) : (
            <>
              {last.awaitingReviewCount > 0 ? (
                <p className="mt-4 text-sm text-tone-accent">
                  {last.awaitingReviewCount} {lastLabel}{" "}
                  {last.awaitingReviewCount === 1 ? "expense needs" : "expenses need"} review first.{" "}
                  <Link to="/records/flagged" className="tap-inline font-semibold link-action">
                    Review now
                  </Link>
                </p>
              ) : last.recordCount === 0 ? (
                <div className="mt-4">
                  <Checkbox
                    label={`I had no expenses in ${lastLabel}`}
                    hint={`Only tick this if the month really had none. Monthly expenses would be ${formatMoney(0)}.`}
                    checked={noExpenses}
                    onChange={setNoExpenses}
                  />
                </div>
              ) : null}
              <div className="mt-5 flex items-center gap-2">
                <Button
                  type="button"
                  variant="brand"
                  size="sm"
                  disabled={saving || last.awaitingReviewCount > 0 || (last.recordCount === 0 && !noExpenses)}
                  onClick={() =>
                    void markComplete(
                      last.month,
                      last.recordCount === 0 ? { noExpensesConfirmed: true } : {},
                      `${lastLabel} marked complete`,
                    )
                  }
                >
                  {saving ? "Saving…" : `Mark ${lastLabel} complete`}
                </Button>
                <InfoTip title={`Is ${lastLabel} complete?`} label={`About marking ${lastLabel} complete`}>
                  <MarkMonthGuide position={position} marked={lastMarked} />
                </InfoTip>
              </div>
            </>
          )}
        </section>
      </div>

      {error ? <div className="mt-3"><FormError>{error}</FormError></div> : null}
    </Card>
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
        Your starting figures plus reviewed records.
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
