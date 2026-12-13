import { View } from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Button, Card, Money, T } from "./ui";
import { SectionTitle } from "./CoachKit";
import { SkeletonCard } from "./Skeleton";
import { useTheme } from "../context/ThemeContext";
import { BUDGET_ICON, BUDGET_STATUS, byUrgency, leftText } from "../lib/budget";
import { formatMoney } from "../lib/money";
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
export function BudgetStatusLine({ status, large = false }: { status: BudgetStatus; large?: boolean }) {
  const color = useBudgetColor().text(status);
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: space.xs }}>
      <Ionicons name={BUDGET_ICON[status]} size={large ? 22 : 16} color={color} accessibilityElementsHidden importantForAccessibility="no" />
      <T accessibilityRole={large ? "header" : undefined} style={{ fontSize: large ? typeScale.title : typeScale.label, fontFamily: font.sansSemibold, color }}>
        {BUDGET_STATUS[status].label}
      </T>
    </View>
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
  const empty = total.budget === 0 && total.spent === 0;
  const worst = byUrgency(data.categories).find((c) => c.status === "over" || c.status === "at_risk");
  return (
    <Card>
      <SectionTitle
        eyebrow={monthLabel(data.month)}
        question="Budget"
        icon="pie-chart-outline"
        right={empty ? undefined : <BudgetStatusLine status={total.status} />}
      />
      {empty ? (
        <T variant="caption" style={{ marginTop: space.sm }}>No finished months to average yet. Set a budget for each category.</T>
      ) : (
        <>
          <View style={{ flexDirection: "row", alignItems: "baseline", flexWrap: "wrap", columnGap: space.sm, marginTop: space.md }}>
            <Money value={Math.abs(total.remaining)} size={typeScale.titleLg} weight="semibold" color={total.remaining < 0 ? t.statusText.critical : undefined} />
            <T style={{ fontSize: typeScale.bodySm, fontFamily: font.sansSemibold, color: t.textSecondary }}>{total.remaining < 0 ? "over budget" : "left to spend"}</T>
          </View>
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
