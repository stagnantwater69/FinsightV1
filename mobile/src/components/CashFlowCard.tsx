import { useState } from "react";
import { Pressable, View } from "react-native";
import { CashflowChart } from "./charts";
import { GranularityDropdown } from "./CashflowRangeDropdown";
import { SkeletonBox } from "./Skeleton";
import { Card, Money, T } from "./ui";
import { TAP_FLOOR } from "./touchTarget";
import { useTheme } from "../context/ThemeContext";
import { businessToday } from "../lib/businessDate";
import { cashFlowSummary, type CashFlowSummary } from "../lib/cashFlowSummary";
import { formatMoney, roundMoneyToCentavos } from "../lib/money";
import { addDays, calendarEntries } from "../lib/paymentCalendar";
import { useInsight } from "../lib/useInsight";
import { font, space, typeScale } from "../theme/tokens";
import type { CashflowGranularity, DashboardCashflow, RecurringSchedule } from "../lib/types";

function shortDate(key: string, granularity: CashflowGranularity) {
  const month = granularity === "monthly" && key.length === 7;
  return new Date(`${month ? `${key}-01` : key}T00:00:00Z`).toLocaleDateString(undefined, month
    ? { month: "long", year: "numeric", timeZone: "UTC" }
    : { month: "short", day: "numeric", timeZone: "UTC" });
}

function sentence(summary: CashFlowSummary, windowText: string) {
  if (summary.totalIn === 0) return `In the ${windowText}, no sales were recorded and ${formatMoney(summary.totalOut)} went out.`;
  const head = `In the ${windowText}, ${formatMoney(summary.totalIn)} came in and ${formatMoney(summary.totalOut)} went out`;
  if (summary.net < 0) return `${head}: ${formatMoney(-summary.net)} more than came in.`;
  return `${head}. You kept ${formatMoney(summary.net)}${summary.keptPercent !== null ? `, ${summary.keptPercent}% of what came in` : ""}.`;
}

/**
 * Money in against money out for Expense insight, with what that leaves in
 * cash and what is due in the next 30 days. The same figures as the web
 * section, from the same shared summary.
 */
export function CashFlowCard({ businessProfileId, timezone, schedules, onOpenCalendar }: {
  businessProfileId: number;
  timezone?: string;
  /** The screen's own scheduled payments; null while they load or when they failed. */
  schedules: RecurringSchedule[] | null;
  onOpenCalendar: () => void;
}) {
  const t = useTheme();
  const [granularity, setGranularity] = useState<CashflowGranularity>("monthly");
  const state = useInsight<DashboardCashflow>(
    "/dashboard/cashflow",
    { businessProfileId, granularity, withBalance: "true" },
    [businessProfileId, granularity],
  );
  const today = businessToday(timezone);
  const windowText = granularity === "daily" ? "last 7 days" : "last 6 months";
  const points = state.data?.points ?? [];
  const summary = state.data ? cashFlowSummary(points, state.data.granularity, today) : null;
  const dropdown = <GranularityDropdown value={granularity} onChange={setGranularity} />;

  const upcoming = schedules
    ? [...calendarEntries(schedules, [], today, addDays(today, 30)).values()].flat().sort((a, b) => a.date.localeCompare(b.date))
    : null;
  const upcomingTotal = upcoming ? roundMoneyToCentavos(upcoming.reduce((s, e) => s + e.amount, 0)) : 0;
  const balance = summary?.balance ?? null;
  const change = balance ? roundMoneyToCentavos(balance.last - balance.first) : 0;

  const link = (label: string) => (
    <Pressable accessibilityRole="link" onPress={onOpenCalendar} hitSlop={8} style={{ minHeight: TAP_FLOOR, justifyContent: "center", alignSelf: "flex-start" }}>
      <T style={{ fontSize: typeScale.bodySm, fontFamily: font.sansSemibold, color: t.brandText }}>{label}</T>
    </Pressable>
  );

  return (
    <Card style={{ gap: space.md }}>
      {state.data === null && state.rawError ? (
        <View style={{ gap: space.sm }}>
          <T variant="heading" accessibilityRole="header">Cash flow</T>
          <T style={{ fontSize: typeScale.bodySm, color: t.textSecondary }}>Cash flow couldn’t load.</T>
          <Pressable accessibilityRole="button" onPress={() => void state.load()} style={{ minHeight: TAP_FLOOR, justifyContent: "center", alignSelf: "flex-start" }}>
            <T style={{ fontSize: typeScale.bodySm, fontFamily: font.sansSemibold, color: t.brandText }}>Reload cash flow</T>
          </Pressable>
        </View>
      ) : !summary ? (
        <SkeletonBox height={260} />
      ) : points.every((p) => p.sales === 0 && p.expenses === 0) ? (
        <View style={{ gap: space.sm }}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space.sm }}>
            <T variant="heading" accessibilityRole="header">Cash flow</T>
            {dropdown}
          </View>
          <T style={{ fontSize: typeScale.bodySm, color: t.textSecondary }}>{`No sales or expenses in the ${windowText}.`}</T>
        </View>
      ) : (
        <>
          <CashflowChart data={points} granularity={state.data!.granularity} title="Cash flow" subtitle={granularity === "daily" ? "Last 7 days" : "Last 6 months"} action={dropdown} />
          <T style={{ fontSize: typeScale.bodySm, color: t.textPrimary }}>{sentence(summary, windowText)}</T>

          <View style={{ gap: space.xs, paddingTop: space.md, borderTopWidth: 1, borderTopColor: t.border }}>
            <T variant="label" accessibilityRole="header">Cash on hand</T>
            {balance ? (
              <>
                <Money value={balance.last} size={typeScale.title} weight="semibold" color={balance.last < 0 ? t.statusText.serious : undefined} />
                {points.filter((p) => typeof p.balance === "number").length > 1 ? (
                  <T variant="caption">
                    {`${change === 0 ? "Unchanged" : change > 0 ? `Up ${formatMoney(change)}` : `Down ${formatMoney(-change)}`} since ${shortDate(balance.firstDate, state.data!.granularity)}`}
                  </T>
                ) : null}
                {summary.daysLeft !== null ? (
                  <T style={{ fontSize: typeScale.bodySm, color: t.textPrimary }}>
                    {"If money keeps going out faster than it comes in at this pace, your cash on hand lasts about "}
                    <T style={{ fontSize: typeScale.bodySm, fontFamily: font.sansSemibold, color: t.statusText.warning }}>
                      {`${summary.daysLeft} ${summary.daysLeft === 1 ? "day" : "days"}`}
                    </T>
                    .
                  </T>
                ) : null}
              </>
            ) : (
              <T variant="caption">Cash on hand is unavailable for this period.</T>
            )}
          </View>

          <View style={{ gap: space.xs, paddingTop: space.md, borderTopWidth: 1, borderTopColor: t.border }}>
            <T variant="label" accessibilityRole="header">Coming up</T>
            {upcoming === null ? (
              <T variant="caption">Scheduled payments aren’t available right now.</T>
            ) : upcoming.length === 0 ? (
              <>
                <T style={{ fontSize: typeScale.bodySm, color: t.textSecondary }}>No scheduled payments in the next 30 days.</T>
                {link("Add bills in the payment calendar")}
              </>
            ) : (
              <>
                <Money value={upcomingTotal} size={typeScale.title} weight="semibold" />
                <T variant="caption">
                  {`${upcoming.length} ${upcoming.length === 1 ? "payment" : "payments"} in the next 30 days`}
                  {balance && upcomingTotal > balance.last ? <T variant="caption" style={{ color: t.statusText.warning }}>, more than your cash on hand</T> : null}
                </T>
                {upcoming.slice(0, 3).map((entry) => (
                  <View key={entry.key} style={{ flexDirection: "row", justifyContent: "space-between", gap: space.sm, paddingVertical: space.xs }}>
                    <T numberOfLines={1} style={{ flex: 1, fontSize: typeScale.bodySm, color: t.textPrimary }}>
                      <T style={{ fontSize: typeScale.bodySm, color: t.textMuted }}>{shortDate(entry.date, "daily")}</T>
                      {` · ${entry.label}`}
                    </T>
                    <Money value={entry.amount} size={typeScale.bodySm} />
                  </View>
                ))}
                {link(upcoming.length > 3 ? `See all ${upcoming.length} in the payment calendar` : "Open the payment calendar")}
              </>
            )}
          </View>
          <T variant="caption">From your recorded sales and expenses, through today.</T>
        </>
      )}
    </Card>
  );
}
