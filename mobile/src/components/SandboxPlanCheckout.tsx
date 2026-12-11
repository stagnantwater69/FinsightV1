import { useState } from "react";
import { Pressable, View } from "react-native";
import { useTheme } from "../context/ThemeContext";
import { api, errorMessage } from "../lib/api";
import { FEATURE_LABEL, pesos } from "../lib/planLimit";
import type { LimitedFeature, PlanCode, SubscriptionSummary } from "../lib/types";
import { font, radius, space } from "../theme/tokens";
import { CancelSubscriptionButton } from "./CancelSubscriptionButton";
import { SubpageCard } from "./SubpageKit";
import { Button, ErrorNote, T } from "./ui";

const STEPS = ["Plan", "Payment", "Confirm"] as const;
type Step = (typeof STEPS)[number];

export function SandboxPlanCheckout({ summary, features, onChange }: {
  summary: SubscriptionSummary;
  features: LimitedFeature[];
  onChange: (summary: SubscriptionSummary) => void;
}) {
  const t = useTheme();
  const [selected, setSelected] = useState<PlanCode>("PLUS");
  const [step, setStep] = useState<Step>("Plan");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { catalogue } = summary;
  const { periodDays, priceCentavos } = catalogue.plus;
  const plusPrice = pesos(priceCentavos);
  const zero = pesos(0);
  const canUpgrade = selected === "PLUS" && summary.plan === "FREE";

  async function activatePlus() {
    setSaving(true);
    setError(null);
    try {
      const next = await api.put<SubscriptionSummary>("/subscription/sandbox");
      onChange(next);
      setSelected(next.plan);
      setStep("Plan");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <View style={{ gap: space.md }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.sm }}>
        {STEPS.map((name, index) => (
          <T key={name} accessibilityState={{ selected: step === name }} style={{
            color: step === name ? t.brandText : t.textMuted,
            backgroundColor: step === name ? t.brandSurface : t.surfaceMuted,
            fontFamily: font.sansSemibold,
            paddingHorizontal: space.sm,
            paddingVertical: space.xs,
            borderRadius: radius.sm,
          }}>
            {`${index + 1} ${name}`}
          </T>
        ))}
      </View>
      <T accessibilityRole="header" accessibilityLiveRegion="polite" variant="title">
        {step === "Plan" ? "Choose a plan" : step === "Payment" ? "Simulated payment" : "Confirm your upgrade"}
      </T>

      {step === "Plan" ? (
        <View style={{ gap: space.sm }}>
          {(["FREE", "PLUS"] as const).map((plan) => {
            const isPlus = plan === "PLUS";
            const checked = selected === plan;
            return (
              <Pressable
                key={plan}
                accessibilityRole="radio"
                accessibilityState={{ checked, disabled: saving }}
                disabled={saving}
                onPress={() => { setSelected(plan); setError(null); }}
                style={{
                  backgroundColor: checked ? t.brandSurface : t.surface,
                  borderColor: checked ? t.brandText : t.border,
                  borderWidth: 1,
                  borderRadius: radius.lg,
                  padding: space.md,
                  gap: space.sm,
                }}
              >
                <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: space.sm }}>
                  <T variant="title">{isPlus ? "Plus" : "Free"}</T>
                  {checked && <T style={{ color: t.brandText, fontFamily: font.sansSemibold }}>Selected</T>}
                </View>
                {summary.plan === plan && <T style={{ color: t.textSecondary }}>Your current plan</T>}
                <T variant="title" style={{ fontFamily: font.mono }}>{isPlus ? `${plusPrice} / ${periodDays} days` : zero}</T>
                {features.map((feature) => (
                  <View key={feature} style={{ flexDirection: "row", justifyContent: "space-between", gap: space.sm }}>
                    <T style={{ color: t.textSecondary, flexShrink: 1 }}>{FEATURE_LABEL[feature]}{feature === "BUSINESS_PROFILES" ? " in total" : " / month"}</T>
                    <T style={{ fontFamily: font.mono, color: t.textPrimary }}>{catalogue.limits[plan][feature]}</T>
                  </View>
                ))}
              </Pressable>
            );
          })}
        </View>
      ) : (
        <SubpageCard title={`Plus for ${periodDays} days`}>
          <View style={{ gap: space.sm }}>
            <T style={{ color: t.textSecondary }}>
              {step === "Payment"
                ? "Sandbox uses a simulated payment. You can continue without entering payment details."
                : "Plus starts when you confirm. You can cancel the simulation from Subscription."}
            </T>
            <View style={{ flexDirection: "row", justifyContent: "space-between", gap: space.sm }}>
              <T style={{ color: t.textSecondary }}>Plan price</T>
              <T style={{ fontFamily: font.mono }}>{plusPrice}</T>
            </View>
            <View style={{ flexDirection: "row", justifyContent: "space-between", gap: space.sm }}>
              <T style={{ fontFamily: font.sansSemibold }}>Amount charged</T>
              <T style={{ fontFamily: font.mono }}>{zero}</T>
            </View>
          </View>
        </SubpageCard>
      )}

      {step === "Plan" && canUpgrade && <Button title="Continue to payment" onPress={() => setStep("Payment")} />}
      {step === "Plan" && summary.plan === "PLUS" && (
        <CancelSubscriptionButton summary={summary} onCancelled={(next) => {
          onChange(next);
          setSelected(next.plan);
        }} />
      )}
      {step === "Payment" && <Button title="Continue to confirmation" onPress={() => setStep("Confirm")} />}
      {step === "Confirm" && <Button title="Activate simulated Plus" loading={saving} onPress={() => void activatePlus()} />}
      {step !== "Plan" && (
        <Button title="Back to previous step" variant="secondary" disabled={saving} onPress={() => {
          setError(null);
          setStep(step === "Confirm" ? "Payment" : "Plan");
        }} />
      )}
      {error && <ErrorNote>{error}</ErrorNote>}
    </View>
  );
}
