import { useState } from "react";
import {
  Keyboard, KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Ionicons from "@expo/vector-icons/Ionicons";
import { useAiChat } from "../context/AiChatContext";
import { useTheme } from "../context/ThemeContext";
import { previousPeriodCaption } from "../lib/dashboardFigures";
import type { DashboardExpenseOverview } from "../lib/expenseOverview";
import { formatMoney, formatPercent, roundMoneyToCentavos } from "../lib/money";
import { EMPTY_MARGIN_DRAFT, marginAdvice, marginQuestion, marginResult, readMarginDraft, type MarginMode } from "../lib/netMargin";
import { formatDayRange, periodLabel, periodPhrase, type PeriodSelection } from "../lib/reportingPeriod";
import type { DashboardSummary } from "../lib/types";
import { font, radius, space } from "../theme/tokens";
import { CONTENT_WIDTH, ContentScrollView } from "./ContentScrollView";
import { RisingSheet } from "./RisingSheet";
import { TAP_FLOOR } from "./touchTarget";
import { Button, Disclosure, Field, SegmentedControl, T } from "./ui";

function AmountRow({ label, amount, signed = false }: { label: string; amount: number; signed?: boolean }) {
  const t = useTheme();
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", gap: space.sm }}>
      <T style={{ flexShrink: 1, color: t.textSecondary }}>{label}</T>
      <T style={{ flexShrink: 1, fontFamily: font.monoMedium, fontVariant: ["tabular-nums"] }}>
        {formatMoney(amount, { signed: signed && amount !== 0 })}
      </T>
    </View>
  );
}

export function NetImprovementSheet({
  businessName,
  selection,
  summary,
  overview,
  loading,
  failed,
  onRetry,
  onClose,
  onOpenOpportunities,
  onOpenChat,
}: {
  businessName: string;
  selection: PeriodSelection;
  summary: DashboardSummary;
  overview: DashboardExpenseOverview | null;
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  onClose: () => void;
  onOpenOpportunities: () => void;
  onOpenChat: () => void;
}) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const chat = useAiChat();
  const [handoffToChat, setHandoffToChat] = useState(false);
  const [draft, setDraft] = useState(EMPTY_MARGIN_DRAFT);
  const allTime = selection.kind === "all";
  const start = summary.period?.start ?? summary.periodStart?.slice(0, 10);
  const end = summary.period?.end ?? summary.periodEnd?.slice(0, 10);
  let dateRange: string | null = null;
  if (!allTime && start && end) {
    const startYear = start.slice(0, 4);
    const endYear = end.slice(0, 4);
    dateRange = startYear === endYear
      ? `${formatDayRange(start, end)}, ${startYear}`
      : `${formatDayRange(start, start)}, ${startYear} to ${formatDayRange(end, end)}, ${endYear}`;
  }
  const sales = summary.overview.totalSalesReference;
  const expenses = summary.overview.totalExpenses;
  const net = roundMoneyToCentavos(sales - expenses);
  const netExplanation = net < 0
    ? `Expenses exceeded sales by ${formatMoney(-net)}.`
    : net > 0
      ? `Sales exceeded expenses by ${formatMoney(net)}.`
      : sales === 0 && expenses === 0
        ? "No sales or expenses were recorded for this period."
        : "Recorded sales and expenses were equal.";
  const comparison = !allTime && summary.periodComparison &&
    (summary.periodComparison.sales.previous !== 0 || summary.periodComparison.expenses.previous !== 0)
    ? summary.periodComparison
    : null;
  const categoryComparison = overview?.comparison?.status === "available" ? overview.comparison.data : null;
  const categoryWindow = categoryComparison?.period;
  const matchesCurrentDates = categoryWindow?.start === start && categoryWindow?.end === end;
  const canCompareCategories = Boolean(matchesCurrentDates && comparison && categoryWindow?.previous &&
    categoryWindow.previous.start === comparison.previousStart.slice(0, 10) &&
    categoryWindow.previous.end === comparison.previousEnd.slice(0, 10));
  const categoryAmounts = (canCompareCategories && categoryComparison
    ? categoryComparison.categoryTrends.map(({ categoryId, categoryName, change }) => ({
        categoryId, categoryName, amount: change,
      }))
    : summary.expenseCategoryBreakdown.map(({ categoryId, categoryName, total }) => ({
        categoryId, categoryName, amount: total,
      })))
    .filter(({ amount }) => amount > 0)
    .sort((a, b) => b.amount - a.amount || a.categoryName.localeCompare(b.categoryName))
    .slice(0, 3);
  const topOpportunity = overview?.topOpportunity?.status === "available" ? overview.topOpportunity.data : null;
  const mismatchedDates = Boolean(categoryWindow && !matchesCurrentDates);
  const opportunity = !allTime && !mismatchedDates && topOpportunity?.confidence !== "limited" ? topOpportunity : null;
  const partialFailure = !allTime && (failed || mismatchedDates || overview?.comparison?.status === "unavailable" ||
    overview?.topOpportunity?.status === "unavailable");

  const { errors } = readMarginDraft(draft);
  const result = allTime ? null : marginResult(sales, expenses, draft);
  const advice = result ? marginAdvice(result) : null;
  const edit = (change: Partial<typeof draft>) => setDraft({ ...draft, ...change });

  function close() {
    if (Keyboard.isVisible()) Keyboard.dismiss();
    onClose();
  }

  function openChat() {
    close();
    chat.newChat();
    const phrase = allTime ? "across all time" : periodPhrase(selection);
    chat.prepareQuestion(marginQuestion(phrase, result), undefined, undefined, "Dashboard");
    onOpenChat();
  }

  function askAboutNet() {
    if (Platform.OS === "ios") setHandoffToChat(true);
    else openChat();
  }

  return (
    <Modal
      visible={!handoffToChat}
      transparent
      animationType="none"
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={close}
      onDismiss={() => {
        if (handoffToChat) openChat();
      }}
    >
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : "height"} style={{ flex: 1, backgroundColor: t.scrim }}>
        <RisingSheet>
          <Pressable onPress={close} accessible={false} importantForAccessibility="no-hide-descendants" style={StyleSheet.absoluteFill} />
          <View accessibilityViewIsModal onAccessibilityEscape={close} style={{
            alignSelf: "center",
            width: "100%",
            maxWidth: CONTENT_WIDTH,
            maxHeight: "92%",
            flexShrink: 1,
            backgroundColor: t.surfaceRaised,
            borderTopLeftRadius: radius.xl,
            borderTopRightRadius: radius.xl,
          }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm, padding: space.lg, paddingBottom: space.sm }}>
              <View style={{ flex: 1 }}>
                <T variant="heading" accessibilityRole="header">Improve your Net</T>
                <T variant="caption">{businessName} · {periodLabel(selection)}</T>
                {dateRange ? <T variant="caption">{dateRange}</T> : null}
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Close Improve your Net"
                onPress={close}
                style={({ pressed }) => ({
                  width: TAP_FLOOR, height: TAP_FLOOR, alignItems: "center", justifyContent: "center", opacity: pressed ? 0.7 : 1,
                })}
              >
                <Ionicons name="close" size={22} color={t.textMuted} />
              </Pressable>
            </View>

            <ContentScrollView style={{ flexShrink: 1 }} contentContainerStyle={{
              paddingHorizontal: space.lg, paddingTop: space.sm, paddingBottom: insets.bottom + space.xl, gap: space.lg,
            }}>
              <View style={{ gap: space.sm, borderBottomWidth: 1, borderColor: t.border, paddingBottom: space.lg }}>
                <T style={{ fontFamily: font.sansSemibold }}>{netExplanation}</T>
                {sales === 0 && expenses > 0 ? (
                  <T style={{ color: t.textSecondary }}>Check whether any sales are missing from this period.</T>
                ) : null}
                <AmountRow label="Recorded sales" amount={sales} />
                <AmountRow label="Recorded expenses" amount={expenses} />
                <AmountRow label="Net" amount={net} signed />
              </View>

              {comparison ? (
                <View style={{ gap: space.sm }}>
                  <T variant="title" accessibilityRole="header">Compared with {previousPeriodCaption(comparison)}</T>
                  <AmountRow label="Sales change" amount={comparison.sales.changeAmount} signed />
                  <AmountRow label="Expense change" amount={comparison.expenses.changeAmount} signed />
                </View>
              ) : !allTime && (sales !== 0 || expenses !== 0) ? (
                <T style={{ color: t.textSecondary }}>There isn’t enough earlier data to compare with this period.</T>
              ) : null}

              <View style={{ gap: space.sm }}>
                <T variant="title" accessibilityRole="header">{canCompareCategories ? "Biggest expense increases" : "Largest recorded expense categories"}</T>
                {categoryAmounts.length === 0 ? (
                  <T style={{ color: t.textSecondary }}>{canCompareCategories ? "No expense category increased." : "No expenses were recorded for this period."}</T>
                ) : categoryAmounts.map(({ categoryId, categoryName, amount }) => (
                  <AmountRow key={categoryId} label={categoryName} amount={amount} signed={canCompareCategories} />
                ))}
                {!allTime && loading ? <T variant="caption" accessibilityLiveRegion="polite">Checking expense details…</T> : null}
                {partialFailure ? (
                  <>
                    <T style={{ color: t.textSecondary }} accessibilityLiveRegion="polite">Some expense details are unavailable.</T>
                    <Button title="Retry expense details" variant="secondary" onPress={onRetry} loading={loading} />
                  </>
                ) : null}
                {opportunity ? (
                  <View style={{ gap: space.xs }}>
                    <T variant="label">Reduction opportunity</T>
                    <T style={{ color: t.textSecondary }}>{opportunity.observation}</T>
                  </View>
                ) : null}
                {allTime ? (
                  <T style={{ color: t.textSecondary }}>Choose a week or month to calculate gross margin or see reduction opportunities.</T>
                ) : (
                  <Button title="Review reduction opportunities" variant="secondary" onPress={() => {
                    close();
                    onOpenOpportunities();
                  }} />
                )}
              </View>

              {!allTime ? (
                <View style={{ borderTopWidth: 1, borderColor: t.border, paddingTop: space.sm }}>
                  <Disclosure title="Calculate gross margin">
                    {sales <= 0 ? (
                      <T style={{ color: t.textSecondary }}>Gross margin needs recorded sales greater than zero for this period.</T>
                    ) : (
                      <View style={{ gap: space.sm }}>
                        <SegmentedControl<MarginMode>
                          accessibilityLabel="How to enter your costs"
                          options={[{ label: "Total cost", value: "total" }, { label: "Per item", value: "item" }] as const}
                          value={draft.mode}
                          onChange={(mode) => edit({ mode })}
                        />
                        {draft.mode === "total" ? (
                          <Field
                            label="Cost of goods sold"
                            hint="Enter the total cost of the goods you sold in this period, in pesos."
                            value={draft.costOfGoods}
                            onChangeText={(costOfGoods) => edit({ costOfGoods })}
                            keyboardType="decimal-pad"
                            error={errors.costOfGoods ?? null}
                          />
                        ) : (
                          <>
                            <Field
                              label="Items sold"
                              hint="How many items you sold in this period."
                              value={draft.units}
                              onChangeText={(units) => edit({ units })}
                              keyboardType="number-pad"
                              error={errors.units ?? null}
                            />
                            <Field
                              label="Cost per item"
                              hint="What one item costs you to buy or make, in pesos."
                              value={draft.costPerItem}
                              onChangeText={(costPerItem) => edit({ costPerItem })}
                              keyboardType="decimal-pad"
                              error={errors.costPerItem ?? null}
                            />
                          </>
                        )}
                        <View style={{ gap: space.xs, borderRadius: radius.md, backgroundColor: t.surfaceSunken, padding: space.sm }}>
                          <T variant="caption">Gross margin (%) = (Sales − Cost of goods sold) ÷ Sales × 100</T>
                          {draft.mode === "item" ? <T variant="caption">Average selling price = Total sales ÷ Items sold</T> : null}
                        </View>
                        {result ? (
                          <View accessibilityLiveRegion="polite" style={{ gap: space.sm }}>
                            {result.perItem ? (
                              <>
                                <AmountRow label="Average selling price" amount={result.perItem.averagePrice} />
                                <AmountRow label="Profit per item" amount={result.perItem.profitPerItem} />
                              </>
                            ) : null}
                            <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", gap: space.sm }}>
                              <T style={{ flexShrink: 1, color: t.textSecondary }}>Gross margin</T>
                              <T style={{ color: result.grossMargin <= 0 ? t.statusText.critical : t.brandText, fontFamily: font.monoSemibold }}>
                                {formatPercent(result.grossMargin, 1)}
                              </T>
                            </View>
                            <AmountRow label="Other costs" amount={result.otherCosts} />
                            {result.perItem && result.perItem.breakEvenUnits !== null ? (
                              <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", gap: space.sm }}>
                                <T style={{ flexShrink: 1, color: t.textSecondary }}>Items to break even</T>
                                <T style={{ fontFamily: font.monoMedium, fontVariant: ["tabular-nums"] }}>{result.perItem.breakEvenUnits.toLocaleString("en-US")}</T>
                              </View>
                            ) : null}
                            {advice ? (
                              <View style={{ gap: space.xs, borderRadius: radius.md, padding: space.md,
                                backgroundColor: result.diagnosis === "covered" ? t.statusSurface.good : t.statusSurface.warning }}>
                                <T style={{ fontFamily: font.sansSemibold }}>{advice.title}</T>
                                <T>{advice.body}</T>
                              </View>
                            ) : null}
                            <T variant="caption">
                              {result.costExceedsExpenses
                                ? "The cost you entered is more than all your recorded expenses, so it is counted on top of them. If you bought this stock, record it as an expense."
                                : "Other costs are your recorded expenses minus the cost of goods, assuming the goods are among them. These figures use your entries and are not saved."}
                            </T>
                          </View>
                        ) : null}
                      </View>
                    )}
                  </Disclosure>
                </View>
              ) : null}

              <Button title="Ask FinSight" onPress={askAboutNet} />
              {result ? <T variant="caption">Your entries go with the question, so the answer can use them.</T> : null}
            </ContentScrollView>
          </View>
        </RisingSheet>
      </KeyboardAvoidingView>
    </Modal>
  );
}
