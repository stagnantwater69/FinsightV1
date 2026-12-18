import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, View } from "react-native";
import { useIsFocused } from "@react-navigation/native";
import { useTheme } from "../context/ThemeContext";
import { api, errorMessage } from "../lib/api";
import { FEATURE_LABEL, FEATURE_NOTE, PLAN_FEATURES, resetDay, usageWarning } from "../lib/planLimit";
import type { SubscriptionSummary } from "../lib/types";
import { font, radius, space, typeScale } from "../theme/tokens";
import { CancelSubscriptionButton } from "./CancelSubscriptionButton";
import { SubpageCard } from "./SubpageKit";
import { Button, ErrorNote, T } from "./ui";

const PLAN_DATE = new Intl.DateTimeFormat("en-PH", {
  timeZone: "Asia/Manila",
  month: "long",
  day: "numeric",
  year: "numeric",
});

function Meter({ label, used, limit, note, first, unlimited }: { label: string; used: number; limit: number; note?: string; first: boolean; unlimited: boolean }) {
  const t = useTheme();
  const warning = unlimited ? null : usageWarning(used, limit);
  const full = !unlimited && used >= limit;
  const share = limit > 0 ? Math.min(1, used / limit) : 1;
  return (
    <View style={{ paddingVertical: space.md, borderTopWidth: first ? 0 : 1, borderTopColor: t.border, gap: space.xs }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", gap: space.md }}>
        <T style={{ fontFamily: font.sansSemibold, color: t.textPrimary, flexShrink: 1 }}>{label}</T>
        <View style={{ alignItems: "flex-end", flexShrink: 1, gap: space.xs }}>
          <T style={{ fontFamily: font.mono, textAlign: "right", color: full ? t.statusText.critical : t.textSecondary }}>{unlimited ? `${used} used` : `${used} of ${limit} used`}</T>
          <T style={{ fontFamily: font.mono, textAlign: "right", fontSize: typeScale.bodySm, color: t.textMuted }}>
            {unlimited ? "Unlimited" : `${Math.max(0, limit - used)} remaining`}
          </T>
        </View>
      </View>
      {!unlimited && (
        <View
          accessible
          accessibilityRole="progressbar"
          accessibilityLabel={label}
          accessibilityValue={{ min: 0, max: limit, now: Math.min(used, limit), text: `${used} of ${limit} used` }}
          style={{ height: 8, borderRadius: radius.full, backgroundColor: t.surfaceMuted, overflow: "hidden" }}
        >
          <View style={{ width: `${share * 100}%`, height: "100%", borderRadius: radius.full, backgroundColor: full ? t.statusText.critical : t.brandText }} />
        </View>
      )}
      {warning && <T accessibilityLiveRegion="polite" style={{ fontFamily: font.sansSemibold, color: full ? t.statusText.critical : t.statusText.warning }}>{label} · {warning}</T>}
      {note && <T style={{ fontSize: typeScale.bodySm, color: t.textMuted }}>{note}</T>}
    </View>
  );
}

export function CurrentPlanCard({ memberSince }: { memberSince: string }) {
  const t = useTheme();
  const isFocused = useIsFocused();
  const [result, setResult] = useState<{ summary: SubscriptionSummary } | { error: string } | null>(null);
  const [retry, setRetry] = useState(0);
  const activeLoad = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!isFocused) return;
    const controller = new AbortController();
    activeLoad.current = controller;
    api.get<SubscriptionSummary>("/subscription", undefined, controller.signal).then(
      (summary) => { if (!controller.signal.aborted) setResult({ summary }); },
      (err: unknown) => { if (!controller.signal.aborted) setResult({ error: errorMessage(err) }); },
    );
    return () => controller.abort();
  }, [isFocused, retry]);

  if (!result) {
    return <SubpageCard title="Current plan"><ActivityIndicator color={t.brandText} accessibilityLabel="Loading your plan" /></SubpageCard>;
  }
  if ("error" in result) {
    return (
      <SubpageCard title="Current plan">
        <View style={{ gap: space.sm }}>
          <ErrorNote>{result.error}</ErrorNote>
          <Button variant="secondary" title="Try again" onPress={() => {
            setResult(null);
            setRetry((count) => count + 1);
          }} />
        </View>
      </SubpageCard>
    );
  }

  const { summary } = result;
  const details = [
    { label: "Member since", value: memberSince && PLAN_DATE.format(new Date(memberSince)) },
    { label: "Started on", value: summary.startsAt && PLAN_DATE.format(new Date(summary.startsAt)) },
    { label: "Ends on", value: summary.endsAt && PLAN_DATE.format(new Date(summary.endsAt)) },
    { label: "Next monthly reset", value: resetDay(summary.cycle.resetsAt) },
  ];
  const status = summary.lapsedAt
    ? "Your Pro period has ended. Free limits apply. You can still open and edit your existing records."
    : "Manual entries, your full history and CSV export have no limit.";

  return (
    <SubpageCard title={summary.isSimulated ? "Simulated Pro" : summary.plan === "PLUS" ? "Pro plan" : "Free plan"}>
      <T style={{ color: t.textSecondary }}>{status}</T>
      <View style={{ marginTop: space.md, paddingVertical: space.md, gap: space.sm, borderTopWidth: 1, borderBottomWidth: 1, borderColor: t.border }}>
        {details.map(({ label, value }) => value && (
          <View key={label} style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", gap: space.xs }}>
            <T style={{ color: t.textMuted }}>{label}</T>
            <T style={{ color: t.textPrimary }}>{value}</T>
          </View>
        ))}
      </View>
      {summary.plan === "PLUS" && (
        <View style={{ marginTop: space.md }}>
          <CancelSubscriptionButton summary={summary} onCancelled={(next) => {
            activeLoad.current?.abort();
            setResult({ summary: next });
          }} />
        </View>
      )}
      {summary.unlimited && <T style={{ color: t.textSecondary, marginTop: space.sm }}>This test account has unlimited plan allowances.</T>}
      {PLAN_FEATURES.map((feature, index) => {
        const row = feature === "BUSINESS_PROFILES" ? summary.businessProfiles : summary.features.find((entry) => entry.feature === feature);
        return row && <Meter key={feature} first={index === 0} label={FEATURE_LABEL[feature]} used={row.used} limit={row.limit} note={FEATURE_NOTE[feature]} unlimited={summary.unlimited} />;
      })}
    </SubpageCard>
  );
}
