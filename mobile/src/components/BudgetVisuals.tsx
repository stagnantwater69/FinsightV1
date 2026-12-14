import { View } from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Button, Card, Disclosure, Money, T } from "./ui";
import { SectionTitle } from "./CoachKit";
import { SkeletonCard } from "./Skeleton";
import { useTheme } from "../context/ThemeContext";
import { BUDGET_ICON, BUDGET_STATUS, byUrgency, leftText } from "../lib/budget";
import { formatMoney } from "../lib/money";
import { formatFinancialDate } from "../lib/financialPosition";
import { monthLabel } from "../lib/reportingPeriod";
import { useInsight } from "../lib/useInsight";
import { font, space, typeScale } from "../theme/tokens";
import type { BudgetStatus, BudgetTarget } from "../lib/types";

/** The colour a status is drawn in; "No budget" stays muted. */
export function useBudgetColor() {
  const t = useTheme();
  return {
    fill: (status: BudgetStatus) => { const tone = BUDGET_STATUS[status].tone; return tone ? t.status[tone] : t.textMuted; },
    text: (status: BudgetStatus) => { const tone = BUDGET_STATUS[status].tone; return tone ? t.statusText[tone] : t.textMuted; },
  };
}

/** The status as an icon and a word in the same colour: the one thing to read first. */
export function BudgetStatusLine({ status, large = false, shortfall = false }: { status: BudgetStatus; large?: boolean; shortfall?: boolean }) {
  const tone = shortfall ? "over" : status;
  const color = useBudgetColor().text(tone);
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: space.xs }}>
      <Ionicons name={BUDGET_ICON[tone]} size={large ? 22 : 16} color={color} accessibilityElementsHidden importantForAccessibility="no" />
      <T accessibilityRole={large ? "header" : undefined} style={{ fontSize: large ? typeScale.title : typeScale.label, fontFamily: font.sansSemibold, color }}>
        {shortfall ? "Budget shortfall" : BUDGET_STATUS[status].label}
      </T>
    </View>
  );
}

export function BudgetFigure({ data }: { data: BudgetTarget }) {
  const t = useTheme();
  const { total, availability: a } = data;
  const ready = a?.status === "ready" && a.available !== null;
  const noBudget = a?.status === "no_budget";
  const amount = ready ? a.shortfall ? -a.shortfall : a.available ?? 0 : noBudget ? total.spent : total.remaining;
  const label = ready
    ? amount < 0 ? "short after commitments" : a.billsTotal > 0 ? "for everyday expenses after bills" : "for everyday expenses"
    : noBudget ? "spent without a budget" : amount < 0 ? "over budget" : a ? "budget remaining" : "left to spend";
  return (
    <View style={{ marginTop: space.md, gap: space.xs }}>
      <View style={{ flexDirection: "row", alignItems: "baseline", flexWrap: "wrap", columnGap: space.sm }}>
        <Money value={Math.abs(amount)} size={typeScale.titleLg} weight="semibold" color={amount < 0 ? t.statusText.critical : undefined} />
        <T style={{ fontSize: typeScale.bodySm, fontFamily: font.sansSemibold, color: t.textSecondary }}>{label}</T>
      </View>
      {ready && a.dailyAmount !== null && a.daysRemaining > 0 && amount >= 0 ? (
        <T style={{ fontFamily: font.monoSemibold, fontVariant: ["tabular-nums"], fontSize: typeScale.bodySm, color: t.brandText }}>
          {`${formatMoney(a.dailyAmount)} per ${a.dayBasis === "operating" ? "open " : ""}day`}
        </T>
      ) : null}
      {a?.billCoverage === "disabled" ? <T variant="caption">This estimate excludes recurring schedules.</T> : null}
      {a?.status === "review" ? <T variant="caption">Review scheduled bills before using a daily amount.</T> : null}
      {a?.status === "unavailable" ? <T variant="caption">The daily estimate is unavailable.</T> : null}
    </View>
  );
}

export function BudgetAmountRow({ label, value }: { label: string; value: number }) {
  return (
    <View style={{ flexDirection: "row", justifyContent: "space-between", flexWrap: "wrap", columnGap: space.sm }}>
      <T variant="label" style={{ flexShrink: 1 }}>{label}</T>
      <Money value={value} size={typeScale.bodySm} weight="semibold" />
    </View>
  );
}

export function BudgetBreakdown({ data, onRecords, onRetry }: {
  data: BudgetTarget;
  onRecords: (categoryId: number, dates: string[]) => void;
  onRetry: () => void;
}) {
  const a = data.availability;
  if (!a || a.status === "no_budget") return null;
  if (a.status === "unavailable") return <Button variant="ghost" title="Retry estimate" onPress={onRetry} />;
  return (
    <Disclosure key={a.status} title="See breakdown" defaultOpen={a.status === "review"}>
      <View style={{ gap: space.sm }}>
        <BudgetAmountRow label="Budget remaining" value={data.total.remaining} />
        {a.billCoverage === "included" ? <BudgetAmountRow label="Unpaid bills" value={a.billsTotal} /> : null}
        {a.status === "ready" ? (
          <>
            <BudgetAmountRow label="Other amounts set aside" value={Math.max(0, a.protectedAmount - a.billsTotal)} />
            <BudgetAmountRow label="Total set aside" value={a.protectedAmount} />
            <T variant="caption">The daily amount starts tomorrow. It excludes money set aside for fixed, mixed and unclassified expenses.</T>
          </>
        ) : null}
        {a.bills.map((bill) => (
          <View key={`${bill.scheduleId}:${bill.dueDate}`}>
            <BudgetAmountRow label={bill.label} value={bill.amount} />
            <T variant="caption">{`Due ${formatFinancialDate(bill.dueDate)}${bill.needsReview ? " · Check whether it was paid" : ""}`}</T>
            {bill.needsReview ? <Button title={`Review ${bill.label} records`} variant="ghost"
              onPress={() => onRecords(bill.categoryId, bill.matchingRecords?.map((record) => record.date).sort() ?? [])} /> : null}
          </View>
        ))}
      </View>
    </Disclosure>
  );
}

/**
 * Spent (solid) against the budget (dark tick), with the month-end pace as a
 * faded extension of the same colour: where the owner ends up if nothing
 * changes. The tick only shows once spending or pace runs past the budget.
 */
export function BudgetBar({ spent, budget, projected = 0, status, label, large = false }: {
  spent: number;
  budget: number;
  projected?: number;
  status: BudgetStatus;
  label: string;
  large?: boolean;
}) {
  const t = useTheme();
  const color = useBudgetColor().fill(status);
  const height = large ? 16 : 10;
  const scale = Math.max(budget, spent, projected, 1);
  const pct = (v: number) => Math.min(100, (v / scale) * 100);
  return (
    <View accessible accessibilityRole="image" accessibilityLabel={label} style={{ height, borderRadius: height / 2, backgroundColor: t.paper[200], justifyContent: "center" }}>
      {projected > spent ? (
        <View style={{ position: "absolute", left: 0, height, borderRadius: height / 2, width: `${pct(projected)}%`, backgroundColor: color, opacity: 0.3 }} />
      ) : null}
      <View style={{ height, borderRadius: height / 2, width: `${spent > 0 ? Math.max(pct(spent), 3) : 0}%`, backgroundColor: color }} />
      {budget > 0 && budget < scale ? (
        <View style={{ position: "absolute", left: `${pct(budget)}%`, top: -5, width: 2, height: height + 10, borderRadius: 1, backgroundColor: t.textPrimary }} />
      ) : null}
    </View>
  );
}

/**
 * Home's budget card: this month only, whatever period Home is showing.
 * Renders nothing when the budget can't load, so Home never shows a broken card.
 */
export function BudgetSummaryCard({ businessProfileId, onOpen }: { businessProfileId: number; onOpen: () => void }) {
  const t = useTheme();
  const colors = useBudgetColor();
  const { data, error } = useInsight<BudgetTarget>("/insights/budget", { businessProfileId }, [businessProfileId]);
  if (error && !data) return null;
  if (!data) return <SkeletonCard style={{ height: 150 }} />;
  const { total } = data;
  const empty = total.budget === 0 && total.spent === 0 && !data.categories.some((c) => c.overridden);
  const worst = byUrgency(data.categories).find((c) => c.status === "over" || c.status === "at_risk");
  return (
    <Card>
      <SectionTitle
        eyebrow={monthLabel(data.month)}
        question="Budget"
        icon="pie-chart-outline"
        right={empty ? undefined : <BudgetStatusLine status={total.status} shortfall={!!data.availability?.shortfall} />}
      />
      {empty ? (
        <T variant="caption" style={{ marginTop: space.sm }}>No finished months to average yet. Set a budget for each category.</T>
      ) : (
        <>
          <BudgetFigure data={data} />
          <View style={{ marginTop: space.md }}>
            <BudgetBar spent={total.spent} budget={total.budget} projected={total.projected} status={total.status} label={`${formatMoney(total.spent)} spent of a ${formatMoney(total.budget)} budget`} />
          </View>
          <T variant="caption" style={{ marginTop: space.xs }}>{`${formatMoney(total.spent)} of ${formatMoney(total.budget)}`}</T>
          {worst ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm, marginTop: space.md, paddingTop: space.md, borderTopWidth: 1, borderTopColor: t.border }}>
              <Ionicons name={BUDGET_ICON[worst.status]} size={16} color={colors.text(worst.status)} accessibilityElementsHidden importantForAccessibility="no" />
              <T numberOfLines={1} style={{ flex: 1, fontSize: typeScale.bodySm, fontFamily: font.sansSemibold, color: t.textPrimary }}>{worst.name}</T>
              <T style={{ fontSize: typeScale.bodySm, fontFamily: font.monoSemibold, color: colors.text(worst.status) }}>{leftText(worst.remaining)}</T>
            </View>
          ) : null}
        </>
      )}
      <Button title={empty ? "Set your budget" : "Open budget"} variant="secondary" onPress={onOpen} style={{ marginTop: space.md }} />
    </Card>
  );
}
