import { useState } from "react";
import { Panel } from "../../components/ui";
import { SkeletonChart } from "../../components/Skeleton";
import { formatMoney } from "../../components/Money";
import { roundMoneyToCentavos } from "../../lib/money";
import { addDays, calendarEntries } from "../../lib/paymentCalendar";
import { todayIso } from "../../lib/dates";
import { CashflowChart } from "../dashboard/CashflowChart";
import { FeedNotice } from "../dashboard/FeedNotice";
import { ArrowLink } from "../dashboard/DashboardBits";
import {
  useCashflow,
  useUpcomingExpenses,
  type CashflowGranularity,
  type CashflowPoint,
} from "../dashboard/useDashboardFeeds";
import { Sparkline } from "./ExpenseVisuals";
import { cashFlowSummary, type CashFlowSummary } from "../../lib/cashFlowSummary";

function shortDate(key: string, granularity: CashflowGranularity) {
  const d = new Date(`${granularity === "monthly" && key.length === 7 ? `${key}-01` : key}T00:00:00Z`);
  return d.toLocaleDateString(undefined, granularity === "monthly" && key.length === 7
    ? { month: "long", year: "numeric", timeZone: "UTC" }
    : { month: "short", day: "numeric", timeZone: "UTC" });
}

function Sentence({ summary, windowText }: { summary: CashFlowSummary; windowText: string }) {
  const money = (value: number) => <b className="figure font-semibold text-ink-900">{formatMoney(value)}</b>;
  if (summary.totalIn === 0) {
    return <>In the {windowText}, no sales were recorded and {money(summary.totalOut)} went out.</>;
  }
  if (summary.net < 0) {
    return (
      <>
        In the {windowText}, {money(summary.totalIn)} came in and {money(summary.totalOut)} went out:{" "}
        <b className="figure font-semibold text-tone-danger">{formatMoney(-summary.net)}</b> more than came in.
      </>
    );
  }
  return (
    <>
      In the {windowText}, {money(summary.totalIn)} came in and {money(summary.totalOut)} went out. You kept{" "}
      <b className="figure font-semibold text-tone-brand">{formatMoney(summary.net)}</b>
      {summary.keptPercent !== null ? <>, {summary.keptPercent}% of what came in</> : null}.
    </>
  );
}

function CashOnHand({ summary, points, granularity }: {
  summary: CashFlowSummary;
  points: CashflowPoint[];
  granularity: CashflowGranularity;
}) {
  const balance = summary.balance;
  if (!balance) {
    return <p className="text-sm text-ink-600">Cash on hand will appear when FinSight can calculate it from your records.</p>;
  }
  const line = points
    .filter((p) => typeof p.balance === "number")
    .map((p) => ({ date: p.date, total: p.balance as number, count: 0 }));
  const change = roundMoneyToCentavos(balance.last - balance.first);
  return (
    <div>
      <p className={`figure text-2xl font-semibold ${balance.last < 0 ? "text-tone-danger" : "text-ink-900"}`}>{formatMoney(balance.last)}</p>
      {line.length > 1 ? (
        <p className="mt-0.5 text-xs text-ink-600">
          {change === 0 ? "Unchanged" : change > 0 ? `Up ${formatMoney(change)}` : `Down ${formatMoney(-change)}`} since {shortDate(balance.firstDate, granularity)}
        </p>
      ) : null}
      {/* The sparkline draws from zero up, so it only fits when cash never went below zero. */}
      {line.length > 1 && line.every((p) => p.total >= 0) ? (
        <div className="mt-2 text-brand-600">
          <Sparkline points={line} label={`Cash on hand from ${formatMoney(balance.first)} to ${formatMoney(balance.last)}`} />
        </div>
      ) : null}
      {summary.daysLeft !== null ? (
        <p className="mt-2 text-sm text-ink-700">
          If money keeps going out faster than it comes in at this pace, your cash on hand lasts about{" "}
          <b className="font-semibold text-tone-accent">{summary.daysLeft} {summary.daysLeft === 1 ? "day" : "days"}</b>.
        </p>
      ) : null}
    </div>
  );
}

function ComingUp({ businessProfileId, today, cashOnHand }: {
  businessProfileId: number;
  today: string;
  cashOnHand: number | null;
}) {
  const upcoming = useUpcomingExpenses(businessProfileId);
  if (upcoming.state.status === "error" && !upcoming.state.data) {
    return <FeedNotice label="Scheduled payments" onRetry={upcoming.reload} />;
  }
  if (upcoming.state.status === "unavailable") {
    return <p className="text-sm text-ink-600">Scheduled payments aren’t available right now.</p>;
  }
  if (!upcoming.state.data) return <p className="text-sm text-ink-500">Loading scheduled payments…</p>;
  const entries = [...calendarEntries(upcoming.state.data, [], today, addDays(today, 30)).values()]
    .flat()
    .sort((a, b) => a.date.localeCompare(b.date));
  if (entries.length === 0) {
    return (
      <div>
        <p className="text-sm text-ink-600">No scheduled payments in the next 30 days.</p>
        <ArrowLink to="/calendar" className="mt-2">Add bills in the payment calendar</ArrowLink>
      </div>
    );
  }
  const total = roundMoneyToCentavos(entries.reduce((s, e) => s + e.amount, 0));
  return (
    <div>
      <p className="figure text-2xl font-semibold text-ink-900">{formatMoney(total)}</p>
      <p className="mt-0.5 text-xs text-ink-600">
        {entries.length} {entries.length === 1 ? "payment" : "payments"} in the next 30 days
        {cashOnHand !== null && total > cashOnHand ? <span className="text-tone-accent">, more than your cash on hand</span> : null}
      </p>
      <ul className="mt-3 divide-y divide-paper-200 text-sm">
        {entries.slice(0, 3).map((entry) => (
          <li key={entry.key} className="flex items-baseline justify-between gap-3 py-1.5">
            <span className="min-w-0 truncate text-ink-800">
              <span className="text-ink-500">{shortDate(entry.date, "daily")}</span> · {entry.label}
            </span>
            <span className="figure shrink-0 text-ink-900">{formatMoney(entry.amount)}</span>
          </li>
        ))}
      </ul>
      <ArrowLink to="/calendar" className="mt-2">
        {entries.length > 3 ? `See all ${entries.length} in the payment calendar` : "Open the payment calendar"}
      </ArrowLink>
    </div>
  );
}

/** Money in against money out, what that leaves in cash, and what is due next. */
export function CashFlowSection({ businessProfileId, timeZone }: { businessProfileId: number; timeZone?: string }) {
  const [granularity, setGranularity] = useState<CashflowGranularity>("monthly");
  const cashflow = useCashflow(businessProfileId, granularity, true);
  const today = todayIso(timeZone);
  const windowText = granularity === "daily" ? "last 7 days" : "last 6 months";
  const data = cashflow.state.data;
  const summary = data ? cashFlowSummary(data.points, data.granularity, today) : null;

  return (
    <section id="expense-cashflow" aria-label="Cash flow" className="scroll-mt-6">
      <Panel
        title="Cash flow"
        className="min-w-0"
        action={
          <div role="group" aria-label="Cash flow range" className="inline-flex rounded-lg bg-paper-100 p-0.5 ring-1 ring-paper-200">
            {(["monthly", "daily"] as const).map((g) => (
              <button
                key={g}
                type="button"
                aria-pressed={granularity === g}
                onClick={() => setGranularity(g)}
                className="min-h-tap rounded-md px-3 text-xs font-semibold text-ink-600 transition-colors aria-pressed:bg-paper aria-pressed:text-ink-900 aria-pressed:shadow-sm"
              >
                {g === "daily" ? "7 days" : "6 months"}
              </button>
            ))}
          </div>
        }
      >
        {cashflow.state.status === "error" && data ? <FeedNotice label="Cash flow" onRetry={cashflow.reload} retained /> : null}
        {cashflow.state.status === "error" && !data ? (
          <FeedNotice label="Cash flow" onRetry={cashflow.reload} />
        ) : !data || !summary ? (
          <SkeletonChart label="Loading cash flow…" className="h-[17rem]" />
        ) : data.points.every((p) => p.sales === 0 && p.expenses === 0) ? (
          <div className="py-10 text-center">
            <p className="text-sm text-ink-600">No sales or expenses in the {windowText}.</p>
            {granularity === "daily" ? (
              <button type="button" onClick={() => setGranularity("monthly")} className="tap-inline mt-2 text-sm link-action">
                Show the last 6 months
              </button>
            ) : null}
          </div>
        ) : (
          <>
            <p className="mb-4 max-w-prose text-sm text-ink-700"><Sentence summary={summary} windowText={windowText} /></p>
            <CashflowChart points={data.points} granularity={data.granularity} />
            <div className="mt-6 grid gap-6 border-t border-paper-200 pt-5 sm:grid-cols-2">
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-ink-900">Cash on hand</h3>
                <div className="mt-2"><CashOnHand summary={summary} points={data.points} granularity={data.granularity} /></div>
              </div>
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-ink-900">Coming up</h3>
                <div className="mt-2">
                  <ComingUp businessProfileId={businessProfileId} today={today} cashOnHand={summary.balance?.last ?? null} />
                </div>
              </div>
            </div>
          </>
        )}
        <p className="mt-5 text-xs text-ink-500">From your recorded sales and expenses, through today.</p>
      </Panel>
    </section>
  );
}
