import { useState } from "react";
import { Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import Svg, { Circle } from "react-native-svg";
import Ionicons from "@expo/vector-icons/Ionicons";
import { TAP_FLOOR } from "../components/touchTarget";
import * as haptics from "../lib/haptics";
import { ContentScrollView } from "../components/ContentScrollView";
import { Button, Callout, Card, Disclosure, EmptyState, ErrorNote, Field, Money, Screen, SegmentedControl, T } from "../components/ui";
import { SkeletonCard } from "../components/Skeleton";
import { SectionTitle } from "../components/CoachKit";
import { AskFinSight } from "../components/AskFinSight";
import { AskFinSightFab } from "../components/AskFinSightFab";
import { useFabClearance } from "../components/floatingTabBarLayout";
import { InsightHeader } from "../components/InsightsShared";
import { Reveal } from "../components/Reveal";
import { useBusinessProfiles } from "../context/BusinessProfileContext";
import { useAiChat } from "../context/AiChatContext";
import { useTheme } from "../context/ThemeContext";
import { formatMoney } from "../lib/money";
import { formatFinancialDate } from "../lib/financialPosition";
import { monthLabel } from "../lib/reportingPeriod";
import { useInsight } from "../lib/useInsight";
import { openInTab } from "../navigation/openInTab";
import { font, space, typeScale } from "../theme/tokens";
import type { StatusKey } from "../theme/palette";
import type { InsightsScreenProps } from "../navigation/types";
import { SalesTargetCard, type SalesTarget } from "./recovery/SalesTargetCard";

/** GET /insights/recovery-target (backend/src/services/recoveryTarget.service.ts); same shape as web's RecoveryTargetPage. */
export interface RecoveryTarget {
  asOf: string;
  month: string;
  status: "insufficient_data" | "no_positive_margin" | "needs_review" | "no_fixed_costs" | "below_target" | "reached" | "exceeded";
  target: number | null;
  sales: number;
  progress: number | null;
  remaining: number | null;
  salesAboveTarget: number | null;
  estimatedProfit: number;
  reviewReasons: string[];
  excluded: { count: number; amount: number };
  contributionMargin: number;
  marginRatio: number | null;
  marginPercent: number | null;
  marginBasis: "this_month" | "previous_month";
  marginBasisMonth: string;
  marginWarning: "zero" | "negative" | null;
  costs: { fixed: number; recordedFixed: number; expectedBills: number; variable: number; total: number };
  pending: { count: number; amount: number; significant: boolean };
  undetermined?: { count: number; amount: number };
  undeterminedCost?: { count: number; amount: number };
  salesTarget?: SalesTarget;
  categories: { categoryId: number; name: string; costType: "FIXED" | "VARIABLE"; amount: number }[];
  expectedBills: { label: string; dueDate: string; amount: number }[];
  history: { month: string; sales: number; target: number | null; status: string }[];
  insights: { kind: string; title: string; message: string }[];
}

const STATUS: Record<RecoveryTarget["status"], { label: string; tone: StatusKey | null }> = {
  insufficient_data: { label: "Not enough data", tone: null },
  no_positive_margin: { label: "No break-even yet", tone: "critical" },
  needs_review: { label: "Needs review", tone: "warning" },
  no_fixed_costs: { label: "No monthly bills yet", tone: null },
  below_target: { label: "Below target", tone: "warning" },
  reached: { label: "Break-even reached", tone: "good" },
  exceeded: { label: "Target exceeded", tone: "good" },
};

const HISTORY_LABEL: Record<string, string> = {
  in_progress: "In progress", reached: "Reached", below_target: "Below target",
  no_data: "No records", no_sales: "No sales", no_positive_margin: "No break-even",
  needs_review: "Needs review", no_fixed_costs: "No monthly bills",
};

const MONTHS = [{ label: "3 months", value: 3 }, { label: "6 months", value: 6 }, { label: "12 months", value: 12 }, { label: "Custom", value: "custom" }] as const;
const perPeso = (ratio: number) => ratio > 0 && ratio < 0.005 ? "less than ₱0.01" : formatMoney(ratio);

export function RecoveryTargetScreen({ navigation }: InsightsScreenProps<"RecoveryTarget">) {
  const fabClearance = useFabClearance();
  const t = useTheme();
  const { selected } = useBusinessProfiles();
  const chat = useAiChat();
  const [askOpen, setAskOpen] = useState(false);
  // Record writes invalidate this business's cached insights, so the target recalculates by itself.
  const { data, loading, refreshing, error, load } = useInsight<RecoveryTarget>(
    "/insights/recovery-target",
    { businessProfileId: selected?.id, months: 6 },
    [selected?.id],
    { enabled: Boolean(selected) },
  );
  if (!selected) return null;

  const actions = [
    { title: "Add sale", go: () => openInTab(navigation, "Records", "AddSales") },
    { title: "Add expense", go: () => openInTab(navigation, "Records", "AddExpense") },
    { title: "Scan receipt", go: () => openInTab(navigation, "Records", "ScanReceipt") },
    { title: "Import CSV", go: () => openInTab(navigation, "Records", "ImportCsv") },
  ];
  const newBusiness = data && data.status === "insufficient_data" && data.costs.total === 0 && !data.pending.count &&
    !data.undetermined?.count && !data.undeterminedCost?.count && !data.excluded.count && !data.reviewReasons.length &&
    data.history.every((m) => m.sales === 0 && m.target === null && m.status !== "needs_review");
  const salesTarget = data?.salesTarget ? (
    <SalesTargetCard key={`${selected.id}:${data.month}:${data.salesTarget.desiredProfit}`}
      businessProfileId={selected.id} data={data} goal={data.salesTarget} disabled={refreshing || !!error} />
  ) : null;

  function askAboutTarget(question: string) {
    chat.prepareQuestion(question, undefined, undefined, "Recovery Target");
    setAskOpen(true);
  }

  return (
    <Screen safeTop>
      <ContentScrollView automaticallyAdjustKeyboardInsets contentContainerStyle={{ padding: space.lg, paddingBottom: space.xxl + fabClearance }}>
        <InsightHeader navigation={navigation} active="RecoveryTarget" title="Recovery target" />

        {error && data ? (
          <View style={{ marginBottom: space.md }}>
            <ErrorNote>Showing the last successful result. Refreshing failed: {error}</ErrorNote>
            <Button title="Retry" variant="secondary" onPress={load} style={{ marginTop: space.sm }} />
          </View>
        ) : null}

        {loading && !data ? (
          <View style={{ gap: space.lg }}>
            <SkeletonCard style={{ height: 200 }} />
            <SkeletonCard style={{ height: 160 }} />
          </View>
        ) : error && !data ? (
          <View style={{ gap: space.md }}>
            <ErrorNote>{error}</ErrorNote>
            <Button title="Retry" variant="secondary" onPress={load} />
          </View>
        ) : newBusiness ? (
          <View style={{ gap: space.xl }}>
            <EmptyState
              title="Start tracking your recovery target"
              body="Add your sales and expenses so FinSight can estimate how much you need to sell."
              action={<View style={{ gap: space.sm, alignSelf: "stretch" }}>{actions.map((a) => <Button key={a.title} title={a.title} variant="secondary" onPress={a.go} />)}</View>}
            />
            {salesTarget}
            <TrendCard key={selected.id} data={data} businessProfileId={selected.id} />
          </View>
        ) : data ? (
          <Reveal key={`${selected.id}:${data.month}`} style={{ gap: space.xl }}>
            <TargetCard data={data} onReview={() => openInTab(navigation, "Records", "RecordsList")} onAsk={askAboutTarget}
              onReviewCosts={() => openInTab(navigation, "Records", "RecordsList", {
                businessProfileId: selected.id, type: "expense", costBehavior: "UNCLASSIFIED",
                dateFrom: `${data.month}-01`, dateTo: data.asOf,
              })}
              onReviewCategories={() => openInTab(navigation, "Records", "RecordsList", {
                businessProfileId: selected.id, type: "expense", categoryStatus: "undetermined",
                dateFrom: `${data.month}-01`, dateTo: data.asOf,
              })} />
            {salesTarget}
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.sm }}>
              {actions.map((a, i) => (
                <Button key={a.title} title={a.title} variant={i < 2 ? "secondary" : "ghost"}
                  onPress={a.go} style={{ flexGrow: 1, flexBasis: "45%" }} />
              ))}
            </View>
            <SalesSplitCard data={data} onAsk={askAboutTarget} />
            <CostCard data={data} onAsk={askAboutTarget} onCategories={() => openInTab(navigation, "Records", "Categories")} />
            <TrendCard data={data} businessProfileId={selected.id} />
            {data.insights.length ? (
              <Card>
                <SectionTitle question="Recovery insights" icon="bulb-outline" />
                <View style={{ gap: space.md, marginTop: space.sm }}>
                  {data.insights.map((insight, index) => (
                    <View key={insight.kind} style={[{ gap: space.xs }, index > 0 ? [styles.divider, { borderColor: t.border }] : null]}>
                      <T style={{ fontFamily: font.sansSemibold }}>{insight.title}</T>
                      <T style={{ fontSize: typeScale.bodySm, color: t.textSecondary }}>{insight.message}</T>
                    </View>
                  ))}
                </View>
              </Card>
            ) : null}
          </Reveal>
        ) : null}
      </ContentScrollView>
      <AskFinSightFab onPress={() => setAskOpen(true)} />
      <AskFinSight visible={askOpen} onClose={() => setAskOpen(false)} module="Recovery Target" />
    </Screen>
  );
}

function RecoveryMeter({ progress }: { progress: number }) {
  const t = useTheme();
  const { fontScale } = useWindowDimensions();
  const fill = Math.min(100, Math.max(0, progress));
  const circumference = 2 * Math.PI * 39;
  const text = `${progress}%`;
  const fits = fontScale * text.length <= 6;
  return (
    <View accessible accessibilityRole="progressbar" accessibilityLabel={`Recovery progress ${text}`}
      accessibilityValue={{ min: 0, max: 100, now: fill, text }} style={{ alignItems: "center", gap: space.xs }}>
      <View style={{ width: 92, height: 92, justifyContent: "center", alignItems: "center" }}>
        <Svg width={92} height={92} viewBox="0 0 88 88" style={StyleSheet.absoluteFill} accessible={false}>
          <Circle cx={44} cy={44} r={39} fill="none" stroke={t.border} strokeWidth={8} />
          {fill > 0 ? (
            <Circle cx={44} cy={44} r={39} fill="none" stroke={t.brandText} strokeWidth={8}
              strokeDasharray={[circumference, circumference]} strokeDashoffset={circumference * (1 - fill / 100)}
              strokeLinecap="round" transform="rotate(-90 44 44)" />
          ) : null}
        </Svg>
        {fits ? <T style={[styles.number, { fontSize: text.length * fontScale > 4 ? typeScale.bodyLg : typeScale.subpageTitle }]}>{text}</T> : null}
      </View>
      {!fits ? <T style={styles.number}>{text}</T> : null}
    </View>
  );
}

function TargetCard({ data, onReview, onReviewCategories, onReviewCosts, onAsk }: {
  data: RecoveryTarget; onReview: () => void; onReviewCategories: () => void; onReviewCosts: () => void; onAsk: (question: string) => void;
}) {
  const t = useTheme();
  const { fontScale, width } = useWindowDimensions();
  const status = STATUS[data.status];
  const historical = data.marginBasis === "previous_month";
  const confirmed = data.status === "below_target" || data.status === "reached" || data.status === "exceeded";
  const showProgress = confirmed && !historical && !!data.target && data.progress !== null && data.remaining !== null;
  const { excluded, pending, undetermined, undeterminedCost, reviewReasons, estimatedProfit } = data;
  const above = data.status === "exceeded";
  const headline = above ? "Sales above target" : "Sales still needed";
  const amount = above ? data.salesAboveTarget : data.remaining;
  const hasTarget = data.target !== null && data.target > 0;
  const question = showProgress && data.status === "below_target" && amount !== null
    ? `Why do I need ${formatMoney(amount)} more in sales to reach my recovery target?`
    : showProgress && above && amount !== null
      ? `Why are my sales ${formatMoney(amount)} above my recovery target?`
      : hasTarget
        ? `How did you calculate my recovery target of ${formatMoney(data.target!)} this month?`
        : "Why is my recovery target unavailable this month?";
  const stack = fontScale > 1.2 || width < 350 || (amount !== null && formatMoney(amount).length * fontScale > 12);
  const resultColor = estimatedProfit < 0 ? t.statusText.critical : t.statusText.good;
  return (
    <Card tint style={{ gap: space.md, padding: space.lg }}>
      <View style={styles.row}>
        <T style={{ color: t.textSecondary, fontFamily: font.sansSemibold, fontSize: typeScale.bodySm }}>{monthLabel(data.month)}</T>
        <T style={{ fontSize: typeScale.label, fontFamily: font.sansSemibold, color: status.tone ? t.statusText[status.tone] : t.textMuted }}>
          {status.label}
        </T>
      </View>
      {showProgress ? (
        <View style={stack ? { gap: space.md, alignItems: "center" } : styles.row}>
          {data.status === "reached" ? (
            <T variant="title" style={{ flexShrink: 1, flexBasis: stack ? "auto" : 150, flexGrow: 1 }}>Sales cover your operating costs.</T>
          ) : amount !== null ? (
            <View accessible accessibilityLabel={`${headline}, ${formatMoney(amount)}`}
              style={{ gap: space.xs, alignItems: stack ? "center" : "flex-start", flexShrink: 1 }}>
              <T style={{ fontFamily: font.sansSemibold, color: t.textSecondary }}>{headline}</T>
              <Money value={amount} size={typeScale.titleLg} weight="semibold" />
              {!above ? <T variant="caption">To break even this month</T> : null}
            </View>
          ) : null}
          <RecoveryMeter progress={data.progress!} />
        </View>
      ) : (
        <View style={{ gap: space.xs }}>
          {data.target !== null && data.target > 0 ? (
            <>
              <T variant="caption">{historical ? `Historical estimate using the margin from ${monthLabel(data.marginBasisMonth)}` : "Estimated target before review"}</T>
              <Money value={data.target} size={typeScale.titleLg} weight="semibold" />
            </>
          ) : data.status === "no_positive_margin" ? (
            <T>Sales need to exceed supplies and sales costs before we can estimate your target.</T>
          ) : data.status === "no_fixed_costs" ? (
            <T>Add any monthly bills you pay to see a target.</T>
          ) : !reviewReasons.length ? (
            <T>Record sales and costs to estimate this month's target.</T>
          ) : null}
        </View>
      )}
      <View style={[styles.row, styles.divider, { borderColor: t.border }]}>
        <Figure label="Sales so far" value={formatMoney(data.sales)} />
        {showProgress ? <Figure label="Break-even target" value={formatMoney(data.target!)} /> : null}
      </View>
      {(showProgress || data.status === "no_positive_margin" || data.status === "no_fixed_costs") && estimatedProfit !== 0 ? (
        <T style={{ fontSize: typeScale.bodySm, color: t.textSecondary }}>
          {estimatedProfit < 0 ? "Estimated operating loss  " : "Estimated operating profit  "}
          <T style={[styles.number, { color: resultColor }]}>{formatMoney(Math.abs(estimatedProfit))}</T>
        </T>
      ) : null}
      {reviewReasons.map((reason) => <Callout key={reason} tone="warn">{reason}</Callout>)}
      {undeterminedCost && undeterminedCost.count > 0 ? (
        <View style={{ gap: space.sm }}>
          <T style={{ fontSize: typeScale.bodySm, fontVariant: ["tabular-nums"] }}>
            {`${undeterminedCost.count} ${undeterminedCost.count === 1 ? "expense needs" : "expenses need"} a cost type. ${formatMoney(undeterminedCost.amount)} counts as spending but is excluded from break-even.`}
          </T>
          <Button title="Review cost types" variant="secondary" onPress={onReviewCosts} />
        </View>
      ) : null}
      {undetermined && undetermined.count > 0 ? (
        <View style={{ gap: space.sm }}>
          <T style={{ fontSize: typeScale.bodySm, fontVariant: ["tabular-nums"] }}>
            {`${undetermined.count} expense${undetermined.count === 1 ? "" : "s"} totaling ${formatMoney(undetermined.amount)} need${undetermined.count === 1 ? "s" : ""} a category to count toward break-even.`}
          </T>
          <Button title={`Review ${undetermined.count} expense${undetermined.count === 1 ? "" : "s"}`}
            variant="secondary" onPress={onReviewCategories} />
        </View>
      ) : null}
      {pending.count ? (
        <T variant="caption">{`${pending.count} expense${pending.count === 1 ? "" : "s"} (${formatMoney(pending.amount)}) awaiting review. These costs are still outside the estimate.`}</T>
      ) : null}
      {excluded.count ? (
        <T variant="caption">{`${excluded.count} payment${excluded.count === 1 ? "" : "s"} totaling ${formatMoney(excluded.amount)} excluded from operating costs. You can still see these payments in Records.`}</T>
      ) : null}
      {pending.count || excluded.count || reviewReasons.length > (undetermined?.count ? 1 : 0) + (undeterminedCost?.count ? 1 : 0) || data.marginWarning ? (
        <Button title="Review in Records" variant="secondary" onPress={onReview} />
      ) : null}
      <View style={{ borderTopColor: t.border, borderTopWidth: StyleSheet.hairlineWidth }}>
        <Disclosure title="How is this calculated?">
          <View style={{ gap: space.sm, marginBottom: space.md }}>
            <T variant="caption">We divide your monthly bills by the share of each sale left after supplies and sales costs.</T>
            {data.marginRatio !== null && data.marginRatio > 0 && data.target !== null ? (
              <T style={[styles.number, { fontSize: typeScale.bodySm }]}>{`${formatMoney(data.costs.fixed)} ÷ ${Number(data.marginRatio.toPrecision(5))} ≈ ${formatMoney(data.target)}`}</T>
            ) : null}
            <T variant="caption">
              {`Monthly bills include ${formatMoney(data.costs.recordedFixed)} recorded${data.costs.expectedBills ? ` and ${formatMoney(data.costs.expectedBills)} in expected bills still unpaid` : ""}. We use reviewed records for this business through ${formatFinancialDate(data.asOf)} and leave out duplicates and expenses missing a category.`}
            </T>
          </View>
        </Disclosure>
        <Button title={hasTarget ? "Explain this number" : "Ask about my target"} variant="secondary" onPress={() => onAsk(question)} />
      </View>
    </Card>
  );
}

function Figure({ label, value, color }: { label: string; value: string; color?: string }) {
  return (
    <View style={{ flexGrow: 1, flexBasis: 108, gap: space.xs }}>
      <T variant="caption">{label}</T>
      <T style={[styles.number, color ? { color } : {}]}>{value}</T>
    </View>
  );
}

function SalesSplitCard({ data, onAsk }: { data: RecoveryTarget; onAsk: (question: string) => void }) {
  const t = useTheme();
  const kept = data.marginRatio;
  return (
    <Card>
      <SectionTitle question={kept !== null && kept > 0 && data.sales > 0 && data.status !== "needs_review" ? "Where each ₱1 goes" : "Where your sales go"} icon="pie-chart-outline" />
      {data.marginBasis === "previous_month" || data.sales === 0 ? (
        <T variant="caption" style={{ marginTop: space.sm }}>Record some sales to see how much of each sale is left for your bills.</T>
      ) : kept === null || kept <= 0 || data.marginWarning || data.status === "needs_review" ? (
        <View style={{ gap: space.xs, marginTop: space.sm }}>
          {data.marginPercent !== null ? <T>{`Contribution margin ${data.marginPercent}%`}</T> : null}
          <T variant="caption">
            {data.marginWarning === "negative"
              ? `Supplies and sales costs exceed sales by ${formatMoney(Math.abs(data.contributionMargin))}.`
              : data.marginWarning === "zero"
                ? "Supplies and sales costs equal sales. Nothing is left for bills."
                : "Review the records before relying on the sales split."}
          </T>
        </View>
      ) : (
        <View style={{ gap: space.sm, marginTop: space.sm }}>
          <T variant="caption">After supplies and sales costs, the rest covers your bills. Anything left is profit.</T>
          <View style={{ flexDirection: "row", height: 14, borderRadius: 7, overflow: "hidden", backgroundColor: t.surfaceSunken }}>
            <View style={{ flex: Math.max(0, 1 - kept), backgroundColor: t.textMuted }} />
            <View style={{ flex: kept, backgroundColor: t.brandText }} />
          </View>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.sm, justifyContent: "space-between" }}>
            <Figure label="Supplies & sales costs" value={perPeso(1 - kept)} color={t.textSecondary} />
            <Figure label="Left for bills and profit" value={perPeso(kept)} color={t.brandText} />
          </View>
          <View style={[styles.row, styles.divider, { borderColor: t.border }]}>
            <T variant="caption">{`Contribution margin ${data.marginPercent}%`}</T>
            <Money value={data.contributionMargin} />
          </View>
        </View>
      )}
      {data.marginPercent !== null && data.marginBasis === "this_month" ? (
        <Button title="Explain my margin" variant="ghost" onPress={() => onAsk("How did you calculate my contribution margin?")} />
      ) : null}
    </Card>
  );
}

function CostGroup({ data, fixed }: { data: RecoveryTarget; fixed: boolean }) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  const title = fixed ? "Monthly bills" : "Supplies & sales costs";
  const amount = fixed ? data.costs.fixed : data.costs.variable;
  const percent = `${(amount / data.costs.total * 100).toFixed(1)}%` as const;
  const lines = [
    ...data.categories.filter(c => c.costType === (fixed ? "FIXED" : "VARIABLE"))
      .map(c => ({ key: `category-${c.categoryId}`, name: c.name, amount: c.amount })),
    ...(fixed ? data.expectedBills.map((b, index) => ({
      key: `bill-${index}`, name: `${b.label} (expected ${b.dueDate})`, amount: b.amount,
    })) : []),
  ];
  const items = `${lines.length} item${lines.length === 1 ? "" : "s"}`;
  const content = (
    <>
      <View style={styles.row}>
        <T style={{ fontFamily: font.sansSemibold }}>{title}</T>
        <Money value={amount} weight="semibold" />
      </View>
      <View style={[styles.row, { gap: space.sm }]}>
        <View style={{ flexGrow: 1, flexBasis: 112, backgroundColor: t.surfaceSunken, borderRadius: 4 }}>
          <View style={{ width: percent, height: 8, borderRadius: 4, backgroundColor: fixed ? t.brandText : t.textMuted }} />
        </View>
        <T variant="caption" style={{ fontFamily: font.monoMedium, fontVariant: ["tabular-nums"] }}>{percent}</T>
        {lines.length ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: space.xs }}>
            <T variant="caption" style={{ color: t.brandText }}>{items}</T>
            <Ionicons name={open ? "chevron-up" : "chevron-down"} color={t.textMuted} size={16} />
          </View>
        ) : null}
      </View>
    </>
  );
  return (
    <View style={[styles.divider, { borderColor: t.border }]}>
      {lines.length ? (
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }}
          accessibilityLabel={`${title}, ${formatMoney(amount)}, ${percent}, ${items}`}
          accessibilityHint={open ? "Hide the breakdown" : "Show the breakdown"}
          onPress={() => { haptics.tapped(); setOpen(!open); }}
          style={({ pressed }) => ({ gap: space.sm, minHeight: TAP_FLOOR, opacity: pressed ? 0.8 : 1 })}>
          {content}
        </Pressable>
      ) : <View style={{ gap: space.sm }}>{content}</View>}
      {open && lines.map(line => (
        <View key={line.key} style={[styles.row, { marginTop: space.sm }]}>
          <T style={{ flexGrow: 1, flexBasis: 100, color: t.textSecondary, fontSize: typeScale.bodySm }}>{line.name}</T>
          <Money value={line.amount} size={typeScale.bodySm} />
        </View>
      ))}
    </View>
  );
}

function CostCard({ data, onCategories, onAsk }: { data: RecoveryTarget; onCategories: () => void; onAsk: (question: string) => void }) {
  return (
    <Card style={{ gap: space.md }}>
      <SectionTitle question="Cost breakdown" icon="layers-outline" />
      {data.costs.total === 0 ? (
        <T variant="caption">No operating costs counted this month yet.</T>
      ) : (
        <>
          <View style={{ gap: space.xs }}>
            <T variant="caption">Total operating costs</T>
            <Money value={data.costs.total} size={typeScale.subpageTitle} weight="semibold" />
            {data.costs.expectedBills > 0 ? (
              <T variant="caption">{`Includes ${formatMoney(data.costs.expectedBills)} in expected bills.`}</T>
            ) : null}
          </View>
          <CostGroup data={data} fixed />
          <CostGroup data={data} fixed={false} />
          {data.costs.fixed > 0 ? (
            <Button title="Explain monthly bills" variant="ghost" onPress={() => onAsk("Which monthly bills count toward my recovery target?")} />
          ) : null}
          <Button title="Manage cost types" variant="ghost" onPress={onCategories} />
        </>
      )}
    </Card>
  );
}

const styles = StyleSheet.create({
  number: { fontFamily: font.monoSemibold, fontVariant: ["tabular-nums"] },
  row: { flexDirection: "row", flexWrap: "wrap", gap: space.md, alignItems: "center", justifyContent: "space-between" },
  divider: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: space.md },
});

type TrendPeriod = (typeof MONTHS)[number]["value"];
type MonthRange = { startMonth: string; endMonth: string };

function monthInput(value: string) {
  const digits = value.replace(/\D/g, "").slice(0, 6);
  return digits.length <= 4 ? digits : `${digits.slice(0, 4)}-${digits.slice(4)}`;
}

function rangeError({ startMonth, endMonth }: MonthRange, current: string) {
  const valid = /^[1-9]\d{3}-(0[1-9]|1[0-2])$/;
  if (!valid.test(startMonth) || !valid.test(endMonth)) return "Enter both months as YYYY-MM.";
  if (startMonth < "1900-01" || endMonth < "1900-01") return "Choose January 1900 or later.";
  if (startMonth > endMonth) return "The end month cannot be before the start month.";
  if (endMonth > current) return "Choose a month that isn't in the future.";
  const index = (m: string) => Number(m.slice(0, 4)) * 12 + Number(m.slice(5));
  if (index(endMonth) - index(startMonth) >= 36) return "Choose up to 36 months.";
  return null;
}

function TrendCard({ data, businessProfileId }: { data: RecoveryTarget; businessProfileId: number }) {
  const [period, setPeriod] = useState<TrendPeriod>(6);
  const [draft, setDraft] = useState<MonthRange>({ startMonth: data.history[0]?.month ?? data.month, endMonth: data.month });
  const [range, setRange] = useState<MonthRange | null>(null);
  const [error, setError] = useState<string | null>(null);
  const custom = period === "custom";
  const ready = !custom || range !== null;
  const query = custom ? { businessProfileId, ...range } : { businessProfileId, months: period };
  const trends = useInsight<RecoveryTarget>("/insights/recovery-target", query, [businessProfileId, period, range], { enabled: ready && period !== 6 });
  const history = period === 6 ? data.history : trends.data?.history;

  function edit(patch: Partial<MonthRange>) {
    setDraft({ ...draft, ...patch });
    setError(null);
    setRange(null);
  }

  function apply() {
    const reason = rangeError(draft, data.month);
    setError(reason);
    if (!reason) setRange(draft);
  }

  return (
    <Card>
      <SectionTitle question="Monthly recovery trends" icon="trending-up-outline" />
      <View style={{ marginTop: space.sm, gap: space.md }}>
        <SegmentedControl options={MONTHS} value={period} onChange={setPeriod} accessibilityLabel="Months shown" />
        {custom ? (
          <View>
            <T variant="caption" style={{ marginBottom: space.sm }}>Enter year and month (YYYY-MM).</T>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.sm }}>
              <View style={{ flexGrow: 1, flexBasis: 112 }}>
                <Field label="Start month" value={draft.startMonth} onChangeText={(value) => edit({ startMonth: monthInput(value) })} keyboardType="number-pad" />
              </View>
              <View style={{ flexGrow: 1, flexBasis: 112 }}>
                <Field label="End month" value={draft.endMonth} onChangeText={(value) => edit({ endMonth: monthInput(value) })} keyboardType="number-pad" />
              </View>
            </View>
            {error ? <ErrorNote>{error}</ErrorNote> : null}
            <Button title="Apply range" variant="secondary" onPress={apply} />
          </View>
        ) : null}
        {trends.error ? (
          <>
            <ErrorNote>{history ? `Showing the previous trend results. ${trends.error}` : trends.error}</ErrorNote>
            <Button title="Retry trends" variant="secondary" onPress={trends.load} />
          </>
        ) : null}
        {trends.loading ? <SkeletonCard style={{ height: 120 }} /> : null}
      </View>
      {history ? <TrendRows key={`${period}:${range?.startMonth}:${range?.endMonth}`} history={history} /> : null}
    </Card>
  );
}

function TrendRows({ history }: { history: RecoveryTarget["history"] }) {
  const t = useTheme();
  const [expanded, setExpanded] = useState(false);
  const months = [...history].reverse();
  const scale = Math.max(1, ...history.flatMap(m => [m.sales, m.target ?? 0]));
  const visible = expanded ? months : months.slice(0, 6);
  return (
    <View style={{ gap: space.lg, marginTop: space.lg }}>
      <T variant="caption">Bars show sales. The vertical mark shows each month's break-even target.</T>
      {visible.map(m => {
        const status = HISTORY_LABEL[m.status] ?? m.status;
        const target = m.target === null ? "unavailable" : formatMoney(m.target);
        const color = m.status === "reached" ? t.statusText.good
          : m.status === "needs_review" ? t.statusText.warning : t.textSecondary;
        return (
          <View key={m.month} accessible style={{ gap: space.sm }}
            accessibilityLabel={`${monthLabel(m.month)}, sales ${formatMoney(m.sales)}, target ${target}, ${status}`}>
            <View style={styles.row}>
              <T style={{ fontFamily: font.sansSemibold }}>{monthLabel(m.month)}</T>
              <T variant="caption" style={{ color }}>{status}</T>
            </View>
            {m.status !== "no_data" ? (
              <>
                <View style={{ height: 8, borderRadius: 4, backgroundColor: t.surfaceSunken }}>
                  <View style={{ height: 8, borderRadius: 4, width: `${(m.sales / scale) * 100}%`, backgroundColor: t.brandText }} />
                  {m.target ? (
                    <View style={{ position: "absolute", left: `${(m.target / scale) * 100}%`, marginLeft: -2, top: -4,
                      width: 5, height: 16, borderWidth: 1, borderColor: t.surface, borderRadius: 2, backgroundColor: t.textPrimary }} />
                  ) : null}
                </View>
                <View style={[styles.row, { gap: space.xs }]}>
                  <T variant="caption" style={{ fontVariant: ["tabular-nums"] }}>{`Sales ${formatMoney(m.sales)}`}</T>
                  <T variant="caption" style={{ fontVariant: ["tabular-nums"] }}>{`Target ${target}`}</T>
                </View>
              </>
            ) : null}
          </View>
        );
      })}
      {months.length > 6 ? (
        <Button title={expanded ? "Show fewer months" : `Show all ${months.length} months`}
          variant="secondary" onPress={() => setExpanded(!expanded)} />
      ) : null}
    </View>
  );
}
