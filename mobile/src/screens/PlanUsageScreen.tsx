import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ContentScrollView } from "../components/ContentScrollView";
import { CancelSubscriptionButton } from "../components/CancelSubscriptionButton";
import { Button, ErrorNote, Screen, T } from "../components/ui";
import { PlusPayment } from "../components/PlusPayment";
import { SandboxPlanCheckout } from "../components/SandboxPlanCheckout";
import { SubpageCard, SubpageHeader } from "../components/SubpageKit";
import { useTheme } from "../context/ThemeContext";
import { api, errorMessage } from "../lib/api";
import { PLAN_CYCLE, PLAN_INCLUSIONS, FEATURE_LABEL, PLAN_FEATURES, pesos } from "../lib/planLimit";
import type { SubscriptionSummary } from "../lib/types";
import { font, space } from "../theme/tokens";
import type { MoreScreenProps } from "../navigation/types";

/** Same content as web/src/pages/PlanUsage.tsx. */
export function PlanUsageScreen({ navigation }: MoreScreenProps<"PlanUsage">) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const [summary, setSummary] = useState<SubscriptionSummary | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    setError(null);
    api.get<SubscriptionSummary>("/subscription").then(setSummary, (err: unknown) => setError(errorMessage(err)));
  }, []);
  useEffect(load, [load]);

  const body = (() => {
    if (error) {
      return (
        <View style={{ gap: space.md }}>
          <ErrorNote>{error}</ErrorNote>
          <Button variant="secondary" title="Try again" onPress={load} />
        </View>
      );
    }
    if (!summary) return <ActivityIndicator color={t.brandText} style={{ marginTop: space.xl }} accessibilityLabel="Loading your plan" />;

    const { catalogue } = summary;
    const sandbox = summary.billingMode === "sandbox";

    return (
      <>
        {sandbox && <SandboxPlanCheckout summary={summary} features={PLAN_FEATURES} onChange={setSummary} />}
        {!sandbox && <SubpageCard title="Free and Pro">
          <View style={{ flexDirection: "row", paddingBottom: space.xs, borderBottomWidth: 1, borderBottomColor: t.border }}>
            <T style={{ flex: 1, fontFamily: font.sansSemibold, color: t.textMuted }}>Each month</T>
            <T style={{ width: 56, textAlign: "right", fontFamily: font.sansSemibold, color: t.textMuted }}>Free</T>
            <T style={{ width: 56, textAlign: "right", fontFamily: font.sansSemibold, color: t.textMuted }}>Pro</T>
          </View>
          {PLAN_FEATURES.map((feature) => (
            <View key={feature} style={{ flexDirection: "row", paddingVertical: space.sm, borderBottomWidth: 1, borderBottomColor: t.border }}>
              <T style={{ flex: 1, color: t.textSecondary }}>{`${FEATURE_LABEL[feature]}${feature === "BUSINESS_PROFILES" ? " (in total)" : ""}`}</T>
              <T style={{ width: 56, textAlign: "right", fontFamily: font.mono, color: t.textPrimary }}>{String(catalogue.limits.FREE[feature])}</T>
              <T style={{ width: 56, textAlign: "right", fontFamily: font.mono, color: t.textPrimary }}>{String(catalogue.limits.PLUS[feature])}</T>
            </View>
          ))}
          <T style={{ marginTop: space.md, color: t.textSecondary }}>
            {`Free costs ₱0. Pro costs ${pesos(catalogue.plus.priceCentavos)} for ${catalogue.plus.periodDays} days.`}
          </T>
          {summary.plan === "PLUS" && <View style={{ marginTop: space.md }}><CancelSubscriptionButton summary={summary} onCancelled={setSummary} /></View>}
        </SubpageCard>}

        <T variant="caption">{PLAN_INCLUSIONS}</T>
        <T variant="caption">{PLAN_CYCLE}</T>
        {!sandbox && <PlusPayment summary={summary} onSent={load} />}
      </>
    );
  })();

  return (
    <Screen>
      <SubpageHeader title="Subscription" right={summary?.billingMode === "sandbox" ? <T style={{ color: t.brandText }}>Sandbox</T> : undefined} onBack={() => {
        if (navigation.canGoBack?.() !== false && navigation.goBack) navigation.goBack();
        else navigation.navigate("MoreHome");
      }} />
      <ContentScrollView
        contentContainerStyle={{ padding: space.lg, paddingTop: space.xs, paddingBottom: Math.max(insets.bottom, space.lg) + space.lg, gap: space.md }}
      >
        {body}
      </ContentScrollView>
    </Screen>
  );
}
