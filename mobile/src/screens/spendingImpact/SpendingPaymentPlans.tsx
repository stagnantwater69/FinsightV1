import { useEffect, useState } from "react";
import { View } from "react-native";
import { Button, Card, ErrorNote, Field, SegmentedControl, T } from "../../components/ui";
import { useTheme } from "../../context/ThemeContext";
import { api, errorMessage } from "../../lib/api";
import { formatFinancialDate } from "../../lib/financialPosition";
import { formatMoney, MAX_AMOUNT, parseAmountInput } from "../../lib/money";
import { installmentRateInput, type InterestPeriod, type InstallmentComparison, type SpendingPaymentPlanInput } from "../../lib/spendingImpactPlans";
import { font, space, typeScale } from "../../theme/tokens";

const EXAMPLE_MONTHLY_RATE = 3;
/** Long enough that typing a price sends one request, short enough to feel immediate. */
const AUTO_RUN_DELAY_MS = 400;
type Scenario = InstallmentComparison["scenarios"][number];

function readAmount(raw: string): number | null {
  const value = parseAmountInput(raw);
  const decimals = raw.trim().split(".")[1]?.length ?? 0;
  return value !== null && value >= 0 && value <= MAX_AMOUNT && decimals <= 2 ? value : null;
}

export function SpendingPaymentPlans({ businessProfileId, purchase }: {
  businessProfileId: number;
  purchase: string;
}) {
  const t = useTheme();
  const [retry, setRetry] = useState(0);
  const [rateDraft, setRateDraft] = useState(String(EXAMPLE_MONTHLY_RATE));
  const [period, setPeriod] = useState<InterestPeriod>("monthly");
  const { rates, error: rateError, hint } = installmentRateInput(rateDraft, period);
  const [execution, setExecution] = useState<{ key: string; busy: boolean; result?: InstallmentComparison; message?: string } | null>(null);
  const purchaseAmount = readAmount(purchase);
  const requestKey = purchaseAmount && rates ? JSON.stringify({
    businessProfileId, purchaseAmount, ...rates, includeInstallmentOptions: true, installmentTerm: 24,
  }) : null;
  const current = execution?.key === requestKey ? execution : null;
  const result = current?.result;
  useEffect(() => {
    if (requestKey === null) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setExecution({ key: requestKey, busy: true });
      try {
        const result = await api.post<InstallmentComparison>(
          "/insights/spending-impact/payment-plans",
          JSON.parse(requestKey) as SpendingPaymentPlanInput,
          controller.signal,
        );
        if (!controller.signal.aborted) setExecution({ key: requestKey, busy: false, result });
      } catch (err) {
        if (!controller.signal.aborted) setExecution({ key: requestKey, busy: false, message: errorMessage(err) });
      }
    }, AUTO_RUN_DELAY_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [requestKey, retry]);

  const monthly = result?.scenarios?.find(plan => plan.kind === "installments");
  return (
    <Card style={{ marginBottom: space.lg, gap: space.md }}>
      <View style={{ gap: space.xs }}>
        <T variant="label">Interest period</T>
        <SegmentedControl accessibilityLabel="Interest period" value={period} onChange={setPeriod}
          options={[{ label: "Monthly", value: "monthly" }, { label: "Yearly", value: "yearly" }] as const} />
      </View>
      <Field label={period === "monthly" ? "Monthly interest (%)" : "Yearly interest (%)"}
        keyboardType="decimal-pad" value={rateDraft} onChangeText={setRateDraft} error={rateError} hint={hint} />
      {!purchaseAmount ? (
        <T variant="caption">Enter the price to compare 1, 3, 6, 9, 12, 18 and 24 months.</T>
      ) : !requestKey ? null : current?.message ? (
        <>
          <ErrorNote>{current.message}</ErrorNote>
          <Button title="Retry comparison" variant="secondary" onPress={() => setRetry(value => value + 1)} />
        </>
      ) : !result ? (
        <T variant="caption" accessibilityLiveRegion="polite">Checking installments and scheduled bills…</T>
      ) : result.installmentOptions?.length ? (
        <>
          <View style={{ gap: space.xs }}>
            <T variant="heading" accessibilityRole="header">Monthly installments</T>
            <T variant="caption">First payment {formatFinancialDate(result.installmentOptions[0]!.firstDue)}</T>
            <T variant="caption">Starting balance {formatMoney(result.startingFunds)}</T>
          </View>
          {result.installmentOptions.map(plan => {
            const warning = plan.firstShortfall ?? plan.firstBelowReserve;
            return (
              <View key={plan.term} style={{ borderTopWidth: 1, borderTopColor: t.border, paddingTop: space.md, gap: space.xs }}>
                <View style={{ flexDirection: "row", justifyContent: "space-between", flexWrap: "wrap", alignItems: "baseline", gap: space.xs }}>
                  <T variant="label">{plan.term} {plan.term === 1 ? "month" : "months"}</T>
                  <T style={{ fontFamily: font.monoSemibold, color: t.brandText, fontSize: typeScale.body }}>{formatMoney(plan.monthlyPayment)} / mo</T>
                </View>
                <T variant="caption">Interest {formatMoney(plan.interest)} · Total {formatMoney(plan.totalCost)}</T>
                <T variant="caption">Ends {formatFinancialDate(plan.lastDue)}{plan.lastPayment !== plan.monthlyPayment ? ` · Last payment ${formatMoney(plan.lastPayment)}` : ""}</T>
                <T variant="caption" style={{ color: plan.firstShortfall ? t.statusText.critical : warning ? t.statusText.warning : t.textSecondary }}>
                  Lowest balance {formatMoney(plan.lowestFunds)}
                  {warning ? ` · ${plan.firstShortfall ? "Shortfall" : "Below reserve"} on ${formatFinancialDate(warning.date)}` : ""}
                </T>
              </View>
            );
          })}
          <T variant="caption">
            Lowest balance covers each term through its final month. {result.recurringBillsIncluded ? "Scheduled bills are included." : "Scheduled bills are excluded."}
            {!result.monthlyInflow && !result.weeklyInflow ? " No future income assumed." : null}
          </T>
        </>
      ) : <ErrorNote>Installment estimates are unavailable. Try again in a moment.</ErrorNote>}
      {monthly && <BudgetPreview scenario={monthly} />}
    </Card>
  );
}

function BudgetPreview({ scenario }: { scenario: Scenario }) {
  const t = useTheme();
  const budget = scenario.budgetPreview;
  if (!budget) return null;
  const { category, dueThisMonth, dueLater, dailyBefore, dailyAfter, dayBasis } = budget;
  function row(label: string, before: number, after: number, balance = true) {
    const value = (amount: number) => balance ? `${formatMoney(Math.abs(amount))} ${amount < 0 ? "over" : "left"}` : formatMoney(amount);
    return (
      <View style={{ gap: space.xs }} accessible accessibilityLabel={`${label}. Before ${value(before)}. After ${value(after)}.`}>
        <T variant="caption">{label}</T>
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", gap: space.sm }}>
          <T variant="body" style={{ fontFamily: font.mono, fontVariant: ["tabular-nums"], color: t.textSecondary }}>{value(before)}</T>
          <T variant="caption">→</T>
          <T variant="body" style={{ fontFamily: font.monoSemibold, fontVariant: ["tabular-nums"], color: after < 0 ? t.statusText.critical : t.textPrimary }}>
            {value(after)}
          </T>
        </View>
      </View>
    );
  }
  return (
    <View style={{ gap: space.sm, borderTopWidth: 1, borderTopColor: t.border, paddingTop: space.md }}>
      <T variant="label" accessibilityRole="header">This month's budget</T>
      <T variant="caption" style={{ fontFamily: font.mono, fontVariant: ["tabular-nums"] }}>
        {scenario.estimated ? "Estimates start next month." : `${formatMoney(dueThisMonth)} this month · ${formatMoney(dueLater)} in later months`}
      </T>
      {row("Overall", budget.before, budget.after)}
      {category && category.before !== null && category.after !== null && row(category.name, category.before, category.after)}
      {dailyBefore !== null && dailyAfter !== null && row(dayBasis === "operating" ? "Per open day" : "Per day", dailyBefore, dailyAfter, false)}
      {!category && <T variant="caption">Without a category, payments count against everyday spending.</T>}
      {category?.after === null && <T variant="caption">{category.name} has no category budget.</T>}
      {budget.billCoverage === "disabled" && <T variant="caption">The daily estimate excludes recurring bills.</T>}
      {(budget.billCoverage === "review" || budget.billCoverage === "unavailable") &&
        <T variant="caption">Check pending bills in Budget Target before using a daily estimate.</T>}
    </View>
  );
}
