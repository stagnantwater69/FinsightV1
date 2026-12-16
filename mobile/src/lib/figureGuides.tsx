import { View } from "react-native";
import { T } from "../components/ui";
import { useTheme } from "../context/ThemeContext";
import { formatMoney } from "./money";
import { font, radius, space } from "../theme/tokens";
import type { FinancialPosition } from "./types";

/**
 * The words inside every (i) guide on mobile. Same statements as
 * web/src/lib/figureGuides.tsx, which names the backend code each one was
 * checked against; change the two together.
 */

function P({ children }: { children: string }) {
  return <T variant="body">{children}</T>;
}

function Points({ items }: { items: string[] }) {
  return (
    <View style={{ gap: space.xs }}>
      {items.map((item) => (
        <View key={item} style={{ flexDirection: "row", gap: space.sm }}>
          <T variant="body" accessibilityElementsHidden importantForAccessibility="no">
            •
          </T>
          <T variant="body" style={{ flex: 1 }}>
            {item}
          </T>
        </View>
      ))}
    </View>
  );
}

export function NetGuide({ sales, expenses, net }: { sales: number; expenses: number; net: number }) {
  const t = useTheme();
  return (
    <>
      <P>Sales recorded in this period minus the confirmed expenses in the same period.</P>
      <T variant="body" style={{ fontFamily: font.monoSemibold, color: t.textPrimary, fontVariant: ["tabular-nums"] }}>
        {`${formatMoney(sales)} − ${formatMoney(expenses)} = ${formatMoney(net, { signed: true })}`}
      </T>
      <P>
        Expenses marked Check or Repeat? are left out until you confirm them. Net isn&rsquo;t the cash you have;
        that&rsquo;s Available funds, which starts from your opening balance.
      </P>
    </>
  );
}

/** The Review tab: record statuses, the flags, and the spending checks. */
export function ReviewChecksGuide() {
  return (
    <>
      <P>Each time you add, import or scan a record, FinSight checks it. It shows up here when:</P>
      <Points
        items={[
          "it may repeat another record (same date and amount, same vendor or description). It's marked Repeat?;",
          "it's at or above your large-expense amount. It still counts; it's here so you notice it;",
          "it's marked Check, waiting for you to confirm it. A Check expense isn't in your totals yet.",
        ]}
      />
      <P>FinSight also compares your expenses with your own history and raises a finding when:</P>
      <Points
        items={[
          "an amount is far from what that category usually costs (at least 15% off, once the category has 8 expenses);",
          "an expense looks very like another one recorded close by;",
          "there are more transactions than usual in a short time;",
          "a category's spending is rising or falling;",
          "an expense is unlike your usual ones, such as a new vendor or an odd day;",
          "a watched recurring bill is due soon, missing, early, or a different amount.",
        ]}
      />
      <P>
        A flag means &ldquo;worth a look&rdquo;, not &ldquo;wrong&rdquo;, and FinSight won&rsquo;t catch everything.
        Each item says why it&rsquo;s here.
      </P>
    </>
  );
}

export function RecurringExpensesGuide() {
  return (
    <>
      <P>
        FinSight looks for the same expense (same category, vendor and description) at least 3 times in the last two
        years, about weekly, monthly or quarterly, at similar amounts. The amount shown is the typical one.
      </P>
      <P>
        Watch it and FinSight tells you 3 days before it&rsquo;s due, and if it&rsquo;s missed, comes early or the
        amount changes. Saying it&rsquo;s not recurring stops the suggestion.
      </P>
    </>
  );
}

export function MonthlyEstimateGuide() {
  return (
    <>
      <P>Your best guess at a normal month&rsquo;s rent, stock, wages and bills. FinSight uses it for two things:</P>
      <Points
        items={[
          "your monthly expenses and sales target, until you mark a past month of expenses complete;",
          "the large-expense amount, which is saved as a share of this estimate.",
        ]}
      />
      <P>
        After you mark a past month complete, monthly expenses come from that month&rsquo;s confirmed expenses
        instead.
      </P>
    </>
  );
}

export function LargeExpenseThresholdGuide() {
  return (
    <>
      <P>
        Any single expense at or above this amount is flagged for review so you notice it. It still counts in your
        totals.
      </P>
      <P>
        It&rsquo;s saved as a share of your monthly estimate, so it grows when you update the estimate. Raising it
        clears flags on past expenses that are now under it; lowering it applies to new expenses only.
      </P>
    </>
  );
}


/** Same sum as web FinancialPositionGuide; see there for the backend it mirrors. */
export function FinancialPositionGuide({ position }: { position: FinancialPosition }) {
  const t = useTheme();
  const funds = position.availableFunds;
  const basis = position.monthlyExpenseBasis;
  const noEstimate = basis.source === "owner_estimate" && position.ownerEstimate.amount === null;
  const marked = basis.source === "previous_complete_month";
  const lastMonth = shortMonth(position.previousMonth.month);
  const costsFrom = marked && basis.sourceMonth ? `${shortMonth(basis.sourceMonth)} (marked complete)` : "Your starting estimate";
  const box = { backgroundColor: t.surfaceMuted, borderRadius: radius.md, padding: space.md, gap: space.xs };
  return (
    <>
      <T variant="caption">From your records, not your bank.</T>
      <View style={box}>
        <T variant="label" style={{ color: t.textPrimary }}>Available funds</T>
        <SumRow label={`Opening balance · ${shortDate(funds.baselineDate)}`} value={funds.baselineAmount} />
        {funds.ownerFundsAdded && funds.ownerFundsAdded > 0 ? (
          <SumRow sign="+" label="Funds you added" value={funds.ownerFundsAdded} />
        ) : null}
        <SumRow sign="+" label={`Sales · ${funds.confirmedSalesRecordCount} reviewed`} value={funds.confirmedSalesAdded} />
        <SumRow sign="−" label={`Expenses · ${funds.confirmedExpenseRecordCount} reviewed`} value={funds.confirmedExpensesDeducted} />
        <View style={{ height: 1, backgroundColor: t.border }} />
        <SumRow sign="=" label="Available funds" value={funds.calculatedAmount} strong />
        <T variant="caption">Unreviewed records not counted.</T>
      </View>
      <View style={box}>
        <T variant="label" style={{ color: t.textPrimary }}>Monthly expenses</T>
        <T variant="body">{`Is ${lastMonth} marked complete?`}</T>
        <ChoiceRow active={marked} answer="Yes" result={`${lastMonth}'s confirmed expenses`} />
        <ChoiceRow active={!marked} answer="No" result="Your starting estimate" />
        <View style={{ height: 1, backgroundColor: t.border }} />
        {noEstimate ? (
          <SumRow sign="=" label="Starting estimate" value={null} strong />
        ) : (
          <SumRow sign="=" label={costsFrom} value={basis.amount} strong />
        )}
      </View>
      <T variant="label" style={{ color: t.textPrimary }}>To mark a month complete</T>
      <P>1. Enter every expense for the month.</P>
      <P>2. Review any that need it.</P>
      <P>3. Press Mark complete on this card.</P>
      <T variant="caption">Only last month counts, so mark each month as it ends.</T>
      <T variant="label" style={{ color: t.textPrimary }}>Starting estimate</T>
      <P>
        {position.ownerEstimate.sourceMonth
          ? `From ${shortMonth(position.ownerEstimate.sourceMonth)}'s confirmed expenses.`
          : noEstimate
            ? "Not set. Type one in your business settings."
            : "The amount you typed in your business settings."}
      </P>
    </>
  );
}

/** Same as web MarkMonthGuide: the (i) beside Mark complete / Remove mark. */
export function MarkMonthGuide({ position, marked }: { position: FinancialPosition; marked: boolean }) {
  const t = useTheme();
  const basis = position.monthlyExpenseBasis;
  const last = position.previousMonth;
  const lastMonth = shortMonth(last.month);
  const estimate = position.ownerEstimate.amount;
  const records = `${last.recordCount} ${last.recordCount === 1 ? "record" : "records"}`;
  const box = { backgroundColor: t.surfaceMuted, borderRadius: radius.md, padding: space.md, gap: space.xs };
  return marked ? (
    <>
      <View style={box}>
        <T variant="label" style={{ color: t.textPrimary }}>Monthly expenses now</T>
        <SumRow sign="=" label={`${lastMonth}'s confirmed expenses`} value={basis.amount} strong />
        <T variant="caption">For this month only.</T>
      </View>
      <T variant="label" style={{ color: t.textPrimary }}>If you remove the mark</T>
      <SumRow label="Starting estimate" value={estimate} />
      <T variant="caption">Next month, mark this month complete the same way.</T>
    </>
  ) : (
    <>
      <View style={box}>
        <T variant="label" style={{ color: t.textPrimary }}>Monthly expenses</T>
        <SumRow label="Now" value={estimate === null && basis.source === "owner_estimate" ? null : basis.amount} />
        <View style={{ height: 1, backgroundColor: t.border }} />
        <SumRow sign="=" label={`After marking · ${lastMonth}, ${records}`} value={last.recordedAmount} strong />
      </View>
      <T variant="label" style={{ color: t.textPrimary }}>Before you mark it</T>
      <P>{`1. Enter every ${lastMonth} expense.`}</P>
      <P>2. Review any that need it.</P>
      <T variant="caption">Counts for this month only, so mark each month as it ends.</T>
    </>
  );
}

function ChoiceRow({ active, answer, result }: { active: boolean; answer: string; result: string }) {
  const t = useTheme();
  const ink = active ? t.textPrimary : t.textSecondary;
  const weight = active ? font.sansSemibold : font.sans;
  return (
    <View
      accessible
      accessibilityLabel={`${answer}: ${result}${active ? ", this month" : ""}`}
      style={{ flexDirection: "row", gap: space.sm }}
    >
      <T variant="body" style={{ width: 32, color: ink, fontFamily: weight }}>{answer}</T>
      <T variant="body" style={{ color: t.textMuted }}>→</T>
      <T variant="body" style={{ flex: 1, color: ink, fontFamily: weight }}>{result}</T>
    </View>
  );
}

function SumRow({ sign, label, value, strong = false }: { sign?: string; label: string; value: number | null; strong?: boolean }) {
  const t = useTheme();
  const amount = value === null ? "Not set" : formatMoney(value);
  const spoken = sign === "−" ? "minus " : sign === "+" ? "plus " : "";
  const ink = strong ? t.textPrimary : t.textSecondary;
  return (
    <View accessible accessibilityLabel={`${label}, ${spoken}${amount}`} style={{ flexDirection: "row", alignItems: "baseline", gap: space.sm }}>
      <T variant="body" style={{ width: 14, color: t.textMuted }}>{sign ?? ""}</T>
      <T variant="body" style={{ flex: 1, color: ink, fontFamily: strong ? font.sansSemibold : font.sans }}>{label}</T>
      <T variant="body" style={{ color: ink, fontFamily: font.monoSemibold, fontVariant: ["tabular-nums"] }}>{amount}</T>
    </View>
  );
}

function shortMonth(key: string): string {
  return new Date(`${key.slice(0, 7)}-01T00:00:00Z`).toLocaleDateString(undefined, { month: "short", year: "numeric", timeZone: "UTC" });
}

function shortDate(key: string): string {
  return new Date(`${key.slice(0, 10)}T00:00:00Z`).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

export function OperatingScheduleGuide() {
  return (
    <>
      <P>FinSight counts the days your business is actually open. That count drives your daily averages, such as average daily sales, and the daily targets in your Sales Coverage Target.</P>
      <P>Without a schedule, FinSight has to estimate open days, so those daily figures can be off. Days you mark closed don&rsquo;t count against you.</P>
    </>
  );
}

export function UsualWeekGuide() {
  return (
    <>
      <P>These are the days you are normally open, every week. Tap a day to switch it between open and closed, then save.</P>
      <P>For a single holiday or a one-time opening, add a special date below instead of changing your usual week.</P>
    </>
  );
}

export function SpecialDatesGuide() {
  return (
    <>
      <P>Closed marks a day you would normally open but didn&rsquo;t, such as a holiday, a typhoon or an emergency.</P>
      <P>Open marks a special opening on a day you are normally closed.</P>
      <P>A special date always wins over your usual week for that day. Remove it and the day follows your usual week again.</P>
    </>
  );
}

export function CoverageAlertsGuide() {
  return (
    <>
      <P>FinSight watches your Sales Coverage Target and can notify you when something worth acting on happens, such as falling behind or reaching the month&rsquo;s goal. They appear in Notifications.</P>
      <P>Turn on the alerts you want. Each one is checked when FinSight updates your target. These settings only control when you are notified; they never change your target, your business profile or your recorded sales.</P>
    </>
  );
}

export function QuietHoursGuide() {
  return (
    <>
      <P>No Sales Coverage Target notifications are sent between the start and end time, in your business&rsquo;s time zone. A window can run past midnight, for example 22:00 to 07:00.</P>
      <P>An alert that comes up during quiet hours is skipped, not saved for later. FinSight checks it again after quiet hours end and notifies you then if it still applies.</P>
    </>
  );
}

export function AlertFrequencyGuide() {
  return (
    <>
      <P>After an alert notifies you, FinSight waits at least this many hours before sending that same alert again, so a condition that stays true doesn&rsquo;t notify you on every update.</P>
      <P>Each alert has its own wait, so one alert never holds back another. The default is 24 hours.</P>
    </>
  );
}
