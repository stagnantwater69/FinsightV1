import { useEffect, useState } from "react";
import { View } from "react-native";
import { InfoSheet } from "./InfoSheet";
import { Button, T } from "./ui";
import { useTheme } from "../context/ThemeContext";
import { api } from "../lib/api";
import { FEATURE_LABEL, FEATURE_NOTE, onPlanLimit, pesos, resetDay } from "../lib/planLimit";
import type { PlanLimit, SubscriptionSummary } from "../lib/types";
import { space } from "../theme/tokens";

/**
 * Explains a plan limit the moment any request hits one (lib/planLimit.ts).
 * Mounted once beside the tabs. The screen that made the request keeps its
 * own error line; this adds what ran out, when it comes back, and what Plus
 * would give. Same copy as web/src/components/UpgradePrompt.tsx.
 */
export function UpgradePrompt({ onOpenPlan }: { onOpenPlan: () => void }) {
  const t = useTheme();
  const [limit, setLimit] = useState<PlanLimit | null>(null);
  const [summary, setSummary] = useState<SubscriptionSummary | null>(null);

  useEffect(() => onPlanLimit(setLimit), []);

  useEffect(() => {
    if (!limit || limit.plan !== "FREE") return;
    let live = true;
    // Only for the Plus figure; the prompt reads fine without it.
    api.get<SubscriptionSummary>("/subscription").then(
      (data) => {
        if (live) setSummary(data);
      },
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
    <InfoSheet visible onClose={close} title={monthly ? `This month's ${name} are used up` : "No room for another business"}>
      <T style={{ color: t.textSecondary }}>
        {monthly
          ? `You've used ${limit.used} of ${limit.limit}. They come back on ${resetDay(limit.resetsAt!)}.`
          : `Your plan has room for ${limit.limit}, and this account has ${limit.used}. Your businesses stay open; you can't ${limit.used > limit.limit ? "add or restore" : "add"} another.`}
      </T>
      {FEATURE_NOTE[limit.feature] ? <T style={{ color: t.textMuted }}>{FEATURE_NOTE[limit.feature]}</T> : null}
      {limit.plan === "FREE" && plus && plusLimit !== undefined ? (
        <T style={{ color: t.textSecondary }}>
          {`Plus gives you ${plusLimit}${monthly ? " a month" : ""}. `}
          {summary?.billingMode === "sandbox"
            ? "You can try Plus at no charge in Subscription."
            : `Plus costs ${pesos(plus.plus.priceCentavos)} every ${plus.plus.periodDays} days. You can pay by GoTyme or Maya in Subscription.`}
        </T>
      ) : null}
      <View style={{ gap: space.sm }}>
        <Button
          title="Open Subscription"
          onPress={() => {
            close();
            onOpenPlan();
          }}
        />
        <Button variant="secondary" title="Close" onPress={close} />
      </View>
    </InfoSheet>
  );
}
