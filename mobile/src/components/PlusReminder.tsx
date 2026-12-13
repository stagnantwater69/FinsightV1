import { useFocusEffect } from "@react-navigation/native";
import { useCallback, useState } from "react";
import { View } from "react-native";
import { api } from "../lib/api";
import { reminderStage } from "../lib/planLimit";
import type { SubscriptionSummary } from "../lib/types";
import { space } from "../theme/tokens";
import { Button, Callout } from "./ui";

/**
 * The renewal reminder on the dashboard, computed from the end date each time
 * the dashboard comes into view. Nothing is sent by a job. Renders nothing on a failed check.
 */
export function PlusReminder({ onRenew }: { onRenew: () => void }) {
  const [period, setPeriod] = useState<{ endsAt: string; sandbox: boolean } | null>(null);
  // shortcut: dismissal lasts until the app restarts; store it if owners ask for it to stick.
  const [dismissed, setDismissed] = useState<string | null>(null);

  // Checked again whenever the dashboard comes back into view, so a renewal approved meanwhile clears it.
  useFocusEffect(useCallback(() => {
    let live = true;
    api.get<SubscriptionSummary>("/subscription").then(
      (summary) => {
        if (live) setPeriod(summary.endsAt ? { endsAt: summary.endsAt, sandbox: summary.billingMode === "sandbox" } : null);
      },
      () => undefined,
    );
    return () => { live = false; };
  }, []));

  const endsAt = period?.endsAt ?? null;
  const stage = reminderStage(endsAt);
  if (!stage || dismissed === `${endsAt}:${stage}`) return null;
  const when = new Date(endsAt!).toLocaleString("en-PH", { timeZone: "Asia/Manila", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" });
  return (
    <View style={{ gap: space.sm }}>
      <Callout tone={stage === "last" ? "warn" : "info"}>
        {`${stage === "last" ? `Plus ends on ${when}, in less than a day.` : `Plus ends on ${when}.`} After that, Free allowances apply. Your records stay.`}
      </Callout>
      <View style={{ flexDirection: "row", gap: space.sm }}>
        <Button title={period?.sandbox ? "Open Subscription" : "Renew Plus"} variant="secondary" onPress={onRenew} />
        <Button title="Dismiss" variant="ghost" onPress={() => setDismissed(`${endsAt}:${stage}`)} />
      </View>
    </View>
  );
}
