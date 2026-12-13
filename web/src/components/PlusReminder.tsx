import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { reminderStage } from "../lib/planLimit";
import { getSubscriptionSummary } from "../lib/subscription";

/**
 * The renewal reminder, computed from the end date on each load: no job sends
 * it and nothing is stored on the server. Dismissing hides that stage only, on
 * this browser, so the one-day reminder still appears after the seven-day one.
 */
export function PlusReminder() {
  const [period, setPeriod] = useState<{ endsAt: string; sandbox: boolean } | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(null);
  // Checked again on each page change, so a renewal approved meanwhile clears the banner.
  const { pathname } = useLocation();

  useEffect(() => {
    const controller = new AbortController();
    getSubscriptionSummary(controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) setPeriod(data.endsAt ? { endsAt: data.endsAt, sandbox: data.billingMode === "sandbox" } : null);
      },
      () => undefined,
    );
    return () => controller.abort();
  }, [pathname]);

  const endsAt = period?.endsAt ?? null;
  const stage = reminderStage(endsAt);
  const key = stage && endsAt ? `finsight:plus-reminder:${endsAt}:${stage}` : null;
  if (pathname === "/settings/plan" || !stage || !key || dismissed === key || localStorage.getItem(key)) return null;
  const when = new Date(endsAt!).toLocaleString("en-PH", { timeZone: "Asia/Manila", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" });

  return (
    <div role="status" className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl bg-tint-accent px-4 py-3 text-sm text-tone-accent ring-1 ring-edge-accent">
      <p className="min-w-0 flex-1">
        {stage === "last" ? `Plus ends on ${when}, in less than a day.` : `Plus ends on ${when}.`} After that, Free allowances apply. Your records stay.
      </p>
      <Link to="/settings/plan" state={{ fromSettings: true }} className="inline-flex min-h-tap items-center font-semibold underline">
        {period?.sandbox ? "Open Subscription" : "Renew Plus"}
      </Link>
      <button
        type="button"
        onClick={() => {
          localStorage.setItem(key, "1");
          setDismissed(key);
        }}
        className="inline-flex min-h-tap items-center font-semibold"
      >
        Dismiss
      </button>
    </div>
  );
}
