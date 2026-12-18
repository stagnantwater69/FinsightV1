import { ContentScrollView } from "../components/ContentScrollView";
import { useEffect, useState } from "react";
import { KeyboardAvoidingView, Platform, Pressable, TextInput, View } from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Card, ErrorNote, Money, Screen, SelectChip, T } from "../components/ui";
import { AskFinSight } from "../components/AskFinSight";
import { AskFinSightFab } from "../components/AskFinSightFab";
import { useFabClearance } from "../components/floatingTabBarLayout";
import { InsightHeader } from "../components/InsightsShared";
import { useBusinessProfiles } from "../context/BusinessProfileContext";
import { api, errorMessage } from "../lib/api";
import { availableFundsProvenance } from "../lib/financialPosition";
import * as haptics from "../lib/haptics";
import { formatMoney } from "../lib/money";
import { font, space, typeScale } from "../theme/tokens";
import { TAP_FLOOR } from "../components/touchTarget";
import { useTheme } from "../context/ThemeContext";
import { ReportingPeriodScope, useReportingPeriod } from "../context/ReportingPeriodContext";
import { PeriodSelector } from "../components/PeriodSelector";
import { periodLabel, periodParams } from "../lib/reportingPeriod";
import {
  QUICK_AMOUNTS,
  amountValidationError,
  isQuickAmountSelected,
  parseAmount,
  quickAmountValue,
} from "../lib/spendingImpactForm";
import type { SpendingImpact } from "../lib/types";
import type { InsightsScreenProps } from "../navigation/types";
import { SpendingPaymentPlans } from "./spendingImpact/SpendingPaymentPlans";

// ---------------------------------------------------------------- Spending impact

export function SpendingImpactScreen(props: InsightsScreenProps<"SpendingImpact">) {
  const { selected } = useBusinessProfiles();
  return (
    <ReportingPeriodScope scope="spending-impact">
      <SpendingImpactContent key={selected?.id} {...props} />
    </ReportingPeriodScope>
  );
}

function SpendingImpactContent({ navigation, route }: InsightsScreenProps<"SpendingImpact">) {
  const t = useTheme();
  const fabClearance = useFabClearance();
  const { statusText } = t;
  const { selected } = useBusinessProfiles();

  // ---- the base calculation ----
  const [amount, setAmount] = useState("");
  const [paymentPlanRevision, resetPaymentPlans] = useState(0);

  // Ask FinSight can prefill this amount. Changes recalculate automatically.
  const prefillAmount: unknown = route?.params?.plannedAmount;
  useEffect(() => {
    if (typeof prefillAmount !== "number" || !Number.isFinite(prefillAmount) || prefillAmount <= 0) return;
    setAmount(String(prefillAmount));
    navigation.setParams({ plannedAmount: undefined });
  }, [prefillAmount, navigation]);
  const amountError = amount.trim() ? amountValidationError(amount) : null;
  const [amountFocused, setAmountFocused] = useState(false);
  const { selection } = useReportingPeriod();
  const [balance, setBalance] = useState<{ key: string; data?: SpendingImpact; error?: string }>();
  const balanceKey = selected && !amountError && parseAmount(amount)
    ? JSON.stringify({ businessProfileId: selected.id, plannedAmount: parseAmount(amount), ...periodParams(selection) })
    : null;
  const data = balance?.key === balanceKey ? balance.data : undefined;
  const error = balance?.key === balanceKey ? balance.error : undefined;
  useEffect(() => {
    if (!balanceKey) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      api.get<SpendingImpact>("/insights/spending-impact", JSON.parse(balanceKey), controller.signal)
        .then(data => { if (!controller.signal.aborted) setBalance({ key: balanceKey, data }); })
        .catch(err => { if (!controller.signal.aborted) setBalance({ key: balanceKey, error: errorMessage(err) }); });
    }, 400);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [balanceKey]);

  const [askOpen, setAskOpen] = useState(false);

  if (!selected) return null;

  const fundsCalculation = data?.availableFundsCalculation ?? null;

  function resetAll() {
    haptics.tapped();
    resetPaymentPlans((revision) => revision + 1);
    setAmount("");
    setBalance(undefined);
  }


  return (
    <Screen safeTop>
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1 }}>
        <ContentScrollView
          // The FAB floats over this list, so the scroll has to end far enough
          // up that it can never cover the last card.
          contentContainerStyle={{ padding: space.lg, paddingBottom: space.xxl + fabClearance }}
        >
          <InsightHeader navigation={navigation} active="SpendingImpact" title="Spending impact" />

          <T variant="caption" style={{ marginTop: -space.sm, marginBottom: space.lg }}>
            Compare monthly installments. Nothing is saved.
          </T>

          <Card style={{ marginBottom: space.lg }}>
            <T style={{ fontSize: typeScale.caption, fontFamily: font.sansSemibold, color: t.brandText, letterSpacing: 1.2, textTransform: "uppercase" }}>
              Planned amount
            </T>
            <View style={{ marginTop: space.sm }}>
              <View style={{ flexDirection: "row", alignItems: "baseline", gap: 4 }}>
                <T style={{ fontSize: typeScale.bodySm, color: t.textMuted, fontFamily: font.mono }} accessibilityElementsHidden importantForAccessibility="no">PHP</T>
                <TextInput
                  value={amount}
                  onChangeText={setAmount}
                  onFocus={() => setAmountFocused(true)}
                  onBlur={() => setAmountFocused(false)}
                  keyboardType="decimal-pad"
                  placeholder="11000"
                  placeholderTextColor={t.textMuted}
                  accessibilityLabel="Planned amount, in Philippine pesos"
                  style={[
                    SENTENCE,
                    sentenceInput(amountError ? statusText.critical : amountFocused ? t.brandText : t.border),
                    { minWidth: 110, color: t.brandText, fontFamily: font.monoSemibold },
                  ]}
                />
              </View>
              {amountError ? <ErrorNote>{amountError}</ErrorNote> : null}
            </View>

            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space.sm }}>
              {QUICK_AMOUNTS.map((preset) => (
                <SelectChip
                  key={preset}
                  label={formatMoney(preset)}
                  selected={isQuickAmountSelected(preset, amount)}
                  accessibilityLabel={`Use ${formatMoney(preset)} as the planned amount`}
                  onPress={() => {
                    setAmount(quickAmountValue(preset));
                  }}
                />
              ))}
              <Pressable
                onPress={resetAll}
                accessibilityRole="button"
                accessibilityLabel="Start a fresh scenario"
                style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 4, minHeight: TAP_FLOOR, paddingHorizontal: space.sm, opacity: pressed ? 0.6 : 1 })}
              >
                <Ionicons name="refresh" size={14} color={t.textMuted} accessibilityElementsHidden importantForAccessibility="no" />
                <T style={{ fontSize: typeScale.caption, fontFamily: font.sansSemibold, color: t.textMuted }}>Reset</T>
              </Pressable>
            </View>
          </Card>

          <SpendingPaymentPlans
            key={`${selected.id}:${paymentPlanRevision}`}
            businessProfileId={selected.id}
            purchase={amount}
          />

          <Card style={{ marginBottom: space.lg }}>
            <T variant="heading" accessibilityRole="header">Business records</T>
            {/* Shared with Home and Expense Insights; changing it re-asks the question. */}
            <View style={{ marginTop: space.lg }}>
              <T variant="label" style={{ marginBottom: space.sm }}>Recorded expenses · {periodLabel(selection)}</T>
              {data && <T variant="body">{formatMoney(data.periodExpenses.before)}</T>}
              <PeriodSelector />
            </View>

            {/* What the check works against, as web's footer line under the scenario. */}
            <View style={{ borderTopWidth: 1, borderTopColor: t.border, paddingTop: space.md, marginTop: space.xs }}>
              {fundsCalculation || data ? (
                <View style={{ flexDirection: "row", alignItems: "baseline", flexWrap: "wrap", gap: 6 }}>
                  <T variant="caption">{fundsCalculation ? `${selected.name}'s recorded available funds:` : "Funds used in this check:"}</T>
                  <Money value={fundsCalculation ? fundsCalculation.calculatedAmount : data!.availableFunds} size={typeScale.caption} weight="semibold" />
                </View>
              ) : (
                <T variant="caption">Checked against your recorded available funds.</T>
              )}
              {fundsCalculation && <T variant="caption">{availableFundsProvenance(fundsCalculation)}</T>}
            </View>

            {error ? <View style={{ marginTop: space.md }}><ErrorNote>{error}</ErrorNote></View> : null}
          </Card>
        </ContentScrollView>
      </KeyboardAvoidingView>

      {/*
        Outside the ScrollView so it stays put while the page moves under it —
        the same placement and the same reasoning as Home. The question an
        owner wants to ask an insight is usually prompted by something they
        have just scrolled past, which a button pinned to the end of the page
        is the worst possible place for.
      */}
      <AskFinSightFab onPress={() => setAskOpen(true)} />

      <AskFinSight visible={askOpen} onClose={() => setAskOpen(false)} module="Spending Impact" />
    </Screen>
  );
}

/** The sentence's type: web's display question, at a phone's size. */
const SENTENCE = { fontFamily: font.display, fontSize: typeScale.subpageTitle, lineHeight: 34, letterSpacing: -0.3 } as const;

/** An input set inside the sentence: underlined like a blank on a form, not boxed. */
function sentenceInput(lineColor: string) {
  return { borderBottomWidth: 2, borderBottomColor: lineColor, paddingVertical: 0, paddingHorizontal: 2, minHeight: TAP_FLOOR } as const;
}
