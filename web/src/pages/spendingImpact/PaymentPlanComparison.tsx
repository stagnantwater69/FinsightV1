import { useEffect, useId, useState } from "react";
import { AxiosError, isAxiosError } from "axios";
import { Button } from "../../components/Button";
import { Field, TextInput } from "../../components/Field";
import { api } from "../../lib/api";
import { getErrorMessage } from "../../lib/errors";
import { formatMoney, roundMoneyToCentavos } from "../../lib/money";
import { installmentRateInput, type InterestPeriod, type InstallmentComparison, type SpendingPaymentPlanInput } from "../../lib/spendingImpactPlans";
import { InstallmentResults } from "./PaymentPlanResults";

const MAX_AMOUNT = 9_999_999_999.99;
/** An example, not any lender's rate: the owner is told to replace it with their own. */
const EXAMPLE_MONTHLY_RATE = 3;
/** Long enough that typing a price sends one request, short enough to feel immediate. */
const AUTO_RUN_DELAY_MS = 400;
const COMPARISON_RETRY_DELAYS_MS = [1_000, 3_000];

type Execution = { key: string } & (
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; comparison: InstallmentComparison }
);

function isMoney(value: number, minimum: number) {
  return Number.isFinite(value) && value >= minimum && value <= MAX_AMOUNT && roundMoneyToCentavos(value) === value;
}

function moneyError(minimum = 0) {
  return `Enter ${formatMoney(minimum)} to ${formatMoney(MAX_AMOUNT)} with up to two decimal places.`;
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
        const { data } = await api.post<InstallmentComparison>(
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

export function PaymentPlanComparison({ purchaseAmount, businessProfileId }: {
  purchaseAmount: number | "";
  businessProfileId?: number;
}) {
  const validPurchaseAmount = typeof purchaseAmount === "number" && isMoney(purchaseAmount, 0.01) ? purchaseAmount : null;
  const priceReady = validPurchaseAmount !== null;
  const [rateDraft, setRateDraft] = useState(String(EXAMPLE_MONTHLY_RATE));
  const group = useId();
  const [period, setPeriod] = useState<InterestPeriod>("monthly");
  const { rates, error: rateError, hint } = installmentRateInput(rateDraft, period);
  const requestKey = businessProfileId !== undefined && validPurchaseAmount !== null && rates
    ? JSON.stringify({ businessProfileId, purchaseAmount: validPurchaseAmount, includeInstallmentOptions: true, installmentTerm: 24, ...rates })
    : null;
  const { current, retry } = useComparison(requestKey);
  const comparison = current?.status === "ready" ? current.comparison : null;
  const monthly = comparison?.scenarios?.find((plan) => plan.kind === "installments");

  if (businessProfileId === undefined) return null;
  return (
    <div className="mt-4 space-y-5">
      <div className="space-y-2">
        <div className="grid items-start gap-3 sm:grid-cols-2 sm:gap-6">
          <fieldset className="min-w-0">
            <legend className="mb-1.5 text-[13px] font-semibold text-ink-800">Interest period</legend>
            <div className="grid grid-cols-2 rounded-xl bg-paper-100 p-1">
              {(["monthly", "yearly"] as const).map(value => (
                <label key={value} className="relative cursor-pointer">
                  <input type="radio" className="peer absolute inset-0 h-full w-full cursor-pointer opacity-0" name={group} value={value}
                    checked={period === value} onChange={() => setPeriod(value)} />
                  <span className="flex min-h-tap items-center justify-center rounded-lg text-sm font-semibold text-ink-600 peer-checked:bg-paper peer-checked:text-tone-brand peer-checked:shadow-sm peer-focus-visible:ring-2 peer-focus-visible:ring-focus">
                    {value === "monthly" ? "Monthly" : "Yearly"}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          <Field label={period === "monthly" ? "Monthly interest (%)" : "Yearly interest (%)"} error={rateError}>
            <TextInput inputMode="decimal" value={rateDraft} onChange={event => setRateDraft(event.target.value)} className="figure h-12" />
          </Field>
        </div>
        {hint && <p className="text-sm text-ink-600" aria-live="polite">{hint}</p>}
      </div>
      {!priceReady ? (
        <p className="rounded-xl bg-paper-100 p-4 text-sm text-ink-700" role="status">
          {purchaseAmount === "" ? "Enter the price to compare 1, 3, 6, 9, 12, 18 and 24 months." : moneyError(0.01)}
        </p>
      ) : !requestKey ? null : current?.status === "error" ? (
        <div role="alert" className="text-sm text-tone-danger">{current.message}
          <Button type="button" variant="ghost" onClick={retry}>Retry comparison</Button>
        </div>
      ) : comparison && validPurchaseAmount !== null && rates ? (
        <InstallmentResults
          comparison={comparison}
          businessProfileId={businessProfileId}
          purchaseAmount={validPurchaseAmount}
          rates={rates}
        />
      ) : <p role="status" className="text-sm text-ink-600">Checking installments and scheduled bills…</p>}
      {monthly && <BudgetPreview scenario={monthly} />}
    </div>
  );
}

type Scenario = InstallmentComparison["scenarios"][number];

function BudgetPreview({ scenario }: { scenario: Scenario }) {
  const budget = scenario.budgetPreview;
  if (!budget) return null;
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
        {scenario.estimated ? "Estimates start next month." : <>{formatMoney(dueThisMonth)} this month · {formatMoney(dueLater)} in later months</>}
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
        <p className="text-xs text-tone-accent">Check pending bills before using a daily estimate.</p>}
    </section>
  );
}
