import { useEffect, useState } from "react";
import { useLocation } from "react-router-dom";
import { RotateCcw } from "lucide-react";
import { useBusinessProfiles } from "../context/BusinessProfileContext";
import { api } from "../lib/api";
import { getErrorMessage } from "../lib/errors";
import { InsightsTabs } from "../components/AppShell";
import { ButtonLink } from "../components/Button";
import { AskFinSightButton } from "../components/AskFinSightButton";
import { ReportingPeriodScope, useReportingPeriod } from "../context/ReportingPeriodContext";
import { periodParams } from "../lib/reportingPeriod";
import type { SpendingImpact as SpendingImpactData } from "../lib/types";
import { PageHead } from "../components/ui";
import { Field, MoneyInput } from "../components/Field";
import { formatMoney } from "../components/Money";
import { PaymentPlanComparison } from "./spendingImpact/PaymentPlanComparison";

const MAX_PRICE = 9_999_999_999.99;

export function SpendingImpact() {
  return (
    <ReportingPeriodScope scope="spending-impact">
      <SpendingImpactPage />
    </ReportingPeriodScope>
  );
}

function SpendingImpactPage() {
  const { selected } = useBusinessProfiles();
  const location = useLocation();
  const [plannedAmount, setPlannedAmount] = useState<number | "">(() => {
    const prefill = (location.state as { plannedAmount?: unknown } | null)?.plannedAmount;
    return typeof prefill === "number" && Number.isFinite(prefill) && prefill > 0 ? prefill : "";
  });
  const [resetKey, setResetKey] = useState(0);
  const { selection, ready: periodReady } = useReportingPeriod();
  const [result, setResult] = useState<{
    key: string;
    businessId: number;
    data?: SpendingImpactData;
    error?: string;
  }>();
  const validPrice = plannedAmount !== "" && plannedAmount > 0 && plannedAmount <= MAX_PRICE
    && Math.round(plannedAmount * 100) / 100 === plannedAmount;
  const requestKey = selected && periodReady && validPrice
    ? JSON.stringify({ businessProfileId: selected.id, plannedAmount, ...periodParams(selection) })
    : null;
  const current = result?.key === requestKey ? result : undefined;
  const data = current?.data;
  const isCalculating = requestKey !== null && !current;

  useEffect(() => {
    if (!requestKey) return;
    const params = JSON.parse(requestKey);
    const controller = new AbortController();
    const timeout = setTimeout(async () => {
      const request = { key: requestKey, businessId: params.businessProfileId };
      try {
        const response = await api.get<SpendingImpactData>("/insights/spending-impact", {
          params, signal: controller.signal,
        });
        if (!controller.signal.aborted) setResult({ ...request, data: response.data });
      } catch (err) {
        if (!controller.signal.aborted) setResult({ ...request, error: getErrorMessage(err) });
      }
    }, 200);
    return () => {
      clearTimeout(timeout);
      controller.abort();
    };
  }, [requestKey]);

  /*
   * No `if (!selected) return <NoBusinessProfile />` any more. Nothing on this
   * page is ever saved — it is a what-if calculator — so with no business it
   * keeps its form and sits in its own "enter an amount" state, with the funds
   * line standing down. The effect above already no-ops without one, so no
   * request is fired.
   */

  const fundsCalculation = data?.availableFundsCalculation;
  const lastCheck = result?.businessId === selected?.id ? result?.data : undefined;
  const displayedAvailableFunds = fundsCalculation?.calculatedAmount ?? lastCheck?.funds.before;
  const availableFundsLabel = fundsCalculation ? "Recorded available funds" : "Available funds";
  const availableFundsProvenance = fundsCalculation
    ? [
        `Opening balance ${formatMoney(fundsCalculation.baselineAmount)}`,
        fundsCalculation.ownerFundsAdded && fundsCalculation.ownerFundsAdded > 0
          ? `plus ${formatMoney(fundsCalculation.ownerFundsAdded)} you added`
          : null,
        `plus ${formatMoney(fundsCalculation.confirmedSalesAdded)} sales`,
        `less ${formatMoney(fundsCalculation.confirmedExpensesDeducted)} expenses.`,
      ].filter(Boolean).join(", ")
    : null;

  return (
    <div>
      <PageHead eyebrow="Insights" title="Spending impact"
        subtitle="Compare monthly installments and see how they affect your business funds. Nothing is saved." />
      <InsightsTabs />

      <section aria-label="Payment calculator" className="card rounded-2xl bg-paper p-4 sm:p-6">
        <div className="grid items-end gap-3 sm:grid-cols-2 sm:gap-6">
          <Field htmlFor="plannedAmount" label="Planned amount"
            labelAction={plannedAmount !== "" ? (
              <button type="button"
                className="inline-flex items-center gap-1 text-xs font-semibold text-tone-brand hover:underline"
                onClick={() => {
                  setPlannedAmount("");
                  setResult(undefined);
                  setResetKey(value => value + 1);
                }}>
                <RotateCcw aria-hidden size={13} /> Reset
              </button>
            ) : null}>
            <MoneyInput min={0.01} max={MAX_PRICE} value={plannedAmount}
              onChange={(event) => setPlannedAmount(event.target.value === "" ? "" : Number(event.target.value))}
              placeholder="e.g. 11000" className="h-14 !text-2xl font-bold" />
          </Field>
          {selected ? (
            <div className="flex flex-wrap items-center justify-between gap-x-3 text-sm text-ink-600 sm:block sm:pb-1 sm:text-right">
              <span className="inline-flex items-center gap-1">
                <span>{availableFundsLabel}</span>
              </span>
              <div className="figure break-words font-bold text-ink-900 sm:text-xl">
                {displayedAvailableFunds !== undefined ? formatMoney(displayedAvailableFunds) : isCalculating ? "Checking…" : "—"}
              </div>
            </div>
          ) : <ButtonLink to="/onboarding" variant="primary">Finish business setup</ButtonLink>}
        </div>
        {availableFundsProvenance && <p className="mt-2 text-xs text-ink-500 sm:text-right">{availableFundsProvenance}</p>}
        {selected && (
          <PaymentPlanComparison key={selected.id + "-" + resetKey} businessProfileId={selected.id}
            purchaseAmount={plannedAmount}
          />
        )}
      </section>

      <AskFinSightButton originModule="Spending Impact" />
    </div>
  );
}
