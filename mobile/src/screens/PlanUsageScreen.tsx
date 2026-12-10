import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ContentScrollView } from "../components/ContentScrollView";
import { Button, ErrorNote, Screen, T } from "../components/ui";
import { PlusPayment } from "../components/PlusPayment";
import { SubpageCard, SubpageHeader } from "../components/SubpageKit";
import { useTheme } from "../context/ThemeContext";
import { api, errorMessage } from "../lib/api";
import { FEATURE_LABEL, FEATURE_NOTE, pesos, resetDay } from "../lib/planLimit";
import type { LimitedFeature, SubscriptionSummary } from "../lib/types";
import { font, radius, space, typeScale } from "../theme/tokens";
import type { MoreScreenProps } from "../navigation/types";

const ROWS: LimitedFeature[] = ["RECEIPT_SCAN", "AI_CREDIT", "CSV_IMPORT", "BUSINESS_PROFILES"];

function Meter({ label, used, limit, note, first }: { label: string; used: number; limit: number; note?: string; first: boolean }) {
  const t = useTheme();
  const full = used >= limit;
  const share = limit > 0 ? Math.min(1, used / limit) : 1;
  return (
    <View style={{ paddingVertical: space.md, borderTopWidth: first ? 0 : 1, borderTopColor: t.border, gap: space.xs }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", gap: space.md }}>
        <T style={{ fontFamily: font.sansSemibold, color: t.textPrimary, flexShrink: 1 }}>{label}</T>
        <T style={{ fontFamily: font.mono, color: full ? t.statusText.critical : t.textSecondary }}>{`${used} of ${limit}`}</T>
      </View>
      <View
        accessible
        accessibilityRole="progressbar"
        accessibilityLabel={label}
        accessibilityValue={{ min: 0, max: limit, now: Math.min(used, limit), text: `${used} of ${limit} used` }}
        style={{ height: 8, borderRadius: radius.full, backgroundColor: t.surfaceMuted, overflow: "hidden" }}
      >
        <View style={{ width: `${share * 100}%`, height: "100%", borderRadius: radius.full, backgroundColor: full ? t.statusText.critical : t.brandText }} />
      </View>
      {note ? <T style={{ fontSize: typeScale.bodySm, color: t.textMuted }}>{note}</T> : null}
    </View>
  );
}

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
    const usage = new Map<LimitedFeature, { used: number; limit: number }>(summary.features.map((row) => [row.feature, row]));
    usage.set("BUSINESS_PROFILES", summary.businessProfiles);
    const status =
      summary.plan === "PLUS" && summary.endsAt
        ? `Plus runs until ${new Date(summary.endsAt).toLocaleDateString("en-PH", { timeZone: "Asia/Manila", month: "long", day: "numeric", year: "numeric" })}.`
        : summary.lapsedAt
          ? "Your Plus period has ended. Everything you recorded is still here, with Free allowances."
          : "Manual entries, your full history and CSV export have no limit.";

    return (
      <>
        <SubpageCard title={summary.plan === "PLUS" ? "Plus" : "Free plan"}>
          <T style={{ color: t.textSecondary }}>{`${status} Monthly allowances come back on ${resetDay(summary.cycle.resetsAt)}.`}</T>
          {ROWS.map((feature, index) => {
            const row = usage.get(feature)!;
            return <Meter key={feature} first={index === 0} label={FEATURE_LABEL[feature]} used={row.used} limit={row.limit} note={FEATURE_NOTE[feature]} />;
          })}
        </SubpageCard>

        <SubpageCard title="Free and Plus">
          <View style={{ flexDirection: "row", paddingBottom: space.xs, borderBottomWidth: 1, borderBottomColor: t.border }}>
            <T style={{ flex: 1, fontFamily: font.sansSemibold, color: t.textMuted }}>Each month</T>
            <T style={{ width: 56, textAlign: "right", fontFamily: font.sansSemibold, color: t.textMuted }}>Free</T>
            <T style={{ width: 56, textAlign: "right", fontFamily: font.sansSemibold, color: t.textMuted }}>Plus</T>
          </View>
          {ROWS.map((feature) => (
            <View key={feature} style={{ flexDirection: "row", paddingVertical: space.sm, borderBottomWidth: 1, borderBottomColor: t.border }}>
              <T style={{ flex: 1, color: t.textSecondary }}>{`${FEATURE_LABEL[feature]}${feature === "BUSINESS_PROFILES" ? " (in total)" : ""}`}</T>
              <T style={{ width: 56, textAlign: "right", fontFamily: font.mono, color: t.textPrimary }}>{String(catalogue.limits.FREE[feature])}</T>
              <T style={{ width: 56, textAlign: "right", fontFamily: font.mono, color: t.textPrimary }}>{String(catalogue.limits.PLUS[feature])}</T>
            </View>
          ))}
          <T style={{ marginTop: space.md, color: t.textSecondary }}>
            {`Plus costs ${pesos(catalogue.plus.priceCentavos)} for ${catalogue.plus.periodDays} days.`}
          </T>
        </SubpageCard>

        <PlusPayment summary={summary} onSent={load} />
      </>
    );
  })();

  return (
    <Screen>
      <SubpageHeader title="Plan and usage" onBack={() => {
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
