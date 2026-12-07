import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowRight } from "lucide-react";
import { useBusinessProfiles } from "../context/BusinessProfileContext";
import { cachedApiGet, peekCachedApiData } from "../lib/serverStateApi";
import { getErrorMessage } from "../lib/errors";
import { InsightsTabs } from "../components/AppShell";
import { Button, ButtonLink } from "../components/Button";
import { EmptyState } from "../components/EmptyState";
import { Field, SelectInput } from "../components/Field";
import { ReportingPeriodScope, useReportingPeriod } from "../context/ReportingPeriodContext";
import { monthLabel } from "../lib/reportingPeriod";
import { Callout, PageHead, Panel } from "../components/ui";
import { formatMoney } from "../components/Money";
import { progressPercentText, roundMoneyToCentavos } from "../lib/money";
import { SkeletonPanel } from "../components/Skeleton";
import type {
  MonthlyExpenseBasis,
  RecoveryMonthEndReview as RecoveryMonthEndReviewData,
} from "../lib/types";

/**
 * Plan §10.9/§11 Phase 7 — a read-only, deterministic recap of one
 * already-ended month. This page NEVER offers a way to apply
 * `suggestedQuestionsForNextMonth` to the business profile's settings — the
 * only call to action here is a plain link to the existing edit form, where
 * the owner makes their own manual change if they choose. See
 * `computeMonthEndReview` in insights.service.ts for the safety rationale;
 * do not add an "apply this suggestion" control to this page.
 */

/** "YYYY-MM" for the calendar month immediately before the current one —
 * the month an owner most likely wants to review right after it closes. */
function lastMonthKey(): string {
  const now = new Date();
  const d = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function currentMonthKey(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

const formatMonthLabel = monthLabel;

function formatDayLabel(dateKey: string): string {
  // UTC-midnight-encoded date-only string, like every other date in this app.
  return new Date(`${dateKey}T00:00:00.000Z`).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

/** "₱X surplus" or "₱X shortfall" — never a negative-looking peso figure. */
function surplusOrShortfallText(amount: number): string {
  const label = roundMoneyToCentavos(amount) < 0 ? "shortfall" : "surplus";
  return `${formatMoney(Math.abs(amount))} ${label}`;
}

function monthlyExpenseBasisProvenance(basis: MonthlyExpenseBasis): string {
  if (basis.source === "previous_complete_month") {
    const recordLabel = basis.eligibleRecordCount === 1 ? "record" : "records";
    return basis.sourceMonth
      ? `Using ${basis.eligibleRecordCount} eligible expense ${recordLabel} from ${formatMonthLabel(basis.sourceMonth)}.`
      : `Using ${basis.eligibleRecordCount} eligible expense ${recordLabel} from the latest month confirmed complete.`;
  }
  return "Using your starting estimate until you confirm a complete past month of expense records.";
}

export function RecoveryMonthEndReviewPage() {
  return (
    <ReportingPeriodScope>
      <MonthEndReview />
    </ReportingPeriodScope>
  );
}

function MonthEndReview() {
  const { selected } = useBusinessProfiles();
  /*
   * The same month list as the period filter: months this business has
   * records in. Only ENDED ones are offered, newest first, because a review
   * is of a closed month. With none (or no answer), last month is offered on
   * its own, which is what this page always defaulted to.
   */
  const { months, monthsState } = useReportingPeriod();
  const thisMonth = currentMonthKey();
  const endedMonths = months.filter((key) => key < thisMonth);
  const options = endedMonths.length > 0 ? endedMonths : [lastMonthKey()];
  const [chosen, setChosen] = useState<string | null>(null);
  const month = chosen && options.includes(chosen) ? chosen : options[0]!;
  const monthsReady = monthsState !== "loading";
  const [data, setData] = useState<RecoveryMonthEndReviewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const requestId = useRef(0);

  async function load() {
    /*
     * No business — an owner who chose "Skip for now". Settles rather than
     * bails: `loading` starts true, so returning silently left two skeleton
     * panels on screen with nothing ever coming to replace them.
     */
    if (!selected) {
      setData(null);
      setError(null);
      setLoading(false);
      return;
    }
    if (!monthsReady) return;
    const thisRequestId = ++requestId.current;
    // Through the shared read cache, tagged like the Recovery Target page so a
    // ledger or business change clears it: a return visit shows the recap at once.
    const url = "/insights/recovery/month-end-review";
    const params = { businessProfileId: selected.id, month };
    const scope = { businessProfileId: selected.id, period: { kind: "month", month }, tags: ["recovery", "financial"] };
    const cached = peekCachedApiData<RecoveryMonthEndReviewData>(url, { params }, scope);
    if (cached) setData(cached.data);
    setLoading(!cached);
    setError(null);
    try {
      const { data } = await cachedApiGet<RecoveryMonthEndReviewData>(url, { params }, scope);
      if (thisRequestId !== requestId.current) return;
      setData(data);
    } catch (err) {
      if (thisRequestId !== requestId.current) return;
      setError(getErrorMessage(err));
    } finally {
      if (thisRequestId === requestId.current) setLoading(false);
    }
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.id, month, monthsReady]);

  /*
   * No `if (!selected) return <NoBusinessProfile />` any more — this page only
   * READS a month that has already ended. With no business it keeps its month
   * picker and shows the empty state below, which also narrows `selected` for
   * the profile-scoped link further down.
   */

  return (
    <div>
      <PageHead
        eyebrow="Insights"
        title="Month-end review"
        subtitle="Recap of an ended month. Nothing is changed automatically."
        actions={
          // In the header rather than in a card of its own: it is the page's
          // one control, and a full-width card for a single select pushed
          // the review itself down the screen.
          <div className="w-56">
            <Field label="Month to review" htmlFor="month-end-review-month">
              <SelectInput
                id="month-end-review-month"
                value={month}
                onChange={(e) => setChosen(e.target.value)}
              >
                {options.map((key) => (
                  <option key={key} value={key}>
                    {formatMonthLabel(key)}
                  </option>
                ))}
              </SelectInput>
            </Field>
          </div>
        }
      />

      <InsightsTabs />

      {error ? (
        <Callout tone="warn">
          <b className="font-semibold">Review couldn’t load.</b> {error}
          <div className="mt-2">
            <Button type="button" variant="secondary" size="sm" onClick={load}>
              Retry
            </Button>
          </div>
        </Callout>
      ) : null}

      {loading ? (
        <div className="space-y-4">
          <SkeletonPanel lines={3} />
          <SkeletonPanel lines={3} />
        </div>
      ) : !selected ? (
        <EmptyState
          title="No month to review yet"
          icon="◔"
          action={
            <ButtonLink to="/onboarding" variant="primary">
              Finish business setup
            </ButtonLink>
          }
        />
      ) : data?.status === "not_yet_reviewable" ? (
        <Callout tone="info">
          <b className="font-semibold">{formatMonthLabel(data.month)} hasn’t ended yet.</b> Its review is
          ready once the month closes.
        </Callout>
      ) : data?.status === "reviewable" ? (
        <div className="space-y-5">
          <Panel
            title={formatMonthLabel(data.month)}
            eyebrow="Month-end review"
            bodyClassName={data.monthlyExpenseBasis ? "grid gap-4 md:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)] md:gap-8" : ""}
          >
            <div>
              <p className="text-sm text-ink-700">
                Covered{" "}
                <span className="figure font-semibold">{progressPercentText(data.coveragePercent)}%</span> of monthly
                costs:{" "}
                <span className="figure font-semibold">{surplusOrShortfallText(data.surplusOrShortfall)}</span>.
              </p>
              <div aria-hidden className="mt-3 h-2 w-full overflow-hidden rounded-full bg-paper-200">
                <div
                  className={`h-full rounded-full ${data.coveragePercent >= 100 ? "bg-tone-brand" : "bg-tone-danger"}`}
                  style={{ width: `${Math.max(0, Math.min(100, data.coveragePercent))}%` }}
                />
              </div>
            </div>
            {data.monthlyExpenseBasis ? (
              <div className="border-t border-paper-200 pt-4 md:border-l md:border-t-0 md:pl-8 md:pt-0">
                <p className="text-xs font-semibold text-ink-500">Monthly expenses</p>
                <p className="figure mt-1 text-lg font-semibold text-ink-900">
                  {formatMoney(data.monthlyExpenseBasis.amount)}
                </p>
                <p className="mt-1 text-xs leading-relaxed text-ink-500">
                  {monthlyExpenseBasisProvenance(data.monthlyExpenseBasis)}
                </p>
              </div>
            ) : null}
          </Panel>

          {/* Three short facts about the month, side by side from lg up so
              each one isn't a full-width card holding a single line. */}
          <div className="grid gap-5 lg:grid-cols-3">
            <Panel title="Strongest and weakest open days" className="min-w-0">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <div className="eyebrow mb-0.5">Strongest</div>
                  {data.strongestOpenDay ? (
                    <p className="text-sm text-ink-900">
                      <span className="font-semibold">{formatDayLabel(data.strongestOpenDay.date)}</span>{" "}
                      · <span className="figure">{formatMoney(data.strongestOpenDay.sales)}</span>
                    </p>
                  ) : (
                    <p className="text-sm text-ink-500">No open days recorded that month.</p>
                  )}
                </div>
                <div>
                  <div className="eyebrow mb-0.5">Weakest</div>
                  {data.weakestOpenDay ? (
                    <p className="text-sm text-ink-900">
                      <span className="font-semibold">{formatDayLabel(data.weakestOpenDay.date)}</span>{" "}
                      · <span className="figure">{formatMoney(data.weakestOpenDay.sales)}</span>
                    </p>
                  ) : (
                    <p className="text-sm text-ink-500">No open days recorded that month.</p>
                  )}
                </div>
              </div>
            </Panel>

            <Panel title="Missing or provisional days" className="min-w-0">
              <p className="text-sm text-ink-700">
                <span className="figure font-semibold">{data.missingOrProvisionalDayCount}</span> of{" "}
                <span className="figure font-semibold">{data.openDayCount}</span> open days had missing or
                unreviewed sales.
              </p>
            </Panel>

            <Panel title="Original vs. final adjusted daily target" className="min-w-0">
              <dl className="grid grid-cols-2 gap-4">
                <div>
                  <dt className="text-xs font-semibold uppercase tracking-[0.04em] text-ink-500">
                    Original daily target
                  </dt>
                  <dd className="figure mt-0.5 text-lg font-semibold text-ink-900">
                    {formatMoney(data.originalDailyTarget)}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs font-semibold uppercase tracking-[0.04em] text-ink-500">
                    Final adjusted daily target
                  </dt>
                  {data.finalAdjustedDailyTarget !== null ? (
                    <dd className="figure mt-0.5 text-lg font-semibold text-ink-900">
                      {formatMoney(data.finalAdjustedDailyTarget)}
                    </dd>
                  ) : (
                    <dd className="mt-0.5 text-sm text-ink-500">
                      Not available: the last day of the month was closed.
                    </dd>
                  )}
                </div>
              </dl>
            </Panel>
          </div>

          {data.baselineAppearsOffFromPattern ? (
            <Callout tone="info">
              Expected monthly expenses may not match this month’s sales pattern. Your settings are unchanged.
            </Callout>
          ) : null}

          <Panel title="Questions to consider for next month">
            {data.suggestedQuestionsForNextMonth.length > 0 ? (
              <ol className="list-decimal space-y-2 pl-5 text-sm text-ink-700">
                {data.suggestedQuestionsForNextMonth.map((question, i) => (
                  <li key={i}>{question}</li>
                ))}
              </ol>
            ) : (
              <p className="text-sm text-ink-500">None this month.</p>
            )}
            <p className="mt-3 text-xs text-ink-500">
              Nothing here changes your settings.{" "}
              <Link
                to={`/business-profiles/${selected.id}/edit`}
                className="tap-inline inline-flex items-center gap-1.5 link"
              >
                Edit business profile
                <ArrowRight aria-hidden className="size-3.5" />
              </Link>
            </p>
          </Panel>
        </div>
      ) : null}
    </div>
  );
}
