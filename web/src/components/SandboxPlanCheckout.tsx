import { useEffect, useId, useRef, useState } from "react";
import { api } from "../lib/api";
import { getErrorMessage } from "../lib/errors";
import { formatMoney } from "../lib/money";
import { FEATURE_LABEL } from "../lib/planLimit";
import type { LimitedFeature, PlanCode, SubscriptionSummary } from "../lib/types";
import { Button } from "./Button";
import { CancelSubscriptionButton } from "./CancelSubscriptionButton";
import { Card } from "./ui";

const STEPS = ["Plan", "Payment", "Confirm"] as const;
type Step = (typeof STEPS)[number];

export function SandboxPlanCheckout({ summary, features, onChange }: {
  summary: SubscriptionSummary;
  features: LimitedFeature[];
  onChange: (summary: SubscriptionSummary) => void;
}) {
  const [selected, setSelected] = useState<PlanCode>("PLUS");
  const [step, setStep] = useState<Step>("Plan");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const radioId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const lastStep = useRef<Step>("Plan");
  const stepIndex = STEPS.indexOf(step);
  const { catalogue } = summary;
  const { priceCentavos, periodDays } = catalogue.plus;
  const plusPrice = formatMoney(priceCentavos / 100);
  const zero = formatMoney(0);
  const canUpgrade = selected === "PLUS" && summary.plan === "FREE";

  useEffect(() => {
    if (lastStep.current !== step) heading.current?.focus();
    lastStep.current = step;
  }, [step]);

  async function activatePlus() {
    setSaving(true);
    setError(null);
    try {
      const { data } = await api.put<SubscriptionSummary>("/subscription/sandbox");
      onChange(data);
      setSelected(data.plan);
      setStep("Plan");
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section aria-label="Sandbox checkout" className="space-y-5">
      <ol aria-label="Checkout steps" className="mx-auto flex w-full max-w-4xl items-center justify-between gap-2 py-1 sm:gap-4">
        {STEPS.map((name, index) => (
          <li key={name} className={index === STEPS.length - 1 ? "" : "flex min-w-0 flex-1 items-center gap-2 sm:gap-4"}>
            <span aria-current={step === name ? "step" : undefined} className={`flex items-center gap-1.5 whitespace-nowrap text-sm font-semibold sm:gap-2 ${index <= stepIndex ? "text-ink-900" : "text-ink-500"}`}>
              <span className={`figure grid size-7 place-items-center rounded-full border sm:size-8 ${step === name ? "border-edge-brand bg-tint-brand text-tone-brand" : "border-paper-200"}`}>
                {index + 1}
              </span>
              {name}
            </span>
            {index < STEPS.length - 1 && <span aria-hidden="true" className="h-px min-w-2 flex-1 bg-ink-500/30" />}
          </li>
        ))}
      </ol>

      <div className="flex items-center justify-between gap-3">
        <h2 ref={heading} tabIndex={-1} className="font-bold text-ink-900">
          {step === "Plan" ? "Choose a plan" : step === "Payment" ? "Simulated payment" : "Confirm your upgrade"}
        </h2>
        {step !== "Plan" && (
          <Button type="button" size="sm" variant="secondary" disabled={saving} onClick={() => {
            setError(null);
            setStep(step === "Confirm" ? "Payment" : "Plan");
          }}>
            Back
          </Button>
        )}
      </div>

      {step === "Plan" ? (
        <fieldset disabled={saving} className="grid gap-3 sm:grid-cols-2 sm:gap-4">
          <legend className="sr-only">Choose a plan</legend>
          {(["FREE", "PLUS"] as const).map((plan) => {
            const isPlus = plan === "PLUS";
            const label = isPlus ? "Plus" : "Free";
            return (
              <div
                key={plan}
                className={`relative flex flex-col rounded-2xl border p-5 has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-focus sm:p-6 ${selected === plan ? "border-edge-brand bg-tint-brand ring-1 ring-edge-brand" : "border-paper-200 bg-paper"}`}
              >
                <input
                  id={`${radioId}-${plan}`}
                  type="radio"
                  name={radioId}
                  value={plan}
                  checked={selected === plan}
                  onChange={() => { setSelected(plan); setError(null); }}
                  className="absolute right-5 top-5 z-10 size-5 cursor-pointer accent-control sm:right-6 sm:top-6"
                />
                <label htmlFor={`${radioId}-${plan}`} className="cursor-pointer pr-8 text-lg font-bold text-ink-900 after:absolute after:inset-0 after:content-['']">{label}</label>
                <span className="mt-1 text-sm text-ink-700">
                  {summary.plan === plan ? "Your current plan" : isPlus ? "Higher allowances for your business" : "Monthly allowances for everyday use"}
                </span>
                <div className="mt-4 flex flex-wrap items-baseline gap-x-2 gap-y-1">
                  <span className="figure text-3xl font-bold text-ink-900">{isPlus ? plusPrice : zero}</span>
                  {isPlus && <span className="text-sm text-ink-700">{`/ ${periodDays} days`}</span>}
                </div>
                <dl className="mt-5 divide-y divide-paper-200 border-t border-paper-200 text-sm">
                  {features.map((feature) => (
                    <div key={feature} className="flex items-baseline justify-between gap-3 py-2.5">
                      <dt className="text-ink-700">{FEATURE_LABEL[feature]}{feature === "BUSINESS_PROFILES" ? " in total" : " / month"}</dt>
                      <dd className="figure font-bold text-ink-900">{catalogue.limits[plan][feature]}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            );
          })}
        </fieldset>
      ) : (
        <Card className="max-w-2xl p-5 sm:p-6">
          <h3 className="text-lg font-bold text-ink-900">{`Plus for ${periodDays} days`}</h3>
          <p className="mt-1 text-sm text-ink-700">
            {step === "Payment"
              ? "Sandbox uses a simulated payment. You can continue without entering payment details."
              : "Plus starts when you confirm. You can cancel the simulation from Subscription."}
          </p>
          <dl className="mt-4 space-y-2 border-t border-paper-200 pt-4 text-sm">
            <div className="flex justify-between gap-3">
              <dt className="text-ink-700">Plan price</dt>
              <dd className="figure text-ink-900">{plusPrice}</dd>
            </div>
            <div className="flex justify-between gap-3 font-bold text-ink-900">
              <dt>Amount charged</dt>
              <dd className="figure">{zero}</dd>
            </div>
          </dl>
        </Card>
      )}

      <div className="border-t border-paper-200 pt-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-ink-700" aria-live="polite">
            Selected <strong className="font-bold text-ink-900">{selected === "PLUS" ? "Plus" : "Free"}</strong>
            <span className="figure"> · {selected === "PLUS" ? plusPrice : zero}</span>
          </p>
          {step === "Plan" && canUpgrade && <Button onClick={() => setStep("Payment")}>Continue to payment</Button>}
          {step === "Plan" && summary.plan === "PLUS" && (
            <CancelSubscriptionButton summary={summary} onCancelled={(next) => {
              onChange(next);
              setSelected(next.plan);
            }} />
          )}
          {step === "Payment" && <Button onClick={() => setStep("Confirm")}>Continue to confirmation</Button>}
          {step === "Confirm" && <Button disabled={saving} onClick={() => void activatePlus()}>{saving ? "Activating Plus…" : "Activate simulated Plus"}</Button>}
        </div>
        {error && <p role="alert" className="mt-2 text-sm text-tone-danger">{error}</p>}
      </div>
    </section>
  );
}
