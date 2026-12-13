import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../lib/api";
import { formatMoney } from "../lib/money";
import { FEATURE_LABEL, FEATURE_NOTE, onPlanLimit, resetDay } from "../lib/planLimit";
import type { PlanLimit, SubscriptionSummary } from "../lib/types";
import { Button } from "./Button";
import { Modal } from "./Modal";

/**
 * Explains a plan limit the moment any request hits one (lib/planLimit.ts).
 * Mounted once in the app shell. The screen that made the request keeps its
 * own error line; this adds what ran out, when it comes back, and what Plus
 * would give.
 */
export function UpgradePrompt() {
  const navigate = useNavigate();
  const [limit, setLimit] = useState<PlanLimit | null>(null);
  const [summary, setSummary] = useState<SubscriptionSummary | null>(null);

  useEffect(() => onPlanLimit(setLimit), []);

  useEffect(() => {
    if (!limit || limit.plan !== "FREE") return;
    let live = true;
    // Only for the Plus figure; the prompt reads fine without it.
    api.get<SubscriptionSummary>("/subscription").then(
      (response) => live && setSummary(response.data),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [limit]);

  if (!limit) return null;
  const name = FEATURE_LABEL[limit.feature].toLowerCase();
  const monthly = limit.resetsAt !== null;
  const plus = summary?.catalogue;
  const plusLimit = plus?.limits.PLUS[limit.feature];
  const close = () => setLimit(null);

  return (
    <Modal open onClose={close} title={monthly ? `This month's ${name} are used up` : `No room for another business`}>
      <div className="space-y-3 text-sm text-ink-700">
        <p>
          {monthly
            ? `You've used ${limit.used} of ${limit.limit}. They come back on ${resetDay(limit.resetsAt!)}.`
            : `Your plan has room for ${limit.limit}, and this account has ${limit.used}. Your businesses stay open; you can't ${limit.used > limit.limit ? "add or restore" : "add"} another.`}
        </p>
        {FEATURE_NOTE[limit.feature] ? <p className="text-ink-500">{FEATURE_NOTE[limit.feature]}</p> : null}
        {limit.plan === "FREE" && plus && plusLimit !== undefined ? (
          <p>
            Plus gives you <span className="figure font-semibold text-ink-900">{plusLimit}</span>
            {monthly ? " a month" : ""}.
            {summary?.billingMode === "sandbox" ? " You can try Plus at no charge in Subscription." : (
              <> Plus costs <span className="figure font-semibold text-ink-900">{formatMoney(plus.plus.priceCentavos / 100)}</span>{" "}
                every {plus.plus.periodDays} days. You can pay by GoTyme or Maya in Subscription.</>
            )}
          </p>
        ) : null}
      </div>
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <Button variant="secondary" onClick={close}>
          Close
        </Button>
        <Button
          onClick={() => {
            close();
            navigate("/settings/plan", { state: { fromSettings: true } });
          }}
        >
          Open Subscription
        </Button>
      </div>
    </Modal>
  );
}
