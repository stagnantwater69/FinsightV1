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
        <li>its cost type is Undetermined. Edit the expense and choose Fixed or Variable to clear this flag.</li>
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

export function MonthlyEstimateGuide() {
  return (
    <>
      <p>Enter what you usually spend on rent, stock, wages and bills. FinSight uses a share of this amount to flag large expenses.</p>
      <p>Expense Insights estimates the current month separately from your reviewed records.</p>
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

export function FinancialPositionGuide({ position }: { position: FinancialPosition }) {
  const funds = position.availableFunds;
  return (
    <>
      <p className="text-xs text-ink-500">From your records, not your bank.</p>

      <div className="rounded-xl bg-paper-100 p-3">
        <p className="text-xs font-semibold text-ink-700">Available funds</p>
        <dl className="figure mt-2 space-y-1 text-sm">
          <SumRow label={`Opening balance · ${shortDate(funds.baselineDate)}`} value={funds.baselineAmount} />
          {funds.ownerFundsAdded && funds.ownerFundsAdded > 0 ? (
            <SumRow sign="+" label="Funds you added" value={funds.ownerFundsAdded} />
          ) : null}
          <SumRow sign="+" label={`Sales · ${funds.confirmedSalesRecordCount} reviewed`} value={funds.confirmedSalesAdded} />
          <SumRow sign="−" label={`Expenses · ${funds.confirmedExpenseRecordCount} reviewed`} value={funds.confirmedExpensesDeducted} />
          <div className="border-t border-paper-300 pt-1">
            <SumRow sign="=" label="Available funds" value={funds.calculatedAmount} strong />
          </div>
        </dl>
        <p className="mt-2 text-xs text-ink-600">Unreviewed records not counted.</p>
      </div>

      <div className="space-y-2 text-sm">
        <p className="font-semibold text-ink-800">Estimated monthly expenses</p>
        <p>FinSight adds reviewed expenses since the first of the month, unpaid scheduled bills when available, and likely spending for the rest of the month.</p>
        <p>It looks at the last three months for costs that repeat. It needs at least two months with reviewed expenses spread across the month.</p>
        <p>For frequent purchases, this month’s pace can lower the estimate. A single large purchase is never multiplied by the days left.</p>
        <p>Missing records can make the estimate too low. It doesn’t change available funds or your saved settings.</p>
      </div>
    </>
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

function shortDate(key: string): string {
  return new Date(`${key.slice(0, 10)}T00:00:00Z`).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}
