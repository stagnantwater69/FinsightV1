import { useCallback, useEffect, useState } from "react";
import { api } from "../lib/api";
import { getErrorMessage } from "../lib/errors";
import { formatMoney } from "../lib/money";
import { FEATURE_LABEL, FEATURE_NOTE, resetDay } from "../lib/planLimit";
import type { LimitedFeature, SubscriptionSummary } from "../lib/types";
import { Card, PageHead } from "../components/ui";
import { Button } from "../components/Button";
import { SkeletonPanel } from "../components/Skeleton";
import { PlusPayment } from "../components/PlusPayment";

const ROWS: LimitedFeature[] = ["RECEIPT_SCAN", "AI_CREDIT", "CSV_IMPORT", "BUSINESS_PROFILES"];

function Meter({ label, used, limit, note }: { label: string; used: number; limit: number; note?: string }) {
  const percent = limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 100;
  const full = used >= limit;
  return (
    <div className="py-4">
      <div className="flex items-baseline justify-between gap-3">
        <span className="font-semibold text-ink-900">{label}</span>
        <span className={`figure text-sm ${full ? "font-semibold text-tone-danger" : "text-ink-700"}`}>
          {used} of {limit}
        </span>
      </div>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={limit}
        aria-valuenow={Math.min(used, limit)}
        aria-valuetext={`${used} of ${limit} used`}
        className="mt-2 h-2 w-full overflow-hidden rounded-full bg-paper-200"
      >
        <div className={`h-full rounded-full ${full ? "bg-tone-danger" : "bg-brand-600"}`} style={{ width: `${percent}%` }} />
      </div>
      {note ? <p className="mt-1.5 text-xs text-ink-500">{note}</p> : null}
    </div>
  );
}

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

  const head = <PageHead title="Plan and usage" subtitle="What your plan includes and how much of this month's allowance is left." />;

  if (error) {
    return (
      <div className="max-w-3xl">
        {head}
        <Card className="p-5">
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
      <div className="max-w-3xl" aria-busy="true">
        {head}
        <SkeletonPanel lines={6} />
      </div>
    );
  }

  const { catalogue } = summary;
  const resets = resetDay(summary.cycle.resetsAt);
  const usage = new Map(summary.features.map((row) => [row.feature as LimitedFeature, row]));
  usage.set("BUSINESS_PROFILES", { feature: "RECEIPT_SCAN", ...summary.businessProfiles });

  return (
    <div className="max-w-3xl">
      {head}
      <div className="space-y-5">
        <Card className="p-5">
          <h2 className="text-lg font-bold text-ink-900">
            {summary.plan === "PLUS" ? "Plus" : "Free plan"}
          </h2>
          <p className="mt-1 text-sm text-ink-700">
            {summary.plan === "PLUS" && summary.endsAt
              ? `Plus runs until ${new Date(summary.endsAt).toLocaleDateString("en-PH", { timeZone: "Asia/Manila", month: "long", day: "numeric", year: "numeric" })}.`
              : summary.lapsedAt
                ? "Your Plus period has ended. Everything you recorded is still here, with Free allowances."
                : "Manual entries, your full history and CSV export have no limit."}{" "}
            Monthly allowances come back on {resets}.
          </p>
          <div className="mt-2 divide-y divide-paper-200">
            {ROWS.map((feature) => {
              const row = usage.get(feature)!;
              return (
                <Meter
                  key={feature}
                  label={FEATURE_LABEL[feature]}
                  used={row.used}
                  limit={row.limit}
                  note={FEATURE_NOTE[feature]}
                />
              );
            })}
          </div>
        </Card>

        <Card className="p-5">
          <h2 className="text-lg font-bold text-ink-900">Free and Plus</h2>
          <div className="scroll-slim mt-3 overflow-x-auto">
            <table className="w-full min-w-[20rem] text-sm">
              <thead>
                <tr className="border-b border-paper-200 text-left text-ink-500">
                  <th className="py-2 pr-3 font-semibold">Each month</th>
                  <th className="py-2 pr-3 text-right font-semibold">Free</th>
                  <th className="py-2 text-right font-semibold">Plus</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-paper-200">
                {ROWS.map((feature) => (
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
        </Card>

        <PlusPayment summary={summary} onSent={load} />
      </div>
    </div>
  );
}
