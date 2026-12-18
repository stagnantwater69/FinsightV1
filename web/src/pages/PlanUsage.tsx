import { useCallback, useEffect, useState } from "react";
import { api } from "../lib/api";
import { getErrorMessage } from "../lib/errors";
import { invalidateServerState } from "../lib/serverStateCache";
import { formatMoney } from "../lib/money";
import { PLAN_CYCLE, PLAN_INCLUSIONS, FEATURE_LABEL, PLAN_FEATURES } from "../lib/planLimit";
import type { SubscriptionSummary } from "../lib/types";
import { Card, PageHead, Pill } from "../components/ui";
import { Button } from "../components/Button";
import { CancelSubscriptionButton } from "../components/CancelSubscriptionButton";
import { SkeletonPanel } from "../components/Skeleton";
import { PlusPayment } from "../components/PlusPayment";
import { SandboxPlanCheckout } from "../components/SandboxPlanCheckout";

export function PlanUsage() {
  return <PlanDetails page />;
}

/** The plan comparison and checkout; the Subscription page and the sidebar's upgrade popup share it. */
export function PlanDetails({ page = false }: { page?: boolean }) {
  const [summary, setSummaryState] = useState<SubscriptionSummary | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    setError(null);
    api.get<SubscriptionSummary>("/subscription").then(
      (response) => setSummaryState(response.data),
      (err: unknown) => setError(getErrorMessage(err)),
    );
  }, []);
  useEffect(load, [load]);
  // A plan change made here also updates the sidebar card and account menu.
  const setSummary = (next: SubscriptionSummary) => {
    setSummaryState(next);
    invalidateServerState({ resourcePrefix: "/subscription" });
  };

  const head = page ? <PageHead title="Subscription" info={summary?.billingMode === "sandbox" ? <Pill tone="info">Sandbox</Pill> : undefined} /> : null;

  if (error) {
    return (
      <div>
        {head}
        <Card className="w-full max-w-3xl p-5">
          <p className="text-sm text-ink-700">{error}</p>
          <Button variant="secondary" className="mt-3" onClick={load}>
            Try again
          </Button>
        </Card>
      </div>
    );
  }
  if (!summary) {
    return (
      <div aria-busy="true">
        {head}
        <div className="w-full max-w-3xl">
          <SkeletonPanel lines={6} />
        </div>
      </div>
    );
  }

  const { catalogue } = summary;
  const sandbox = summary.billingMode === "sandbox";

  return (
    <div>
      {head}
      <div className={`w-full ${sandbox ? "max-w-6xl space-y-5" : page ? "grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]" : "space-y-5"}`}>
        {sandbox && <SandboxPlanCheckout summary={summary} features={PLAN_FEATURES} onChange={setSummary} />}
        {!sandbox && <Card className="min-w-0 p-4 sm:p-5">
          <h2 className="text-lg font-bold text-ink-900">Free and Pro</h2>
          <div className="scroll-slim mt-4 overflow-x-auto rounded-xl border border-paper-200">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-paper-200 bg-paper-50 text-left text-[13px] text-ink-700">
                  <th className="py-3 px-3 font-semibold">Each month</th>
                  <th className="py-2 pr-3 text-right font-semibold">Free</th>
                  <th className="py-3 pr-3 text-right font-semibold">Pro</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-paper-200">
                {PLAN_FEATURES.map((feature) => (
                  <tr key={feature}>
                    <td className="px-3 py-3 text-ink-700">
                      {FEATURE_LABEL[feature]}
                      {feature === "BUSINESS_PROFILES" ? " (in total)" : ""}
                    </td>
                    <td className="figure py-2 pr-3 text-right text-ink-900">{catalogue.limits.FREE[feature]}</td>
                    <td className="figure py-2 pr-3 text-right font-bold text-tone-brand">{catalogue.limits.PLUS[feature]}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-3 text-sm text-ink-700">
            Free costs ₱0. Pro costs <span className="figure font-semibold text-ink-900">{formatMoney(catalogue.plus.priceCentavos / 100)}</span> for{" "}
            {catalogue.plus.periodDays} days.
          </p>
          {summary.plan === "PLUS" && <div className="mt-4"><CancelSubscriptionButton summary={summary} onCancelled={setSummary} /></div>}
        </Card>}

        {!sandbox && <PlusPayment summary={summary} onSent={load} />}
        <div className="space-y-1 text-sm text-ink-600 xl:col-span-full">
          <p>{PLAN_INCLUSIONS}</p>
          <p>{PLAN_CYCLE}</p>
        </div>
      </div>
    </div>
  );
}
