import { Fragment, useEffect, useId, useState, type FormEvent, type ReactNode } from "react";
import { AxiosError, isAxiosError } from "axios";
import { Modal } from "../../components/Modal";
import { Button } from "../../components/Button";
import { Field, FormError, MoneyInput, TextInput } from "../../components/Field";
import { Money } from "../../components/Money";
import { Check, TableProperties, ChevronDown, Pencil, SlidersHorizontal, TriangleAlert } from "lucide-react";
import { api } from "../../lib/api";
import { formatCalendarDate, todayIso } from "../../lib/dates";
import { getErrorMessage } from "../../lib/errors";
import { formatMoney, roundMoneyToCentavos } from "../../lib/money";
import { addDays, monthBounds, shiftMonth } from "../../lib/paymentCalendar";
import { inflowSuggestionText, laterDateText, payTodaySummary, projectionBasis, recommendationText } from "../../lib/payTodaySummary";
import { PLAN_TITLES, termPreview, type InflowSuggestion, type InstallmentTerm, type SpendingPaymentPlanComparison, type SpendingPaymentPlanInput } from "../../lib/spendingImpactPlans";
import { CashChart } from "./CashChart";
import { MonthEndChart, PlanAssumptions, PlanDetail, PlanPicker } from "./PaymentPlanResults";

const MAX_AMOUNT = 9_999_999_999.99;
const MAX_PAYMENTS = 24;
const MAX_MONTHS_AHEAD = 60;

const EMPTY_QUOTE = {
  includeInstallment: false,
  downPayment: "",
  upfrontFee: "",
  paymentAmount: "",
  paymentCount: "",
  firstDueDate: "",
  laterDate: "",
  monthlyInflow: "",
  minimumReserve: "",
};
const INSTALLMENT_TERMS = [1, 3, 6, 9, 12, 18, 24] as const satisfies readonly InstallmentTerm[];
/** An example, not any lender's rate: the owner is told to replace it with their own. */
const EXAMPLE_MONTHLY_RATE = 3;
const MAX_MONTHLY_RATE = 10;
const DEFAULT_TERM = 6;
const DEFAULT_LATER_DAYS = 30;

/** A percent from 0 to 10 with up to two decimals; blank counts as 0. */
function readRate(value: string) {
  if (value.trim() === "") return 0;
  if (!/^\d{1,2}(?:\.\d{1,2})?$/.test(value.trim())) return null;
  const rate = Number(value);
  return rate <= MAX_MONTHLY_RATE ? rate : null;
}
/** Long enough that typing a price sends one request, short enough to feel immediate. */
const AUTO_RUN_DELAY_MS = 400;
const COMPARISON_RETRY_DELAYS_MS = [1_000, 3_000];

type QuoteDraft = typeof EMPTY_QUOTE;
type MoneyField = "downPayment" | "upfrontFee" | "paymentAmount" | "monthlyInflow" | "minimumReserve";
type Errors = Partial<Record<Exclude<keyof QuoteDraft, "includeInstallment">, string>>;
type Details = Omit<SpendingPaymentPlanInput, "businessProfileId" | "purchaseAmount">;
type Execution = { key: string } & (
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; comparison: SpendingPaymentPlanComparison }
);

function isMoney(value: number, minimum: number) {
  return Number.isFinite(value) && value >= minimum && value <= MAX_AMOUNT && roundMoneyToCentavos(value) === value;
}

function readMoney(value: string, minimum = 0) {
  if (value === "") return minimum === 0 ? 0 : null;
  if (!/^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(value)) return null;
  const amount = Number(value);
  return isMoney(amount, minimum) ? amount : null;
}

function moneyError(minimum = 0) {
  return `Enter ${formatMoney(minimum)} to ${formatMoney(MAX_AMOUNT)} with up to two decimal places.`;
}

function isDate(value: string) {
  if (!/^\d{4}-(0[1-9]|1[0-2])-\d{2}$/.test(value)) return false;
  const { first, last } = monthBounds(value.slice(0, 7));
  return value >= first && value <= last;
}

function validateQuote(draft: QuoteDraft, today: string) {
  const errors: Errors = {};
  let installment: SpendingPaymentPlanInput["installment"];
  const lastMonth = shiftMonth(today.slice(0, 7), MAX_MONTHS_AHEAD);
  const monthlyInflow = readMoney(draft.monthlyInflow);
  const minimumReserve = readMoney(draft.minimumReserve);

  if (draft.laterDate && (!isDate(draft.laterDate) || draft.laterDate <= today || draft.laterDate.slice(0, 7) > lastMonth)) {
    errors.laterDate = "Choose a date after today within the next 60 months.";
  }
  if (monthlyInflow === null) errors.monthlyInflow = moneyError();
  if (minimumReserve === null) errors.minimumReserve = moneyError();

  if (draft.includeInstallment) {
    const downPayment = readMoney(draft.downPayment);
    const upfrontFee = readMoney(draft.upfrontFee);
    const paymentAmount = readMoney(draft.paymentAmount, 0.01);
    const paymentCount = Number(draft.paymentCount);
    const countValid = /^\d+$/.test(draft.paymentCount) && paymentCount >= 1 && paymentCount <= MAX_PAYMENTS;
    const firstDueDate = draft.firstDueDate;
    if (downPayment === null) errors.downPayment = moneyError();
    if (upfrontFee === null) errors.upfrontFee = moneyError();
    if (paymentAmount === null) errors.paymentAmount = moneyError(0.01);
    if (!countValid) errors.paymentCount = `Enter a whole number from 1 to ${MAX_PAYMENTS}.`;
    if (!isDate(firstDueDate) || firstDueDate < today) {
      errors.firstDueDate = "Choose today or a future date.";
    } else if (firstDueDate.slice(0, 7) > lastMonth || shiftMonth(firstDueDate.slice(0, 7), countValid ? paymentCount - 1 : 0) > lastMonth) {
      errors.firstDueDate = "Choose an earlier date so the last payment falls within the next 60 months.";
    }
    if (downPayment !== null && upfrontFee !== null && paymentAmount !== null && countValid && !errors.firstDueDate) {
      installment = { downPayment, upfrontFee, paymentAmount, paymentCount, firstDueDate };
    }
  }

  const details: Details | null = Object.keys(errors).length === 0 ? {
    ...(installment ? { installment } : {}),
    ...(draft.laterDate ? { laterDate: draft.laterDate } : {}),
    ...(draft.monthlyInflow && monthlyInflow !== null ? { monthlyInflow } : {}),
    ...(draft.minimumReserve && minimumReserve !== null ? { minimumReserve } : {}),
  } : null;
  return { details, errors };
}

function useComparison(requestKey: string | null, delay = AUTO_RUN_DELAY_MS) {
  const [retry, setRetry] = useState(0);
  const [execution, setExecution] = useState<Execution | null>(null);

  useEffect(() => {
    if (requestKey === null) return;
    const key = requestKey;
    const controller = new AbortController();
    const input = JSON.parse(key) as SpendingPaymentPlanInput;
    async function calculate(attempt: number) {
      try {
        const { data } = await api.post<SpendingPaymentPlanComparison>(
          "/insights/spending-impact/payment-plans",
          input,
          { signal: controller.signal },
        );
        if (!controller.signal.aborted) setExecution({ key, status: "ready", comparison: data });
      } catch (error) {
        if (controller.signal.aborted) return;
        const retryDelay = COMPARISON_RETRY_DELAYS_MS[attempt];
        if (retryDelay !== undefined && isAxiosError(error) && (
          error.code === AxiosError.ERR_NETWORK || [502, 503, 504].includes(error.response?.status ?? 0)
        )) {
          timer = setTimeout(() => void calculate(attempt + 1), retryDelay);
          return;
        }
        setExecution({ key, status: "error", message: getErrorMessage(error) });
      }
    }
    let timer = setTimeout(() => {
      setExecution({ key, status: "loading" });
      void calculate(0);
    }, delay);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [requestKey, retry, delay]);

  return {
    current: execution?.key === requestKey ? execution : null,
    retry: () => setRetry((value) => value + 1),
  };
}

export function PaymentPlanComparison({ purchaseAmount, businessProfileId, categoryId, timeZone }: {
  purchaseAmount: number | "";
  businessProfileId?: number;
  categoryId?: number;
  timeZone?: string;
}) {
  const id = useId();
  // Every way to pay is priced from the start (6 months; in full in 30 days) so the cards compare at a glance.
  const [draft, setDraft] = useState(() => ({ ...EMPTY_QUOTE, laterDate: addDays(todayIso(timeZone), DEFAULT_LATER_DAYS) }));
  const [shown, setShown] = useState<Kind>("cash");
  const [term, setTerm] = useState<InstallmentTerm | null>(DEFAULT_TERM);
  const [weeklyInflow, setWeeklyInflow] = useState<number>();
  const [showReport, setShowReport] = useState(false);
  const today = todayIso(timeZone);
  const horizonEnd = monthBounds(shiftMonth(today.slice(0, 7), MAX_MONTHS_AHEAD)).last;
  const priceReady = purchaseAmount !== "" && isMoney(purchaseAmount, 0.01);
  // The price alone is enough: paying today against recorded cash and scheduled bills.
  const [rateDraft, setRateDraft] = useState(String(EXAMPLE_MONTHLY_RATE));
  const monthlyRate = readRate(rateDraft);
  const rateError = monthlyRate === null ? "Enter a rate from 0 to 10%, with up to two decimal places." : null;
  const { details, errors } = validateQuote(draft, today);
  const requestKey = businessProfileId !== undefined && priceReady && details && monthlyRate !== null
    ? JSON.stringify({
        businessProfileId, purchaseAmount, categoryId, ...details, weeklyInflow,
        installmentTerm: details.installment ? undefined : term ?? undefined,
        monthlyRate,
      })
    : null;
  const { current, retry } = useComparison(requestKey);
  const comparison = current?.status === "ready" ? current.comparison : null;
  const picked = comparison?.scenarios.find((plan) => plan.kind === shown);
  const cash = comparison?.scenarios.find((plan) => plan.kind === "cash");
  const monthly = comparison?.scenarios.find((plan) => plan.kind === "installments");
  const payment = details?.installment?.paymentAmount ?? monthly?.payments[0]?.amount;
  const rec = comparison?.recommendation;
  const [suggestion, setSuggestion] = useState<InflowSuggestion | null>(null);
  const [weeklyDraft, setWeeklyDraft] = useState("");
  const [weeklyError, setWeeklyError] = useState<string | null>(null);

  // Read once per business: the records behind it do not change while the owner types a price.
  useEffect(() => {
    if (businessProfileId === undefined) return;
    const controller = new AbortController();
    api.get<InflowSuggestion>("/insights/spending-impact/inflow-suggestion", { params: { businessProfileId }, signal: controller.signal })
      .then(({ data }) => {
        if (controller.signal.aborted || typeof data?.available !== "boolean") return;
        setSuggestion(data);
        if (data.available) setWeeklyDraft(String(data.suggestedWeekly));
      })
      // Optional help: without it the projection still runs on recorded cash and bills.
      .catch(() => undefined);
    return () => controller.abort();
  }, [businessProfileId]);

  function edit<Key extends keyof QuoteDraft>(key: Key, value: QuoteDraft[Key]) {
    setDraft((previous) => ({ ...previous, [key]: value }));
    if (key === "monthlyInflow" && value) setWeeklyInflow(undefined);
  }

  function moneyField(name: MoneyField, label: string, { required = false, hint }: { required?: boolean; hint?: string } = {}) {
    return (
      <Field label={label} hint={hint} optional={!required} required={required} error={draft[name] ? errors[name] : undefined} fillRow>
        <MoneyInput required={required} min={required ? 0.01 : 0} max={MAX_AMOUNT}
          value={draft[name]} onChange={(event) => edit(name, event.currentTarget.value)} />
      </Field>
    );
  }

  function countWeekly(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const weeklyInflow = readMoney(weeklyDraft, 0.01);
    if (weeklyInflow === null) {
      setWeeklyError(moneyError(0.01));
      return;
    }
    setWeeklyError(null);
    edit("monthlyInflow", "");
    setWeeklyInflow(weeklyInflow);
  }

  function compareLater(date: string) {
    setShown("later");
    edit("laterDate", date);
  }

  const inflow = suggestion === null ? null : weeklyInflow !== undefined ? (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <p className="text-sm text-ink-700">Counting <Money value={weeklyInflow} /> coming in each week, from your recorded sales.</p>
      <Button type="button" variant="ghost" size="sm"
        onClick={() => setWeeklyInflow(undefined)}>Stop counting it</Button>
    </div>
  ) : suggestion.available ? (
    <form noValidate onSubmit={countWeekly} className="space-y-2">
      <p className="text-sm text-ink-700">{inflowSuggestionText(suggestion)}</p>
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Weekly inflow" error={weeklyError ?? undefined}>
          <MoneyInput min={0.01} max={MAX_AMOUNT} value={weeklyDraft}
            onChange={(event) => { setWeeklyDraft(event.currentTarget.value); setWeeklyError(null); }} />
        </Field>
        <Button type="submit" variant="secondary" size="sm">Count it in the projection</Button>
      </div>
    </form>
  ) : <p className="text-sm text-ink-600">{inflowSuggestionText(suggestion)}</p>;

  function selectPlan(kind: Kind) {
    if (kind !== "later" && errors.laterDate) edit("laterDate", "");
    if (kind !== "installments") {
      if (draft.includeInstallment && (errors.firstDueDate || errors.paymentAmount || errors.paymentCount || errors.downPayment || errors.upfrontFee)) {
        edit("includeInstallment", false);
        setTerm(DEFAULT_TERM);
      }
      if (rateError) setRateDraft(String(EXAMPLE_MONTHLY_RATE));
    } else if (!term && !draft.includeInstallment) {
      setTerm(rec?.kind === "installments" ? rec.term as InstallmentTerm : 6);
    }
    setShown(kind);
  }

  function showEstimate(months: InstallmentTerm) {
    edit("includeInstallment", false);
    setTerm(months);
    setShown("installments");
  }

  if (businessProfileId === undefined) {
    return <p className="text-sm text-ink-600">Choose a business to see the effect on your cash.</p>;
  }
  if (!priceReady) {
    return (
      <p className="text-sm text-ink-600">
        {purchaseAmount === "" ? "Enter the planned amount above to see what paying for it leaves." : moneyError(0.01)}
      </p>
    );
  }

  const waitingForDate = shown === "later" && !draft.laterDate;
  const warning = cash?.firstShortfall || (comparison && comparison.minimumReserve > 0 && cash?.firstBelowReserve);
  const summary = comparison && payTodaySummary(comparison, formatCalendarDate);
  const loading = requestKey !== null && (!current || current.status === "loading");

  return (
    <div className="space-y-3 [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-h-14 min-w-0 flex-1 basis-96 space-y-1 text-sm" role="status">
          {comparison && (
            <Advice comparison={comparison} onTerm={showEstimate} onLater={compareLater}
              viewing={rec?.kind === shown && (rec.kind === "installments" ? !draft.includeInstallment && term === rec.term
                : rec.kind !== "later" || rec.date === draft.laterDate)} />
          )}
          {current?.status === "error" ? (
            <div className="flex flex-wrap items-center gap-3">
              <FormError>{current.message}</FormError>
              <Button type="button" size="sm" variant="secondary" onClick={retry}>Try again</Button>
            </div>
          ) : comparison && !comparison.recurringBillsIncluded ? (
            <p className="font-semibold text-tone-accent">Scheduled bills are missing from this projection. Check them before buying.</p>
          ) : summary ? shown !== "cash" ? null : (
            <p className={warning ? "font-semibold text-ink-800" : "text-ink-700"}>{summary}</p>
          ) : loading ? "Checking your cash and scheduled bills." : "Finish the payment details to update your estimate."}
        </div>
        <Button type="button" variant="secondary" aria-haspopup="dialog" disabled={!comparison}
          onClick={() => setShowReport(true)}>
          <TableProperties aria-hidden size={18} /> View full comparison
        </Button>
      </div>

      <div className="plan-report">
        <Modal open={showReport} onClose={() => setShowReport(false)} title="Full payment comparison" size="wide"
          subtitle={<>Purchase <Money value={purchaseAmount} /></>}>
          {showReport && comparison && requestKey && (
            <FullComparison comparison={comparison} input={JSON.parse(requestKey)} initialPlan={shown} />
          )}
        </Modal>
      </div>

      <PlanPicker comparison={comparison} shown={shown} onSelect={selectPlan} monthlyPayment={payment}
        quote={draft.includeInstallment} laterDate={draft.laterDate} loading={loading} />

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)] lg:gap-8">
        <div className="min-w-0 space-y-3">
          {picked && comparison && shown === "cash" && (
            <PlanSummary plan={picked} comparison={comparison} quote={details?.installment} term={term} />
          )}
          {shown === "installments" && (
            <section className="space-y-3" aria-labelledby={`${id}-monthly`}>
              <div className="flex flex-wrap items-center justify-between gap-x-2">
                <h3 id={`${id}-monthly`} className="text-lg font-bold text-ink-900">{draft.includeInstallment ? "Lender quote" : "Monthly payments"}</h3>
                <button type="button" className="link-action inline-flex min-h-tap items-center gap-2 text-sm"
                  onClick={() => {
                    if (draft.includeInstallment) showEstimate(term ?? 6);
                    else {
                      if (rateError) setRateDraft(String(EXAMPLE_MONTHLY_RATE));
                      edit("includeInstallment", true);
                    }
                  }}>
                  <Pencil aria-hidden size={16} />
                  {draft.includeInstallment ? "Use estimate" : "Use lender quote"}
                </button>
              </div>
              {draft.includeInstallment ? (
                <div className="grid gap-3 sm:grid-cols-2">
                  {moneyField("paymentAmount", "Installment amount", { required: true })}
                  <Field label="Number of payments" required error={draft.paymentCount ? errors.paymentCount : undefined}>
                    <TextInput type="number" inputMode="numeric" min={1} max={MAX_PAYMENTS} step={1} required
                      value={draft.paymentCount} onChange={(event) => edit("paymentCount", event.currentTarget.value)} />
                  </Field>
                  <Field label="First payment date" required error={draft.firstDueDate ? errors.firstDueDate : undefined} className="sm:col-span-2">
                    <TextInput type="date" required min={today} max={horizonEnd}
                      value={draft.firstDueDate} onChange={(event) => edit("firstDueDate", event.currentTarget.value)} />
                  </Field>
                  {moneyField("downPayment", "Down payment")}
                  {moneyField("upfrontFee", "Upfront fee")}
                </div>
              ) : (
                <>
                  <Field label="Monthly interest rate" className="plan-rate" error={rateError}
                    hint="Use your lender's flat rate to estimate payments.">
                    <div className="relative">
                      <TextInput inputMode="decimal" className="figure pr-8 text-right font-semibold" value={rateDraft} onChange={(event) => setRateDraft(event.currentTarget.value)} />
                      <span aria-hidden className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-sm text-ink-600">%</span>
                    </div>
                  </Field>
                  <TermPicker term={term} onTerm={setTerm} price={purchaseAmount} rate={monthlyRate} />
                </>
              )}
            </section>
          )}
          {shown === "later" && (
            <div className="space-y-2">
              <Field label="Later payment date" error={errors.laterDate}>
                <TextInput type="date" min={addDays(today, 1)} max={horizonEnd}
                  value={draft.laterDate} onChange={(event) => edit("laterDate", event.currentTarget.value)} />
              </Field>
              <div className="flex flex-wrap gap-2">
                {[7, 14, 30].map((days) => (
                  <button key={days} type="button" aria-pressed={draft.laterDate === addDays(today, days)}
                    className="min-h-tap flex-1 rounded-lg border border-control-edge px-2 text-sm font-semibold text-ink-800 hover:bg-paper-100 aria-pressed:bg-control aria-pressed:text-on-control"
                    onClick={() => compareLater(addDays(today, days))}>In {days} days</button>
                ))}
              </div>
            </div>
          )}
          {comparison?.suggestedLaterDate && draft.laterDate !== comparison.suggestedLaterDate && (rec?.kind !== "later" || rec.date !== comparison.suggestedLaterDate) && (
            <div className="text-sm text-ink-700">
              <p>{laterDateText(comparison, formatCalendarDate)}</p>
              <button className="link-action min-h-tap" type="button" onClick={() => compareLater(comparison.suggestedLaterDate!)}>
                Compare paying on {formatCalendarDate(comparison.suggestedLaterDate)}
              </button>
            </div>
          )}
          <details className={shown === "installments" ? "group border-t border-paper-200 pt-1" : "group"}>
            <summary className="flex min-h-tap cursor-pointer list-none items-center gap-2 text-sm font-semibold text-tone-brand hover:underline [&::-webkit-details-marker]:hidden">
              <SlidersHorizontal aria-hidden size={17} />Adjust income and cash reserve
              <ChevronDown aria-hidden size={16} className={`shrink-0 group-open:rotate-180 ${shown === "installments" ? "ml-auto" : ""}`} />
            </summary>
            <div className="space-y-4 pb-2 pt-1">
              {inflow}
              <div className={`grid gap-3 ${shown === "installments" ? "grid-cols-[repeat(auto-fit,minmax(min(100%,12rem),1fr))]" : "sm:grid-cols-2"}`}>
                {moneyField("monthlyInflow", "Expected monthly inflow", { hint: "Replaces weekly income. Added at month end." })}
                {moneyField("minimumReserve", "Minimum cash reserve", { hint: "Cash you want to keep available." })}
              </div>
            </div>
          </details>
          {(errors.monthlyInflow || errors.minimumReserve) && (
            <p className="text-sm text-tone-danger">Check the income and cash reserve fields.</p>
          )}
        </div>

        <div aria-busy={loading} className="min-w-0 border-paper-200 pt-1 lg:border-l lg:pl-6">
          {picked && comparison && !waitingForDate ? (
            <>
              <section aria-label="Cash over time" className="min-w-0 space-y-3">
                {shown !== "cash" && <PlanSummary plan={picked} comparison={comparison} quote={details?.installment} term={term} />}
                <Projection comparison={comparison} picked={picked} />
              </section>
              <BudgetPreview scenario={picked} />
            </>
          ) : (
            <p className="text-sm text-ink-700">
              {waitingForDate ? "Select a date to see how buying later affects your cash."
                : loading ? "Updating your projection..."
                : current?.status === "error" ? "Projection unavailable."
                : "Complete the required fields and check the values to see your projection."}
            </p>
          )}
        </div>
      </div>

    </div>
  );
}

type Scenario = SpendingPaymentPlanComparison["scenarios"][number];

function BudgetPreview({ scenario }: { scenario: Scenario }) {
  const budget = scenario.budgetPreview;
  if (budget === undefined) return null;
  if (!budget) return <p className="mt-3 text-sm text-ink-600">Set a monthly budget in Budget Target to compare this purchase.</p>;
  const { category, dueThisMonth, dueLater, dailyBefore, dailyAfter, dayBasis } = budget;
  function row(label: string, before: number, after: number, balance = true) {
    const value = (amount: number) => balance ? `${formatMoney(Math.abs(amount))} ${amount < 0 ? "over" : "left"}` : formatMoney(amount);
    return (
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <dt className="min-w-0 text-ink-700">{label}</dt>
        <dd className="figure flex flex-wrap items-baseline gap-x-2">
          <span className="sr-only">Before</span>
          <span className="text-ink-600">{value(before)}</span>
          <span aria-hidden className="text-ink-500">→</span>
          <span className="sr-only">After</span>
          <b className={after < 0 ? "font-semibold text-tone-danger" : "font-semibold text-ink-900"}>{value(after)}</b>
        </dd>
      </div>
    );
  }
  return (
    <section aria-label="This month's budget" className="mt-4 space-y-2 border-t border-paper-200 pt-4 text-sm">
      <h3 className="font-semibold text-ink-900">This month's budget</h3>
      <p className="figure text-ink-600">
        {scenario.estimated && "Estimate · "}{formatMoney(dueThisMonth)} this month
        {dueLater > 0 && <> · {formatMoney(dueLater)} in later months</>}
      </p>
      <dl className="space-y-1.5">
        {row("Overall", budget.before, budget.after)}
        {category && category.before !== null && category.after !== null && row(category.name, category.before, category.after)}
        {dailyBefore !== null && dailyAfter !== null && row(dayBasis === "operating" ? "Per open day" : "Per day", dailyBefore, dailyAfter, false)}
      </dl>
      {!category && <p className="text-xs text-ink-600">Without a category, payments count against everyday spending.</p>}
      {category?.after === null && <p className="text-xs text-ink-600">{category.name} has no category budget.</p>}
      {budget.billCoverage === "disabled" && <p className="text-xs text-ink-600">The daily estimate excludes recurring bills.</p>}
      {(budget.billCoverage === "review" || budget.billCoverage === "unavailable") &&
        <p className="text-xs text-tone-accent">Check pending bills in Budget Target before using a daily estimate.</p>}
    </section>
  );
}

type Kind = Scenario["kind"];

function Advice({ comparison, onTerm, onLater, viewing }: {
  viewing: boolean;
  comparison: SpendingPaymentPlanComparison;
  onTerm?: (term: InstallmentTerm) => void;
  onLater?: (date: string) => void;
}) {
  const rec = comparison.recommendation;
  const advice = recommendationText(comparison, formatCalendarDate);
  const cash = comparison.scenarios.find((scenario) => scenario.kind === "cash");
  if (rec.kind === "cash" && !comparison.recurringBillsIncluded && !advice.billsFirst) {
    return <h3 className="text-lg font-bold text-tone-accent">Check bills before paying today</h3>;
  }
  if (rec.kind === "cash" && !advice.billsFirst && (cash?.firstShortfall || (comparison.minimumReserve > 0 && cash?.firstBelowReserve))) {
    return <h3 className="text-lg font-bold text-tone-accent">Check upcoming bills</h3>;
  }
  const caution = rec.kind === "none" || advice.billsFirst || !comparison.recurringBillsIncluded;
  return (
    <section className="flex flex-wrap items-center justify-between gap-x-5 gap-y-1 text-sm text-ink-700">
      <div className="min-w-0 flex-1 basis-72">
        <div className="flex flex-wrap items-center gap-x-2">
          <span className={`font-semibold ${caution ? "text-tone-accent" : "text-tone-brand"}`}>
            {caution ? <TriangleAlert aria-label="Cash warning" size={18} /> : rec.kind === "installments" ? "Suggested estimate" : "Recommended"}
          </span>
          <h3 className="text-lg font-bold text-ink-900">{rec.kind === "none" ? "Wait before buying" : advice.title}</h3>
        </div>
        <p>{advice.body}</p>
        {advice.reasons.length > 0 && (
          <ul className="flex flex-wrap gap-x-5 text-xs text-ink-600">
            {advice.reasons.map((reason) => <li key={reason}>{reason}</li>)}
          </ul>
        )}
      </div>
      {!viewing && onTerm && rec.kind === "installments" && (
        <Button type="button" variant="secondary" size="sm" onClick={() => onTerm(rec.term as InstallmentTerm)}>
          Show this plan
        </Button>
      )}
      {!viewing && onLater && rec.kind === "later" && (
        <Button type="button" variant="secondary" size="sm" onClick={() => onLater(rec.date)}>
          Compare paying on {formatCalendarDate(rec.date)}
        </Button>
      )}
    </section>
  );
}

function PlanSummary({ plan, comparison, quote, term }: {
  plan: Scenario;
  comparison: SpendingPaymentPlanComparison;
  quote?: Details["installment"];
  term: InstallmentTerm | null;
}) {
  const monthly = plan.kind === "installments";
  const months = quote?.paymentCount ?? term ?? plan.payments.length;
  const amount = quote?.paymentAmount ?? plan.payments[0]?.amount;
  const finalPayment = plan.payments.at(-1);
  const short = plan.firstShortfall;
  const reserve = comparison.minimumReserve > 0 ? plan.firstBelowReserve : null;
  return (
    <section aria-live="polite" className="space-y-2 border-b border-paper-200 pb-3">
      {monthly && amount !== undefined && (
        <>
          <h3 className="text-sm font-semibold text-ink-700">{quote ? "Quoted monthly payment" : "Estimated monthly payment"}</h3>
          <div className="flex flex-wrap items-baseline gap-x-2 text-sm text-ink-700">
            <Money className="text-2xl font-bold text-ink-900" value={amount} />
            <span>for {months} {months === 1 ? "month" : "months"}</span>
            {plan.estimated && finalPayment && finalPayment.amount !== amount && <span>Final payment <Money value={finalPayment.amount} /></span>}
          </div>
          <dl className="text-sm">
            <CalcLine label={quote ? "Difference from cash" : "Total interest"} value={<Money value={plan.additionalCost} signed={!!quote && plan.additionalCost !== 0} />} />
          </dl>
        </>
      )}
      {!monthly && <h3 className="font-bold text-ink-900">{plan.kind === "cash" ? "Upcoming bills" : "Pay in full later"}</h3>}
      {plan.kind === "later" && plan.payments[0] && (
        <p className="text-sm text-ink-700"><Money value={plan.totalCost} /> due {formatCalendarDate(plan.payments[0].date)}</p>
      )}
      {plan.kind === "cash" && comparison.upcomingBills.length > 0 && comparison.recurringBillsIncluded ? null : short ? (
        <p className="font-bold text-tone-danger">Short by <Money value={short.amount} /> on {formatCalendarDate(short.date)}</p>
      ) : reserve ? (
        <p className="font-bold text-tone-accent"><Money value={reserve.amount} /> below reserve on {formatCalendarDate(reserve.date)}</p>
      ) : !comparison.recurringBillsIncluded ? (
        <p className="text-sm text-tone-accent">Bills excluded from this estimate.</p>
      ) : (
        <p className="text-sm text-ink-700">No projected shortage through {formatCalendarDate(comparison.projectedThrough)}.</p>
      )}
      {plan.kind === "cash" && comparison.recurringBillsIncluded && (
        <ul className="divide-y divide-paper-200 text-sm text-ink-700">
          {comparison.upcomingBills.slice(0, 3).map((bill, i) => (
            <li key={i} className="flex flex-wrap justify-between gap-x-2 py-2">
              {short?.date === bill.date && comparison.upcomingBills[i - 1]?.date !== bill.date && (
                <span className="w-full font-semibold text-tone-danger">Short by <Money value={short.amount} /> on this date</span>
              )}
              <span>{bill.label} · {formatCalendarDate(bill.date)}</span>
              <Money value={bill.amount} className="font-semibold text-ink-900" />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

type ProjectionProps = { comparison: SpendingPaymentPlanComparison; picked: Scenario };

function Projection({ comparison, picked }: ProjectionProps) {
  return (
    <>
      <h3 className="text-base font-bold text-ink-900">Projected cash · {PLAN_TITLES[picked.kind]}</h3>
      <CashChart key={picked.kind} timeline={picked.timeline} payments={picked.kind === "cash" ? [] : picked.payments} baseline={comparison.baseline} minimumReserve={comparison.minimumReserve}
        from={comparison.asOfDate} through={comparison.projectedThrough} label={PLAN_TITLES[picked.kind]} />
      <p className="text-xs text-ink-600">{projectionBasis(comparison)}</p>
    </>
  );
}

function CashFlow({ comparison, picked }: ProjectionProps) {
  const adviceId = useId();
  const trouble = picked.firstShortfall ?? (comparison.minimumReserve > 0 ? picked.firstBelowReserve : null);
  const billsUntil = addDays(comparison.asOfDate, 60);
  const bills = comparison.upcomingBills;
  const shortAt = trouble ? bills.findIndex((bill) => bill.date >= trouble.date) : -1;

  return (
    <div className="space-y-4 pt-3">
      <div className="space-y-3">
        <section aria-labelledby={adviceId} className="min-w-0">
          <h3 id={adviceId} className="text-sm font-semibold text-ink-900">{bills.some((bill) => bill.date > billsUntil) ? "Upcoming bills" : "Bills in the next 60 days"}</h3>
          {bills.length === 0 ? <p className="mt-2 text-sm text-ink-600">{comparison.recurringBillsIncluded ? "No scheduled bills are due." : "Scheduled bills are unavailable."}</p> : (
            <ul tabIndex={0} aria-label="Scheduled bills" className="mt-2 max-h-96 divide-y divide-paper-200 overflow-y-auto pr-1 text-sm">
              {/* Scrolls on its own so a long bill list doesn't stretch the section; tabIndex lets keyboards scroll it. */}
              {bills.map((bill, index) => (
                <Fragment key={`${bill.date}:${index}`}>
                  {/* One marker where the money runs out, rather than every bill that day in red. */}
                  {index === shortAt ? (
                    <li className="py-2 text-xs font-semibold text-tone-danger">
                      {PLAN_TITLES[picked.kind]}: {picked.firstShortfall ? "cash runs short" : "cash drops below your reserve"} on {formatCalendarDate(trouble!.date)}
                    </li>
                  ) : null}
                  <li className="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-2 text-ink-800">
                    <time dateTime={bill.date} className="w-24 shrink-0 whitespace-nowrap text-xs text-ink-500">{formatCalendarDate(bill.date)}</time>
                    <span title={bill.label} className="min-w-12 flex-1 break-words font-medium">{bill.label}</span>
                    <Money value={bill.amount} className="figure font-semibold" />
                  </li>
                </Fragment>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

function FullComparison({ comparison, input, initialPlan }: {
  comparison: SpendingPaymentPlanComparison;
  input: SpendingPaymentPlanInput;
  initialPlan: Kind;
}) {
  const [shown, setShown] = useState(initialPlan);
  const rec = comparison.recommendation;
  // Preview assumptions stay in the dialog. Opening it must never edit a quote or a chosen date.
  const months = input.installmentTerm ?? (rec.kind === "installments" ? rec.term : 6);
  const date = input.laterDate ?? (rec.kind === "later" ? rec.date : comparison.suggestedLaterDate) ?? addDays(comparison.asOfDate, 30);
  const needsPreview = !input.laterDate || (!input.installment && !input.installmentTerm);
  const { current, retry } = useComparison(needsPreview ? JSON.stringify({
    ...input, installmentTerm: input.installment ? undefined : months, laterDate: date,
  }) : null, 0);
  const report = !needsPreview ? comparison : current?.status === "ready" ? current.comparison : null;
  const picked = report?.scenarios.find((plan) => plan.kind === shown);
  const monthly = report?.scenarios.find((plan) => plan.kind === "installments");

  if (current?.status === "error") {
    return (
      <div className="space-y-3">
        <FormError>{current.message}</FormError>
        <Button type="button" variant="secondary" onClick={retry}>Try again</Button>
      </div>
    );
  }
  if (!report) return <p role="status" className="py-10 text-center text-sm text-ink-700">Comparing all three ways to pay…</p>;

  return (
    <div className="space-y-6 [overflow-wrap:anywhere]">
      <Advice comparison={report} viewing />
      {!report.recurringBillsIncluded && <p className="font-semibold text-tone-accent">Scheduled bills are excluded.</p>}
      <PlanAssumptions comparison={report} />
      <section className="space-y-2">
        <div className="flex flex-wrap justify-between gap-x-4 gap-y-1 text-sm text-ink-700">
          <span>{input.installment ? <>Lender quote · {input.installment.paymentCount} payments</>
            : <>Estimate · {months} {months === 1 ? "month" : "months"} at {report.monthlyRate}% per month</>}</span>
          <span>{input.laterDate ? "Buy later" : "Example purchase date"} · {formatCalendarDate(date)}</span>
        </div>
        <PlanPicker comparison={report} shown={shown} onSelect={setShown}
          monthlyPayment={input.installment?.paymentAmount ?? monthly?.payments[0]?.amount}
          quote={!!input.installment} laterDate={date} loading={false} />
      </section>
      {picked && (
        <div className="grid gap-5 lg:grid-cols-[1.5fr_1fr]">
          <div className="min-w-0 space-y-3">
            <Projection comparison={report} picked={picked} />
            <BudgetPreview scenario={picked} />
          </div>
          <div className="min-w-0 border-paper-200 lg:border-l lg:pl-5">
            <CashFlow comparison={report} picked={picked} />
          </div>
        </div>
      )}
      <section className="space-y-3 border-t border-paper-200 pt-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="text-lg font-bold text-ink-900">Cash at the end of each month</h3>
          <span className="text-sm text-ink-600">{formatCalendarDate(report.asOfDate)} – {formatCalendarDate(report.projectedThrough)}</span>
        </div>
        <MonthEndChart comparison={report} shown={shown} />
      </section>
      {picked && <PlanDetail key={picked.kind} scenario={picked} reserve={report.minimumReserve} />}
    </div>
  );
}

function TermPicker({ term, onTerm, price, rate }: {
  term: InstallmentTerm | null;
  onTerm: (term: InstallmentTerm) => void;
  price: number;
  rate: number | null;
}) {
  const previews = INSTALLMENT_TERMS.map((months) => ({ months, ...termPreview(price, months, rate ?? 0) }));
  const maxInterest = Math.max(...previews.map((preview) => preview.totalInterest));
  const largeAmounts = previews.some(({ monthly, totalInterest }) => Math.max(monthly, totalInterest) >= 100_000);
  return (
    <div role="group" aria-label="Months to pay" className="plan-terms" data-large={largeAmounts}>
      <div className="plan-term-row pb-2 text-xs font-semibold text-ink-600">
        <span>Months<span className="plan-term-unit"> to pay</span></span>
        <span className="text-right">Per month</span>
        <span className="text-right">Total interest</span>
      </div>
      <div className="divide-y divide-paper-200 border-t border-paper-200">
        {previews.map(({ months, monthly, totalInterest }) => {
          const active = term === months;
          const duration = months === 1 ? "1 month" : `${months} months`;
          return (
            <button key={months} type="button" aria-pressed={active} aria-label={duration}
              aria-description={rate === null ? undefined : `${formatMoney(monthly)} per month, ${formatMoney(totalInterest)} total interest`}
              onClick={() => onTerm(months)}
              className={`plan-term-row min-h-tap w-full py-2 text-left text-sm transition-colors focus-visible:relative ${active
                ? "rounded-lg bg-control text-on-control" : "text-ink-800 hover:bg-paper-100"}`}>
              <span className="flex items-center gap-1.5 font-semibold">
                <Check aria-hidden size={16} strokeWidth={3} className={active ? "shrink-0" : "invisible shrink-0"} />
                <span>{months} <span className="plan-term-unit">{months === 1 ? "month" : "months"}</span><span className="plan-term-short">mo</span></span>
              </span>
              <span className="text-right font-bold" data-label="Per month">{rate === null ? "–" : <Money value={monthly} />}</span>
              <span className="plan-term-interest text-right font-semibold">
                {maxInterest > 0 && (
                  <span aria-hidden className={`h-1.5 overflow-hidden rounded-full ${active ? "bg-on-control/25" : "bg-paper-200"}`}>
                    <span className={`block h-full rounded-full ${active ? "bg-on-control" : "bg-[rgb(var(--chart-emphasis))]"}`}
                      style={{ width: `${totalInterest / maxInterest * 100}%` }} />
                  </span>
                )}
                <span data-label="Total interest">{rate === null ? "–" : <Money value={totalInterest} />}</span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function CalcLine({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-3">
      <dt className="text-ink-600">{label}</dt>
      <dd className="font-semibold text-ink-900">{value}</dd>
    </div>
  );
}
