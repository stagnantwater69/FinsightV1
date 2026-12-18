import { useEffect, useState } from "react";
import { getErrorMessage } from "../lib/errors";
import { FEATURE_LABEL, FEATURE_NOTE, PLAN_FEATURES, resetDay, usageWarning } from "../lib/planLimit";
import { getSubscriptionSummary } from "../lib/subscription";
import type { SubscriptionSummary } from "../lib/types";
import { Button } from "./Button";
import { CancelSubscriptionButton } from "./CancelSubscriptionButton";
import { SkeletonPanel } from "./Skeleton";
import { Card } from "./ui";

const PLAN_DATE = new Intl.DateTimeFormat("en-PH", {
  timeZone: "Asia/Manila",
  month: "long",
  day: "numeric",
  year: "numeric",
});

function Meter({ label, used, limit, note, unlimited }: { label: string; used: number; limit: number; note?: string; unlimited: boolean }) {
  const warning = unlimited ? null : usageWarning(used, limit);
  const full = !unlimited && used >= limit;
  const percent = limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 100;
  return (
    <div className="py-4">
      <div className="flex items-baseline justify-between gap-3">
        <span className="font-semibold text-ink-900">{label}</span>
        <div className="shrink-0 text-right">
          <p className={`figure text-sm ${full ? "font-semibold text-tone-danger" : "text-ink-700"}`}>
            {unlimited ? `${used} used` : `${used} of ${limit} used`}
          </p>
          <p className="figure mt-0.5 text-xs text-ink-600">
            {unlimited ? "Unlimited" : `${Math.max(0, limit - used)} remaining`}
          </p>
        </div>
      </div>
      {!unlimited && (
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
      )}
      {warning && <p role="status" className={`mt-1 text-xs font-semibold ${full ? "text-tone-danger" : "text-ink-700"}`}>{label} · {warning}</p>}
      {note && <p className="mt-1.5 text-xs text-ink-500">{note}</p>}
    </div>
  );
}

export function CurrentPlanCard({ memberSince }: { memberSince: string }) {
  const [result, setResult] = useState<{ summary: SubscriptionSummary } | { error: string } | null>(null);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    getSubscriptionSummary(controller.signal).then(
      (summary) => { if (!controller.signal.aborted) setResult({ summary }); },
      (err: unknown) => { if (!controller.signal.aborted) setResult({ error: getErrorMessage(err) }); },
    );
    return () => controller.abort();
  }, [retry]);

  if (!result) {
    return <div aria-busy="true" aria-label="Loading your plan"><SkeletonPanel lines={4} /></div>;
  }
  if ("error" in result) {
    return (
      <Card className="p-5 sm:p-6">
        <h2 className="text-lg font-semibold text-ink-900">Current plan</h2>
        <p role="alert" className="mt-1 text-sm text-ink-700">{result.error}</p>
        <Button variant="secondary" className="mt-3" onClick={() => {
          setResult(null);
          setRetry((count) => count + 1);
        }}>Try again</Button>
      </Card>
    );
  }

  const { summary } = result;
  const dates = [
    { label: "Member since", date: memberSince },
    { label: "Started on", date: summary.startsAt },
    { label: "Ends on", date: summary.endsAt },
  ];
  const status = summary.lapsedAt
    ? "Your Pro period has ended. Free limits apply. You can still open and edit your existing records."
    : "Manual entries, your full history and CSV export have no limit.";

  return (
    <Card className="p-5 sm:p-6">
      <h2 className="text-lg font-semibold text-ink-900" aria-live="polite">
        {summary.isSimulated ? "Simulated Pro" : summary.plan === "PLUS" ? "Pro plan" : "Free plan"}
      </h2>
      <p className="mt-1 text-sm text-ink-700">{status}</p>
      <dl className="mt-4 grid gap-x-5 gap-y-3 border-y border-paper-200 py-3 sm:grid-cols-2">
        {dates.map(({ label, date }) => date && (
          <div key={label}>
            <dt className="text-xs font-semibold text-ink-500">{label}</dt>
            <dd className="mt-0.5 text-sm text-ink-900"><time dateTime={date}>{PLAN_DATE.format(new Date(date))}</time></dd>
          </div>
        ))}
        <div>
          <dt className="text-xs font-semibold text-ink-500">Next monthly reset</dt>
          <dd className="mt-0.5 text-sm text-ink-900">{resetDay(summary.cycle.resetsAt)}</dd>
        </div>
      </dl>
      {summary.plan === "PLUS" && (
        <div className="mt-3">
          <CancelSubscriptionButton summary={summary} onCancelled={(next) => setResult({ summary: next })} />
        </div>
      )}
      {summary.unlimited && <p className="mt-3 text-sm text-ink-700">This test account has unlimited plan allowances.</p>}
      <div className="mt-2 divide-y divide-paper-200">
        {PLAN_FEATURES.map((feature) => {
          const row = feature === "BUSINESS_PROFILES" ? summary.businessProfiles : summary.features.find((entry) => entry.feature === feature);
          return row && <Meter key={feature} label={FEATURE_LABEL[feature]} used={row.used} limit={row.limit} note={FEATURE_NOTE[feature]} unlimited={summary.unlimited} />;
        })}
      </div>
    </Card>
  );
}
