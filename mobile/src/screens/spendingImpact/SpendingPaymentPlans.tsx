import { useEffect, useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";
import { DateField } from "../../components/DateField";
import { Button, Card, Checkbox, Disclosure, DropdownPill, ErrorNote, Field, FieldError, Money, T } from "../../components/ui";
import { useTheme } from "../../context/ThemeContext";
import { api, errorMessage } from "../../lib/api";
import { businessToday } from "../../lib/businessDate";
import { formatFinancialDate } from "../../lib/financialPosition";
import { formatMoney, MAX_AMOUNT, parseAmountInput } from "../../lib/money";
import { formatMonthLabel, shiftMonthKey } from "../../lib/monthKeys";
import { inflowSuggestionText, installmentNote, laterDateText, payTodaySummary, projectionBasis, recommendationText } from "../../lib/payTodaySummary";
import type { InflowSuggestion, InstallmentTerm, SpendingPaymentPlanComparison, SpendingPaymentPlanInput } from "../../lib/spendingImpactPlans";
import { addDays } from "../../lib/paymentCalendar";
import { plural } from "../../lib/text";
import { CashChart } from "./CashChart";
import { font, radius, space, typeScale } from "../../theme/tokens";

const EMPTY_DRAFT = {
  includeInstallments: false,
  downPayment: "",
  paymentAmount: "",
  paymentCount: "",
  firstDueDate: "",
  upfrontFee: "",
  laterDate: "",
  monthlyInflow: "",
  minimumReserve: "",
};

type Draft = typeof EMPTY_DRAFT;
type PlanErrors = Partial<Record<keyof Draft | "purchaseAmount", string>>;
type Details = Omit<SpendingPaymentPlanInput, "businessProfileId" | "purchaseAmount">;
const INSTALLMENT_TERMS = [1, 3, 6, 9, 12, 18, 24] as const satisfies readonly InstallmentTerm[];
/** A typical consumer-installment rate, shown as an example the owner replaces with their lender's. */
const EXAMPLE_MONTHLY_RATE = 3;
const MAX_MONTHLY_RATE = 10;
/** Long enough that typing a price sends one request, short enough to feel immediate. */
const AUTO_RUN_DELAY_MS = 400;
type Scenario = SpendingPaymentPlanComparison["scenarios"][number];

function readAmount(raw: string): number | null {
  const value = parseAmountInput(raw);
  const decimals = raw.trim().split(".")[1]?.length ?? 0;
  return value !== null && value >= 0 && value <= MAX_AMOUNT && decimals <= 2 ? value : null;
}

/** Blank counts as 0%; otherwise 0 to 10 with up to two decimals, or null when invalid. */
function readRate(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === "") return 0;
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return value <= MAX_MONTHLY_RATE ? value : null;
}

const months = (count: number) => (count === 1 ? "1 month" : `${count} months`);

function validatedDetails(draft: Draft, today: string) {
  const issues: PlanErrors = {};

  function optionalAmount(field: "downPayment" | "upfrontFee" | "monthlyInflow" | "minimumReserve") {
    if (!draft[field].trim()) return undefined;
    const value = readAmount(draft[field]);
    if (value === null) issues[field] = `Enter up to ${formatMoney(MAX_AMOUNT)} with up to two decimal places, or leave it blank.`;
    return value ?? undefined;
  }

  const monthlyInflow = optionalAmount("monthlyInflow");
  const minimumReserve = optionalAmount("minimumReserve");
  const lastMonth = shiftMonthKey(today.slice(0, 7), 60);
  const laterDate = draft.laterDate || undefined;
  if (laterDate && laterDate <= today) issues.laterDate = "Choose a date after today.";
  else if (laterDate && laterDate.slice(0, 7) > lastMonth) issues.laterDate = "Choose a date within the next 60 months.";

  let installment: SpendingPaymentPlanInput["installment"];
  if (draft.includeInstallments) {
    const downPayment = optionalAmount("downPayment") ?? 0;
    const upfrontFee = optionalAmount("upfrontFee") ?? 0;
    const paymentAmount = readAmount(draft.paymentAmount);
    const paymentCount = Number(draft.paymentCount);
    const firstDueDate = draft.firstDueDate;
    if (!paymentAmount) issues.paymentAmount = `Enter a monthly payment above zero and up to ${formatMoney(MAX_AMOUNT)}, with up to two decimal places.`;
    if (!/^\d+$/.test(draft.paymentCount.trim()) || paymentCount < 1 || paymentCount > 24) {
      issues.paymentCount = "Enter a whole number from 1 to 24.";
    }
    if (!firstDueDate || firstDueDate < today) issues.firstDueDate = "Choose today or a later date.";
    else if (!issues.paymentCount && shiftMonthKey(firstDueDate.slice(0, 7), paymentCount - 1) > lastMonth) {
      issues.firstDueDate = "Choose a date that puts the last payment within the next 60 months.";
    }
    if (paymentAmount && !issues.paymentCount && !issues.firstDueDate) {
      installment = { downPayment, paymentAmount, paymentCount, firstDueDate, upfrontFee };
    }
  }

  const details: Details | null = Object.keys(issues).length ? null : {
    ...(installment ? { installment } : {}),
    ...(laterDate ? { laterDate } : {}),
    ...(monthlyInflow === undefined ? {} : { monthlyInflow }),
    ...(minimumReserve === undefined ? {} : { minimumReserve }),
  };
  return { details, issues };
}

export function SpendingPaymentPlans({ businessProfileId, timezone, purchase, categoryId }: {
  businessProfileId: number;
  categoryId?: number;
  timezone?: string;
  purchase: string;
}) {
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [applied, setApplied] = useState<Details>({});
  const [suggestion, setSuggestion] = useState<InflowSuggestion | null>(null);
  const [weeklyDraft, setWeeklyDraft] = useState("");
  const [weeklyError, setWeeklyError] = useState<string | undefined>();
  const [shown, setShown] = useState<Scenario["kind"] | null>(null);
  const [rateDraft, setRateDraft] = useState(String(EXAMPLE_MONTHLY_RATE));
  const [monthlyRate, setMonthlyRate] = useState(EXAMPLE_MONTHLY_RATE);
  const rateError = readRate(rateDraft) === null ? `Enter a rate from 0 to ${MAX_MONTHLY_RATE}%, with up to two decimal places.` : undefined;

  // Read once per business: the records behind it do not change while the owner types a price.
  useEffect(() => {
    const controller = new AbortController();
    api.get<InflowSuggestion>("/insights/spending-impact/inflow-suggestion", { businessProfileId }, controller.signal)
      .then((result) => {
        if (controller.signal.aborted || typeof result?.available !== "boolean") return;
        setSuggestion(result);
        if (result.available) setWeeklyDraft(String(result.suggestedWeekly));
      })
      // Optional help: without it the projection still runs on recorded cash and bills.
      .catch(() => undefined);
    return () => controller.abort();
  }, [businessProfileId]);
  const [issues, setIssues] = useState<PlanErrors>({});
  const [execution, setExecution] = useState<{ key: string; busy: boolean; result?: SpendingPaymentPlanComparison; message?: string } | null>(null);
  const today = businessToday(timezone);
  const purchaseAmount = readAmount(purchase);
  // The price alone is enough: paying today against recorded cash and scheduled bills.
  const requestKey = purchaseAmount ? JSON.stringify({ businessProfileId, purchaseAmount, categoryId, ...applied, monthlyRate }) : null;
  const current = execution?.key === requestKey ? execution : null;
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((previous) => ({ ...previous, [key]: value }));

  useEffect(() => {
    if (requestKey === null) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setExecution({ key: requestKey, busy: true });
      try {
        const result = await api.post<SpendingPaymentPlanComparison>(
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
  }, [requestKey]);

  function compare() {
    const { details, issues: found } = validatedDetails(draft, today);
    if (!purchaseAmount) found.purchaseAmount = `Enter a planned amount above zero and up to ${formatMoney(MAX_AMOUNT)}, with up to two decimal places.`;
    setIssues(found);
    // A lender quote replaces a term estimate; without one, the chosen term stays.
    if (details && purchaseAmount) {
      // A monthly inflow typed here replaces the weekly one; otherwise the weekly one stays.
      setApplied((previous) => ({
        ...details,
        ...(!details.installment && previous.installmentTerm ? { installmentTerm: previous.installmentTerm } : {}),
        ...(details.monthlyInflow === undefined && previous.weeklyInflow !== undefined ? { weeklyInflow: previous.weeklyInflow } : {}),
      }));
    }
  }

  function chooseTerm(term: InstallmentTerm | 0) {
    if (term !== 0) setShown("installments");
    setApplied(({ installment: _quote, installmentTerm: _term, ...rest }) => term === 0 ? rest : { ...rest, installmentTerm: term });
  }

  function editRate(value: string) {
    setRateDraft(value);
    const rate = readRate(value);
    if (rate !== null) setMonthlyRate(rate);
  }

  function countWeekly() {
    const weeklyInflow = readAmount(weeklyDraft);
    if (!weeklyInflow) {
      setWeeklyError(`Enter an amount above zero and up to ${formatMoney(MAX_AMOUNT)}, with up to two decimal places.`);
      return;
    }
    setWeeklyError(undefined);
    setApplied(({ monthlyInflow: _monthly, ...rest }) => ({ ...rest, weeklyInflow }));
  }

  function compareLater(date: string) {
    setShown("later");
    set("laterDate", date);
    setApplied((previous) => ({ ...previous, laterDate: date }));
  }

  const inflow = suggestion === null ? null : applied.weeklyInflow !== undefined ? (
    <View style={{ gap: space.xs }}>
      <T variant="caption">Counting {formatMoney(applied.weeklyInflow)} coming in each week, from your recorded sales.</T>
      <Button title="Stop counting it" variant="ghost" onPress={() => setApplied(({ weeklyInflow: _weekly, ...rest }) => rest)} />
    </View>
  ) : suggestion.available ? (
    <View style={{ gap: space.xs }}>
      <T variant="caption">{inflowSuggestionText(suggestion)}</T>
      <Field label="Weekly inflow (₱)" keyboardType="decimal-pad" value={weeklyDraft}
        onChangeText={(value) => { setWeeklyDraft(value); setWeeklyError(undefined); }} error={weeklyError} />
      <Button title="Count it in the projection" variant="secondary" onPress={countWeekly} />
    </View>
  ) : <T variant="caption">{inflowSuggestionText(suggestion)}</T>;

  const calculator = (result: SpendingPaymentPlanComparison | null) => purchaseAmount ? (
    <InstallmentCalculator result={result} purchaseAmount={purchaseAmount} term={applied.installmentTerm ?? 0} onTerm={chooseTerm}
      quoteApplied={Boolean(applied.installment)} rateDraft={rateDraft} onRate={editRate} rateError={rateError} />
  ) : null;

  return (
    <Card style={{ marginBottom: space.lg }}>
      <T variant="heading" accessibilityRole="header">If you pay for it</T>
      <T variant="caption" style={{ marginTop: space.xs, marginBottom: space.md }}>
        How paying would affect your cash and the bills coming up.
      </T>
      <View accessibilityLiveRegion="polite" style={{ gap: space.sm, marginBottom: space.md }}>
        {!purchaseAmount ? (
          <T variant="caption">Enter the planned amount above to see what paying for it leaves.</T>
        ) : current?.result ? (
          <PayTodayResult result={current.result} calculator={calculator(current.result)} inflow={inflow}
            onCompareLater={applied.laterDate === current.result.suggestedLaterDate ? null : compareLater}
            onShowTerm={chooseTerm} shownTerm={applied.installmentTerm ?? null} shown={shown} onShow={setShown} />
        ) : (
          <>
            {current?.message ? <ErrorNote>{current.message}</ErrorNote> : <T variant="caption">Checking your cash and scheduled bills…</T>}
            {calculator(null)}
          </>
        )}
      </View>
      <Disclosure title="Adjust payment details">
        <T variant="caption" style={{ marginBottom: space.md }}>
          Add an installment quote, a later payment date, expected inflow, or a cash reserve when you have them.
        </T>
        <Checkbox checked={draft.includeInstallments} label="Include installments" onChange={(value) => set("includeInstallments", value)} />
        {draft.includeInstallments ? (
          <>
            <Field label="Down payment (₱)" hint="Optional. Paid today." keyboardType="decimal-pad" value={draft.downPayment} onChangeText={(value) => set("downPayment", value)} error={issues.downPayment} />
            <Field label="Monthly payment (₱)" keyboardType="decimal-pad" required value={draft.paymentAmount} onChangeText={(value) => set("paymentAmount", value)} error={issues.paymentAmount} />
            <Field label="Number of payments" keyboardType="number-pad" required value={draft.paymentCount} onChangeText={(value) => set("paymentCount", value)} error={issues.paymentCount} />
            <DateField label="First payment date" value={draft.firstDueDate} onChange={(value) => set("firstDueDate", value)} allowFuture today={today} />
            {issues.firstDueDate ? <FieldError>{issues.firstDueDate}</FieldError> : null}
            <Field label="Upfront fee (₱)" hint="Optional. Paid today with the down payment." keyboardType="decimal-pad" value={draft.upfrontFee} onChangeText={(value) => set("upfrontFee", value)} error={issues.upfrontFee} />
          </>
        ) : null}
        <DateField label="Buy later on" value={draft.laterDate} onChange={(value) => set("laterDate", value)} onClear={() => set("laterDate", "")} optional allowFuture today={today} />
        {issues.laterDate ? <FieldError>{issues.laterDate}</FieldError> : null}
        <Field label="Expected monthly inflow (₱)" hint="Optional. Added as an estimate at the end of each month, after bills and payments." keyboardType="decimal-pad" value={draft.monthlyInflow} onChangeText={(value) => set("monthlyInflow", value)} error={issues.monthlyInflow} />
        <Field label="Minimum cash reserve (₱)" hint="Optional. The amount you want to keep available." keyboardType="decimal-pad" value={draft.minimumReserve} onChangeText={(value) => set("minimumReserve", value)} error={issues.minimumReserve} />
        {issues.purchaseAmount ? <ErrorNote>{issues.purchaseAmount}</ErrorNote> : null}
        <Button title="Compare plans" variant="secondary" loading={current?.busy} disabled={current?.busy} onPress={compare} />
      </Disclosure>
    </Card>
  );
}

type Kind = Scenario["kind"];
const KIND_TITLES: Record<Kind, string> = { cash: "Pay today", installments: "Pay monthly", later: "Wait" };
const ADVICE_CHIPS = {
  cash: ["good", "Safe to buy"],
  installments: ["warning", "Buy, but spread it out"],
  later: ["warning", "Buy a little later"],
  none: ["critical", "Hold off for now"],
} as const;

function StatusChip({ label, tone }: { label: string; tone: "good" | "warning" | "critical" }) {
  const t = useTheme();
  return (
    <View style={{ alignSelf: "flex-start", paddingHorizontal: space.sm, paddingVertical: 3, borderRadius: radius.full, backgroundColor: t.statusSurface[tone] }}>
      <T style={{ fontSize: typeScale.micro, fontFamily: font.sansSemibold, color: t.statusText[tone] }}>{label}</T>
    </View>
  );
}

/** The answer first, then the ways to pay, the cash line for the one picked, and the bills behind it. */
function PayTodayResult({ result, calculator, inflow, onCompareLater, onShowTerm, shownTerm, shown, onShow }: {
  result: SpendingPaymentPlanComparison;
  calculator: ReactNode;
  inflow: ReactNode;
  onCompareLater: ((date: string) => void) | null;
  onShowTerm: (term: InstallmentTerm) => void;
  shownTerm: InstallmentTerm | null;
  shown: Kind | null;
  onShow: (kind: Kind) => void;
}) {
  const t = useTheme();
  const rec = result.recommendation;
  const advice = recommendationText(result, formatFinancialDate);
  const later = laterDateText(result, formatFinancialDate);
  const summary = payTodaySummary(result, formatFinancialDate);
  const [chipTone, chipText] = advice.billsFirst ? ["warning", "Bills come first"] as const : ADVICE_CHIPS[rec.kind];
  const has = (kind: Kind) => result.scenarios.some((scenario) => scenario.kind === kind);
  const fallback: Kind = rec.kind === "installments" && has("installments") ? "installments" : rec.kind === "later" && has("later") ? "later" : "cash";
  const picked = result.scenarios.find((scenario) => scenario.kind === (shown !== null && has(shown) ? shown : fallback))!;
  const trouble = picked.firstShortfall ?? (result.minimumReserve > 0 ? picked.firstBelowReserve : null);
  const until = addDays(result.asOfDate, 60);
  const bills = result.upcomingBills.filter((bill) => bill.date <= until);
  const laterSuggestion = rec.kind !== "later" && !has("later") && result.suggestedLaterDate && onCompareLater ? result.suggestedLaterDate : null;
  return (
    <>
      <View style={{ gap: space.xs, padding: space.md, borderRadius: radius.md, backgroundColor: t.surfaceMuted }}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: space.xs }}>
          <T variant="label">What should I do?</T>
          <StatusChip tone={chipTone} label={chipText} />
        </View>
        <T variant="heading" accessibilityRole="header">{advice.title}</T>
        <T variant="body">{advice.body}</T>
        {advice.reasons.map((reason) => <T key={reason} variant="caption">• {reason}</T>)}
        {rec.kind === "installments" && shownTerm !== rec.term ? (
          <Button title="Show this plan" variant="secondary" onPress={() => onShowTerm(rec.term as InstallmentTerm)} />
        ) : rec.kind === "later" && onCompareLater ? (
          <Button title={`Compare paying on ${formatFinancialDate(rec.date)}`} variant="secondary" onPress={() => onCompareLater(rec.date)} />
        ) : null}
      </View>
      {summary ? <T variant="body" style={{ fontFamily: font.sansSemibold }}>{summary}</T> : null}
      <T variant="label" accessibilityRole="header">Ways to pay</T>
      {result.scenarios.map((scenario) => {
        const selected = scenario === picked;
        const reserve = result.minimumReserve > 0 ? scenario.firstBelowReserve : null;
        return (
          <Pressable key={scenario.kind} onPress={() => onShow(scenario.kind)} accessibilityRole="button" accessibilityState={{ selected }}
            accessibilityLabel={`${KIND_TITLES[scenario.kind]}, due today ${formatMoney(scenario.dueToday)}, lowest cash ${formatMoney(scenario.lowestFunds)}`}
            style={{ gap: space.xs, padding: space.md, borderRadius: radius.md, borderWidth: 2, borderColor: selected ? t.brand[600] : t.border, backgroundColor: t.surface }}>
            <T variant="label">{KIND_TITLES[scenario.kind]}</T>
            <PlanLine label="Due today" value={scenario.dueToday} />
            <PlanLine label="Lowest cash" value={scenario.lowestFunds} />
            {scenario.firstShortfall ? <StatusChip tone="critical" label={`Short on ${formatFinancialDate(scenario.firstShortfall.date)}`} />
              : reserve ? <StatusChip tone="warning" label={`Below reserve ${formatFinancialDate(reserve.date)}`} />
                : <StatusChip tone="good" label="No shortfall" />}
          </Pressable>
        );
      })}
      {!has("installments") ? (
        <Button title="See paying monthly" variant="secondary" onPress={() => onShowTerm(rec.kind === "installments" ? rec.term as InstallmentTerm : 6)} />
      ) : null}
      {laterSuggestion ? (
        <>
          {later ? <T variant="body">{later}</T> : null}
          <Button title={`Compare paying on ${formatFinancialDate(laterSuggestion)}`} variant="secondary" onPress={() => onCompareLater!(laterSuggestion)} />
        </>
      ) : null}
      <T variant="label" accessibilityRole="header">Your cash through {formatFinancialDate(result.projectedThrough)}</T>
      <CashChart timeline={picked.timeline} baseline={result.baseline} minimumReserve={result.minimumReserve}
        from={result.asOfDate} through={result.projectedThrough} label={KIND_TITLES[picked.kind]} />
      <T variant="caption">{projectionBasis(result)}</T>
      <BudgetPreview scenario={picked} />
      {inflow}
      {calculator}
      <View style={{ gap: space.xs, borderTopWidth: 1, borderTopColor: t.border, paddingTop: space.md }}>
        <T variant="label" accessibilityRole="header">Bills in the next 60 days</T>
        {bills.length === 0 ? <T variant="caption">No scheduled bills are due.</T> : bills.map((bill, index) => {
          const short = trouble?.date === bill.date;
          return (
            <View key={`${bill.date}:${index}`} style={{ flexDirection: "row", alignItems: "baseline", gap: space.sm }}
              accessibilityLabel={`${formatFinancialDate(bill.date)}, ${bill.label}, ${formatMoney(bill.amount)}${short ? ", cash runs short" : ""}`} accessible>
              <T variant="caption" style={{ width: 92 }}>{formatFinancialDate(bill.date)}</T>
              <T variant="body" style={{ flex: 1, color: short ? t.statusText.critical : t.textPrimary }} numberOfLines={1}>{bill.label}</T>
              <Money value={bill.amount} size={typeScale.bodySm} weight="semibold" color={short ? t.statusText.critical : undefined} />
            </View>
          );
        })}
      </View>
      <Disclosure title="Month-by-month details">
        <View style={{ gap: space.md }}>
          <PlanComparison result={result} />
        </View>
      </Disclosure>
    </>
  );
}

/** Pick a term and a rate, see the monthly due; the figures come from the server's projection of that term. */
function InstallmentCalculator({ result, purchaseAmount, term, onTerm, quoteApplied, rateDraft, onRate, rateError }: {
  result: SpendingPaymentPlanComparison | null;
  purchaseAmount: number;
  term: InstallmentTerm | 0;
  onTerm: (term: InstallmentTerm | 0) => void;
  quoteApplied: boolean;
  rateDraft: string;
  onRate: (value: string) => void;
  rateError?: string;
}) {
  const t = useTheme();
  const plan = result?.scenarios.find((scenario) => scenario.kind === "installments" && scenario.estimated);
  const monthly = plan?.payments[0]?.amount;
  const options = [
    { label: quoteApplied ? "Your lender quote" : "Pay in full today", value: 0 as const },
    ...INSTALLMENT_TERMS.map((value) => ({ label: months(value), value })),
  ];
  return (
    <View style={{ gap: space.sm, borderTopWidth: 1, borderTopColor: t.border, paddingTop: space.md }}>
      <T variant="label" accessibilityRole="header">Installment calculator</T>
      <DropdownPill options={options} value={term} onChange={onTerm} sheetTitle="Payment plan" />
      <Field label="Monthly interest rate (%)" hint="An example rate. Use your lender's actual rate." keyboardType="decimal-pad"
        value={rateDraft} onChangeText={onRate} error={rateError} />
      {plan && monthly !== undefined && result ? (
        <View style={{ gap: space.xs }}>
          <PlanLine label="Price" value={purchaseAmount} />
          <TextLine label="Monthly interest rate" value={`${result.monthlyRate}%`} />
          <TextLine label="Repayment period" value={months(plan.payments.length)} />
          <PlanLine label="Total interest" value={plan.additionalCost} />
          <View style={{ flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: space.md, borderTopWidth: 1, borderTopColor: t.border, paddingTop: space.sm }}>
            <T variant="label">Total monthly due</T>
            <Money value={monthly} size={typeScale.title} weight="semibold" />
          </View>
          <T variant="caption">An estimate for planning only. A lender's actual rate, fees and terms may differ.</T>
        </View>
      ) : (
        <T variant="caption">Choose a payment plan to see the monthly due.</T>
      )}
    </View>
  );
}

function BudgetPreview({ scenario }: { scenario: Scenario }) {
  const t = useTheme();
  const budget = scenario.budgetPreview;
  if (budget === undefined) return null;
  if (!budget) return <T variant="caption">Set a monthly budget in Budget Target to compare this purchase.</T>;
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
        {scenario.estimated && "Estimate · "}{formatMoney(dueThisMonth)} this month
        {dueLater > 0 ? ` · ${formatMoney(dueLater)} in later months` : ""}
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

function TextLine({ label, value }: { label: string; value: string }) {
  const t = useTheme();
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", justifyContent: "space-between", columnGap: space.md, rowGap: space.xs }}>
      <T variant="caption" style={{ flexShrink: 1 }}>{label}</T>
      <T style={{ fontSize: typeScale.bodySm, fontFamily: font.sansSemibold, color: t.textPrimary }}>{value}</T>
    </View>
  );
}

const SCENARIO_TITLES: Record<Scenario["kind"], string> = {
  cash: "Pay in full today",
  installments: "Pay in installments",
  later: "Buy later",
};

function PlanComparison({ result }: { result: SpendingPaymentPlanComparison }) {
  const t = useTheme();
  return (
    <>
      <T variant="heading" accessibilityRole="header" accessibilityLiveRegion="polite">Plan comparison</T>
      <PlanLine label={`Starting funds on ${formatFinancialDate(result.asOfDate)}`} value={result.startingFunds} />
      {result.minimumReserve > 0 ? <PlanLine label="Minimum cash reserve" value={result.minimumReserve} /> : null}
      <T variant="caption">
        {result.recurringBillsIncluded && result.scheduledBillCount > 0
          ? `Includes ${plural(result.scheduledBillCount, "scheduled bill")} from your calendar. Each schedule can add one unpaid overdue bill to today's payments.`
          : "There are no active calendar bills in this comparison."}
      </T>
      {result.monthlyInflow === null ? (
        <T variant="caption">The comparison uses your starting funds and the listed payments.</T>
      ) : (
        <T variant="caption">{formatMoney(result.monthlyInflow)} in estimated inflow is added at each month-end, after bills and purchase payments.</T>
      )}
      {result.scenarios.map((scenario) => (
        <View key={scenario.kind} style={{ borderTopWidth: 1, borderTopColor: t.border, paddingTop: space.md, gap: space.sm }}>
          <T variant="heading" accessibilityRole="header">{SCENARIO_TITLES[scenario.kind]}</T>
          {installmentNote(scenario) ? <T variant="caption">{installmentNote(scenario)}</T> : null}
          <PlanLine label="Total cost" value={scenario.totalCost} />
          <PlanLine label="Due today" value={scenario.dueToday} />
          <PlanLine label="Lowest projected funds" value={scenario.lowestFunds} />
          {scenario.kind !== "cash" && !scenario.estimated ? (
            <PlanLine label={scenario.additionalCost < 0 ? "Savings vs. paying in full" : "Extra cost vs. paying in full"} value={Math.abs(scenario.additionalCost)} />
          ) : null}
          {scenario.firstShortfall ? (
            <PlanLine label={`Shortfall on ${formatFinancialDate(scenario.firstShortfall.date)}`} value={scenario.firstShortfall.amount} color={t.statusText.critical} />
          ) : null}
          {scenario.firstBelowReserve && result.minimumReserve > 0 ? (
            <PlanLine label={`Below reserve on ${formatFinancialDate(scenario.firstBelowReserve.date)}`} value={scenario.firstBelowReserve.amount} color={t.statusText.warning} />
          ) : null}
          <Disclosure title={`Payment dates and monthly breakdown: ${SCENARIO_TITLES[scenario.kind]}`}>
            <View style={{ gap: space.md }}>
              <T variant="label" accessibilityRole="header">Payment dates</T>
              {scenario.payments.map((payment) => <PlanLine key={payment.date} label={formatFinancialDate(payment.date)} value={payment.amount} />)}
              {scenario.months.map((month) => (
                <View key={month.month} style={{ borderTopWidth: 1, borderTopColor: t.border, paddingTop: space.md, gap: space.xs }}>
                  <T variant="label" accessibilityRole="header">{formatMonthLabel(month.month)}</T>
                  <PlanLine label="Opening funds" value={month.openingFunds} />
                  <PlanLine label="Scheduled bills" value={month.scheduledBills} />
                  <PlanLine label="Purchase payments" value={month.purchasePayments} />
                  <PlanLine label="Estimated inflow" value={month.expectedInflow} />
                  <PlanLine label="Lowest funds" value={month.lowestFunds} />
                  <PlanLine label="Closing funds" value={month.closingFunds} />
                </View>
              ))}
            </View>
          </Disclosure>
        </View>
      ))}
    </>
  );
}

function PlanLine({ label, value, color }: { label: string; value: number; color?: string }) {
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", justifyContent: "space-between", columnGap: space.md, rowGap: space.xs }}>
      <T variant="caption" style={{ flexShrink: 1 }}>{label}</T>
      <Money value={value} size={typeScale.bodySm} weight="semibold" color={color} />
    </View>
  );
}
