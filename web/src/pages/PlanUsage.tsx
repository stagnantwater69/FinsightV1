import { useCallback, useEffect, useState } from "react";
import { api } from "../lib/api";
import { getErrorMessage } from "../lib/errors";
import { formatMoney } from "../lib/money";
import { FEATURE_LABEL, PLAN_FEATURES } from "../lib/planLimit";
import type { SubscriptionSummary } from "../lib/types";
import { Card, PageHead, Pill } from "../components/ui";
import { Button } from "../components/Button";
import { CancelSubscriptionButton } from "../components/CancelSubscriptionButton";
import { SkeletonPanel } from "../components/Skeleton";
import { PlusPayment } from "../components/PlusPayment";
import { SandboxPlanCheckout } from "../components/SandboxPlanCheckout";

export function PlanUsage() {
  const [summary, setSummary] = useState<SubscriptionSummary | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    setError(null);
    api.get<SubscriptionSummary>("/subscription").then(
      (response) => setSummary(response.data),
      (err: unknown) => setError(getErrorMessage(err)),
    );
  }, []);
  useEffect(load, [load]);

  const head = <PageHead title="Subscription" info={summary?.billingMode === "sandbox" ? <Pill tone="info">Sandbox</Pill> : undefined} />;

  if (error) {
    return (
      <div>
        {head}
        <Card className="mx-auto w-full max-w-3xl p-5">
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
        <div className="mx-auto w-full max-w-3xl">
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
      <div className={`mx-auto w-full space-y-6 ${sandbox ? "max-w-6xl" : "max-w-3xl"}`}>
        {sandbox && <SandboxPlanCheckout summary={summary} features={PLAN_FEATURES} onChange={setSummary} />}
        {!sandbox && <Card className="p-5">
          <h2 className="text-lg font-bold text-ink-900">Free and Plus</h2>
          <div className="scroll-slim mt-3 overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-paper-200 text-left text-ink-500">
                  <th className="py-2 pr-3 font-semibold">Each month</th>
                  <th className="py-2 pr-3 text-right font-semibold">Free</th>
                  <th className="py-2 text-right font-semibold">Plus</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-paper-200">
                {PLAN_FEATURES.map((feature) => (
                  <tr key={feature}>
                    <td className="py-2 pr-3 text-ink-700">
                      {FEATURE_LABEL[feature]}
                      {feature === "BUSINESS_PROFILES" ? " (in total)" : ""}
                    </td>
                    <td className="figure py-2 pr-3 text-right text-ink-900">{catalogue.limits.FREE[feature]}</td>
                    <td className="figure py-2 text-right text-ink-900">{catalogue.limits.PLUS[feature]}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-3 text-sm text-ink-700">
            Plus costs <span className="figure font-semibold text-ink-900">{formatMoney(catalogue.plus.priceCentavos / 100)}</span> for{" "}
            {catalogue.plus.periodDays} days.
          </p>
          {summary.plan === "PLUS" && <div className="mt-4"><CancelSubscriptionButton summary={summary} onCancelled={setSummary} /></div>}
        </Card>}

        {!sandbox && <PlusPayment summary={summary} onSent={load} />}
      </div>
    </div>
  );
}
