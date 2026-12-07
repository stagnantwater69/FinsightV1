import { Link } from "react-router-dom";
import { Money } from "../components/Money";
import type { FinancialPosition } from "./types";

/**
 * The words inside every (i) guide, kept in one file so they can be read and
 * checked together. Each sentence that states how a figure is made was checked
 * against the code that makes it; change both together.
 */

/**
 * Net on the Dashboard: Dashboard.tsx subtracts summary.overview.totalExpenses
 * from totalSalesReference. dashboard.service.ts sums every sale in the period
 * but only COUNTED_EXPENSE expenses (reviewed, not a duplicate, final source).
 */
export function NetGuide({ sales, expenses, net }: { sales: number; expenses: number; net: number }) {
  return (
    <>
      <p>Sales recorded in this period minus the confirmed expenses in the same period.</p>
      <p className="figure rounded-lg bg-paper-100 px-3 py-2 text-ink-800">
        <Money value={sales} /> − <Money value={expenses} /> = <Money value={net} />
      </p>
      <p>
        Expenses marked Check or Repeat? are left out until you confirm them. Net isn&rsquo;t the cash you have;
        that&rsquo;s Available funds, which starts from your opening balance.
      </p>
    </>
  );
}

/** The Records Status column: recordStatus() in Records.tsx, COUNTED in financialPosition.service.ts. */
export function RecordStatusGuide() {
  return (
    <dl className="space-y-2">
      <div>
        <dt className="font-semibold text-ink-800">Confirmed</dt>
        <dd>Checked and counted in your totals.</dd>
      </div>
      <div>
        <dt className="font-semibold text-ink-800">Check</dt>
        <dd>Waiting for you to confirm it. An expense here isn&rsquo;t in your totals yet. Click it to see why.</dd>
      </div>
      <div>
        <dt className="font-semibold text-ink-800">Repeat?</dt>
        <dd>
          Another record has the same date and amount, and the same vendor or description. Click it to compare and
          keep the right one.
        </dd>
      </div>
    </dl>
  );
}

/**
 * Needs review: FLAGGED_EXPENSE_WHERE (expenseRecord.service.ts) and its sales
 * twin. Confirming clears both the check and the large-expense flag
 * (FlaggedRecords.tsx).
 */
export function ReviewChecksGuide() {
  return (
    <>
      <p>Each time you add, import or scan a record, FinSight checks it. It lands here when:</p>
      <ul className="list-disc space-y-1 pl-5">
        <li>it may repeat another record (same date and amount, same vendor or description);</li>
        <li>
          it&rsquo;s at or above your large-expense threshold. It still counts; it&rsquo;s here so you notice it;
        </li>
        <li>it&rsquo;s marked Check, waiting for you to confirm it.</li>
      </ul>
      <p>
        The spending checks from Expense insight (unusual amounts, missed recurring bills and the like) show here too,
        each with its reasons.
      </p>
      <p>
        A flag means &ldquo;worth a look&rdquo;, not &ldquo;wrong&rdquo;, and FinSight won&rsquo;t catch everything.
        Confirm a record to clear it, or edit or delete it if it&rsquo;s wrong.
      </p>
      <p>
        <Link to="/business-profiles" className="tap-inline link-action">
          Change the large-expense threshold
        </Link>
      </p>
    </>
  );
}

/**
 * Expense insight and Findings: the detectors in backend/src/services/
 * anomalyDetection (amountOutlier, nearDuplicate, velocity, trend,
 * behavioralNovelty, isolationForest, recurring). Each finding card carries
 * its own reasons; this is the overview.
 */
export function SpendingChecksGuide() {
  return (
    <>
      <p>After you add or import expenses, FinSight compares them with your own history and raises a finding when:</p>
      <ul className="list-disc space-y-1 pl-5">
        <li>an amount is far from what that category usually costs;</li>
        <li>an expense looks very like another one recorded close by;</li>
        <li>there are more transactions than usual in a short time;</li>
        <li>a category&rsquo;s spending is rising or falling;</li>
        <li>an expense is unlike your usual ones, such as a new vendor or an odd day;</li>
        <li>a watched recurring bill is due soon, missing, early, or a different amount.</li>
      </ul>
      <p>
        Each finding lists its reasons. It&rsquo;s a prompt to look, not a verdict. Your answer (&ldquo;this was
        unusual&rdquo; or &ldquo;this is normal for my business&rdquo;) closes it.
      </p>
    </>
  );
}

/**
 * Unusual expenses: scanUnusualExpenses / isUnusualExpense (analysis.service.ts).
 * Leave-one-out against the category's last 365 days (up to 1,000 records);
 * z-score above 2 OR outside the 1.5x IQR fence, AND at least 15% from the
 * mean; categories with fewer than 8 records are skipped.
 */
export function UnusualExpensesGuide() {
  return (
    <>
      <p>
        FinSight compares each expense with the other expenses in the same category over the past year.
        &ldquo;Usual&rdquo; is their average.
      </p>
      <p>
        An expense is listed when it sits far outside that category&rsquo;s normal range and is at least 15% away
        from the usual amount. A category needs at least 8 expenses before it&rsquo;s checked.
      </p>
      <p>Unusual doesn&rsquo;t mean wrong. A one-off purchase can be perfectly fine.</p>
    </>
  );
}

/**
 * Recurring suggestions: inferRecurringPattern (recurring.service.ts). Same
 * category + vendor + description, last 730 days, at least 3, median gap of
 * 5-9 / 25-35 / 80-100 days, median amount. Watched schedules raise due-soon
 * (DUE_SOON_LEAD_DAYS = 3), missing, amount-changed and early findings.
 */
export function RecurringExpensesGuide() {
  return (
    <>
      <p>
        FinSight looks for the same expense (same category, vendor and description) at least 3 times in the last two
        years, about weekly, monthly or quarterly, at similar amounts. The amount shown is the typical one.
      </p>
      <p>
        Choose <span className="font-semibold text-ink-800">Watch this</span> and FinSight tells you 3 days before
        it&rsquo;s due, and if it&rsquo;s missed, comes early or the amount changes.
        <span className="font-semibold text-ink-800"> Not recurring</span> stops the suggestion.
      </p>
    </>
  );
}

/**
 * Starting monthly expense estimate: the recovery basis (insights.service.ts
 * monthly expense basis) and largeExpenseThresholdFor (expenseRecord.service.ts).
 */
export function MonthlyEstimateGuide() {
  return (
    <>
      <p>Your best guess at a normal month&rsquo;s rent, stock, wages and bills. FinSight uses it for two things:</p>
      <ul className="list-disc space-y-1 pl-5">
        <li>your monthly expenses and sales target, until you mark a past month of expenses complete;</li>
        <li>the large-expense amount, which is saved as a share of this estimate.</li>
      </ul>
      <p>
        After you mark a past month complete, monthly expenses come from that month&rsquo;s confirmed expenses
        instead.
      </p>
    </>
  );
}

/**
 * Large-expense threshold: isLargeExpense / largeExpenseThresholdFor
 * (expenseRecord.service.ts); stored as a percent (lib/largeExpenseThreshold.ts);
 * recheckLargeExpenseFlags (businessProfile.service.ts) only ever clears flags.
 */
export function LargeExpenseThresholdGuide() {
  return (
    <>
      <p>
        Any single expense at or above this amount is flagged in Needs review so you notice it. It still counts in
        your totals.
      </p>
      <p>
        It&rsquo;s saved as a share of your monthly estimate, so it grows when you update the estimate. Raising it
        clears flags on past expenses that are now under it; lowering it applies to new expenses only.
      </p>
    </>
  );
}

/**
 * Recovery target: loadRecoveryTargets / the recovery period view
 * (insights.service.ts). target = monthly expense basis; remaining =
 * max(0, target - all sales this month), spread over the open days left;
 * provisional sales count but raise a warning.
 */
export function RecoveryTargetGuide() {
  return (
    <>
      <p>The sales you need this month to cover your monthly expenses.</p>
      <p>
        The target is your monthly expenses: last month&rsquo;s confirmed expenses if you marked it complete, otherwise
        your starting estimate.
      </p>
      <p>
        What&rsquo;s left (target minus sales so far) is spread over the open days remaining in your schedule, so
        the daily target moves as you record sales. Sales you haven&rsquo;t confirmed yet count here, with a note.
      </p>
    </>
  );
}

/**
 * Spending impact: simulateSpendingImpact + impactBand (insights.service.ts,
 * analysis.service.ts). High above thresholdPercent, Noticeable from 40% of
 * it, Low below; thresholdPercent is the profile's largeExpenseThresholdPercent.
 */
export function SpendingImpactGuide({ thresholdPercent }: { thresholdPercent: number }) {
  const noticeable = Number((thresholdPercent * 0.4).toFixed(1));
  return (
    <>
      <p>The planned amount as a share of your Available funds.</p>
      <ul className="list-disc space-y-1 pl-5">
        <li>Low: under {noticeable}%</li>
        <li>
          Noticeable: {noticeable}% to {thresholdPercent}%
        </li>
        <li>High: over {thresholdPercent}%</li>
      </ul>
      <p>
        {thresholdPercent}% is your large-expense percentage, applied to your funds instead of your monthly estimate.
        This is a what-if; nothing is saved.
      </p>
    </>
  );
}

/**
 * Recorded financial position (FinancialPositionPanel), as the owner's own sum.
 * Funds: calculateAvailableFundsForOwnedBusiness = baseline + counted sales -
 * counted expenses since the baseline date. Monthly expenses:
 * resolveMonthlyExpenseBasisForOwnedBusiness (financialPosition.service.ts) -
 * the previous month's counted expenses if marked complete, else the owner estimate.
 */
export function FinancialPositionGuide({ position }: { position: FinancialPosition }) {
  const funds = position.availableFunds;
  const basis = position.monthlyExpenseBasis;
  const noEstimate = basis.source === "owner_estimate" && position.ownerEstimate.amount === null;
  const marked = basis.source === "previous_complete_month";
  const lastMonth = shortMonth(position.previousMonth.month);
  const costsFrom = marked && basis.sourceMonth ? `${shortMonth(basis.sourceMonth)} (marked complete)` : "Your starting estimate";
  return (
    <>
      <p className="text-xs text-ink-500">From your records, not your bank.</p>

      <div className="rounded-xl bg-paper-100 p-3">
        <p className="text-xs font-semibold text-ink-700">Available funds</p>
        <dl className="figure mt-2 space-y-1 text-sm">
          <SumRow label={`Opening balance · ${shortDate(funds.baselineDate)}`} value={funds.baselineAmount} />
          <SumRow sign="+" label={`Sales · ${funds.confirmedSalesRecordCount} reviewed`} value={funds.confirmedSalesAdded} />
          <SumRow sign="−" label={`Expenses · ${funds.confirmedExpenseRecordCount} reviewed`} value={funds.confirmedExpensesDeducted} />
          <div className="border-t border-paper-300 pt-1">
            <SumRow sign="=" label="Available funds" value={funds.calculatedAmount} strong />
          </div>
        </dl>
        <p className="mt-2 text-xs text-ink-600">Unreviewed records not counted.</p>
      </div>

      <div className="rounded-xl bg-paper-100 p-3">
        <p className="text-xs font-semibold text-ink-700">Monthly expenses</p>
        <p className="mt-2 text-sm text-ink-700">Is {lastMonth} marked complete?</p>
        <ul className="mt-1 space-y-1 text-sm">
          <ChoiceRow active={marked} answer="Yes" result={`${lastMonth}'s confirmed expenses`} />
          <ChoiceRow active={!marked} answer="No" result="Your starting estimate" />
        </ul>
        <dl className="figure mt-2 border-t border-paper-300 pt-1 text-sm">
          {noEstimate ? (
            <div className="flex justify-between gap-3">
              <dt className="text-ink-600">Starting estimate</dt>
              <dd className="font-semibold text-ink-900">Not set</dd>
            </div>
          ) : (
            <SumRow sign="=" label={costsFrom} value={basis.amount} strong />
          )}
        </dl>
        <p className="mt-2 text-xs text-ink-600">Sets your Recovery target.</p>
      </div>

      <div>
        <p className="text-xs font-semibold text-ink-700">To mark a month complete</p>
        <ol className="mt-1 list-decimal space-y-0.5 pl-5 text-sm">
          <li>Enter every expense for the month.</li>
          <li>Review any that need it.</li>
          <li>Press <span className="font-semibold">Mark complete</span> on this card.</li>
        </ol>
        <p className="mt-1 text-xs text-ink-600">Only last month counts, so mark each month as it ends.</p>
      </div>

      <div>
        <p className="text-xs font-semibold text-ink-700">Starting estimate</p>
        <p className="mt-1 text-sm">
          {position.ownerEstimate.sourceMonth
            ? `From ${shortMonth(position.ownerEstimate.sourceMonth)}'s confirmed expenses.`
            : noEstimate
              ? "Not set. Type one in your business settings."
              : "The amount you typed in your business settings."}
        </p>
      </div>
    </>
  );
}

/**
 * The (i) beside Mark complete / Remove mark (FinancialPositionPanel). Same
 * rule as FinancialPositionGuide: a mark on the previous month swaps the
 * starting estimate for that month's counted expenses, for this month only.
 */
export function MarkMonthGuide({ position, marked }: { position: FinancialPosition; marked: boolean }) {
  const basis = position.monthlyExpenseBasis;
  const last = position.previousMonth;
  const lastMonth = shortMonth(last.month);
  const estimate = position.ownerEstimate.amount;
  const records = `${last.recordCount} ${last.recordCount === 1 ? "record" : "records"}`;
  return marked ? (
    <>
      <div className="rounded-xl bg-paper-100 p-3">
        <p className="text-xs font-semibold text-ink-700">Monthly expenses now</p>
        <dl className="figure mt-2 text-sm">
          <SumRow sign="=" label={`${lastMonth}'s confirmed expenses`} value={basis.amount} strong />
        </dl>
        <p className="mt-2 text-xs text-ink-600">For this month only.</p>
      </div>
      <div>
        <p className="text-xs font-semibold text-ink-700">If you remove the mark</p>
        <dl className="figure mt-1 text-sm">
          {estimate === null ? (
            <div className="flex justify-between gap-3">
              <dt className="text-ink-600">Starting estimate</dt>
              <dd className="font-semibold text-ink-900">Not set</dd>
            </div>
          ) : (
            <SumRow label="Starting estimate" value={estimate} />
          )}
        </dl>
      </div>
      <p className="text-xs text-ink-600">Next month, mark this month complete the same way.</p>
    </>
  ) : (
    <>
      <div className="rounded-xl bg-paper-100 p-3">
        <p className="text-xs font-semibold text-ink-700">Monthly expenses</p>
        <dl className="figure mt-2 space-y-1 text-sm">
          {estimate === null && basis.source === "owner_estimate" ? (
            <div className="grid grid-cols-[1rem_minmax(0,1fr)_auto] items-baseline gap-x-2">
              <span aria-hidden />
              <dt className="text-ink-600">Now</dt>
              <dd className="text-right text-ink-800">Not set</dd>
            </div>
          ) : (
            <SumRow label="Now" value={basis.amount} />
          )}
          <div className="border-t border-paper-300 pt-1">
            <SumRow sign="=" label={`After marking · ${lastMonth}, ${records}`} value={last.recordedAmount} strong />
          </div>
        </dl>
      </div>
      <div>
        <p className="text-xs font-semibold text-ink-700">Before you mark it</p>
        <ol className="mt-1 list-decimal space-y-0.5 pl-5 text-sm">
          <li>Enter every {lastMonth} expense.</li>
          <li>Review any that need it.</li>
        </ol>
      </div>
      <p className="text-xs text-ink-600">Counts for this month only, so mark each month as it ends.</p>
    </>
  );
}

function ChoiceRow({ active, answer, result }: { active: boolean; answer: string; result: string }) {
  return (
    <li className={`grid grid-cols-[2.25rem_1rem_minmax(0,1fr)] gap-x-1 ${active ? "font-semibold text-ink-900" : "text-ink-600"}`}>
      <span>{answer}</span>
      <span aria-hidden>→</span>
      <span>
        {result}
        {active ? <span className="sr-only"> (this month)</span> : null}
      </span>
    </li>
  );
}

function SumRow({ sign, label, value, strong = false }: { sign?: string; label: string; value: number; strong?: boolean }) {
  return (
    <div className="grid grid-cols-[1rem_minmax(0,1fr)_auto] items-baseline gap-x-2">
      <span aria-hidden className="text-ink-500">{sign}</span>
      <dt className={strong ? "font-semibold text-ink-900" : "text-ink-600"}>{label}</dt>
      <dd className={`text-right ${strong ? "font-semibold text-ink-900" : "text-ink-800"}`}>
        {sign === "−" ? <span className="sr-only">minus </span> : sign === "+" ? <span className="sr-only">plus </span> : null}
        <Money value={value} />
      </dd>
    </div>
  );
}

function shortMonth(key: string): string {
  return new Date(`${key.slice(0, 7)}-01T00:00:00Z`).toLocaleDateString(undefined, { month: "short", year: "numeric", timeZone: "UTC" });
}

function shortDate(key: string): string {
  return new Date(`${key.slice(0, 10)}T00:00:00Z`).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}
