import { ContentScrollView } from "../components/ContentScrollView";
/**
 * The three-step business setup a new owner lands in after their first login.
 *
 * WHY A WIZARD RATHER THAN THE FORM THAT ALREADY EXISTED. The single screen
 * asked six questions at once, four of them financial, before showing anything
 * of value — and on a phone that is six fields fighting a keyboard that covers
 * half of them. Split three ways, each screen asks two or three related things
 * and says what they are for.
 *
 * WHAT COUNTS AS "NOT SET UP" is not a new flag: it is having no business
 * profiles. See lib/onboardingDraft.ts.
 *
 * THE PROFILE IS CREATED AT THE END OF STEP 2, not step 3, because step 3
 * imports records and records need a business to belong to.
 *
 * Mirrors web/src/pages/Onboarding.tsx question for question — same fields,
 * same order, same words — while keeping the platform's own shapes: chips
 * rather than a dropdown, a bottom sheet rather than a dialog.
 */
import { InfoTip } from "../components/InfoTip";
import { StarterCategoryChoices } from "../components/StarterCategoryChoices";
import { LargeExpenseThresholdGuide, MonthlyEstimateGuide } from "../lib/figureGuides";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { type TextInputInstance, Animated, AppState, BackHandler, Easing, KeyboardAvoidingView, Platform, View, useWindowDimensions } from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import {
  Button,
  Card,
  ConfirmSheet,
  ErrorNote,
  Field,
  Screen,
  SelectChip,
  T,
} from "../components/ui";
import { Mascot } from "../components/MascotState";
import { useAuth } from "../context/AuthContext";
import { useBusinessProfiles } from "../context/BusinessProfileContext";
import { errorMessage } from "../lib/api";
import { FIELD_LIMITS } from "../lib/fieldLimits";
import { formatMoney, parseAmountInput } from "../lib/money";
import { font, radius, space, typeScale } from "../theme/tokens";
import { useReducedMotion } from "../lib/useReducedMotion";
import { useTheme } from "../context/ThemeContext";
import {
  BUSINESS_TYPES,
  EMPTY_DRAFT,
  applyExpensesUnsure,
  applyFieldUpdate,
  UNSURE_TARGET_COPY,
  hasErrors,
  matchBusinessType,
  thresholdDisplayValue,
  toBusinessProfileInput,
  validateBasics,
  validateNumbers,
  type BusinessFieldErrors,
  type BusinessProfileDraft,
  type BusinessTextField,
} from "../lib/businessProfileDraft";
import {
  clearOnboarding,
  dismissOnboarding,
  readOnboarding,
  saveOnboardingDraft,
} from "../lib/onboardingDraft";
import type { DashboardScreenProps } from "../navigation/types";
import { openInTab } from "../navigation/openInTab";
import { EstimateUnsure } from "../components/EstimateUnsure";

/**
 * The steps, named.
 *
 * A bare "Step 2 of 3" says how far along but not what is coming, which is the
 * question an owner deciding whether to carry on is actually asking. The names
 * are also what the rail announces to a screen reader, where a row of bars is
 * nothing at all.
 */
const STEP_NAMES = ["Your business", "Starting figures", "You're ready"] as const;
const STEP_TEST_IDS = [
  "onboarding-step-business",
  "onboarding-step-starting-figures",
  "onboarding-step-ready",
] as const;
const TOTAL_STEPS = STEP_NAMES.length;

/** Where the owner can go straight from the end of setup. */
export type OnboardingNext = "sale" | "expense" | "scan" | "import";

/**
 * The progress tracker: the three steps by name, numbered, with done ones
 * checked — web's step list, laid across the card.
 * Not tappable — jumping to step 2 before step 1 is valid would build a profile
 * that cannot be created, and a control that sometimes refuses is worse than
 * no control.
 *
 * ONE ACCESSIBLE ELEMENT, not nine. The circles, lines and names are one fact;
 * `accessibilityRole="progressbar"` with the sentence as its label is what a
 * screen reader can actually use.
 */
function StepRail({ step }: { step: number }) {
  const t = useTheme();
  const reached = t.brand[500];
  return (
    <View
      testID={STEP_TEST_IDS[step - 1]}
      style={{ flexDirection: "row", marginBottom: space.xl }}
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={`Step ${step} of ${TOTAL_STEPS}: ${STEP_NAMES[step - 1]}`}
      accessibilityValue={{ min: 1, max: TOTAL_STEPS, now: step }}
    >
      {STEP_NAMES.map((name, i) => {
        const n = i + 1;
        const done = n < step;
        const current = n === step;
        return (
          <View key={name} style={{ flex: 1, alignItems: "center" }}>
            {/* The same numbered list as web's sidebar, laid across: the line into a step fills once it is reached. */}
            <View style={{ flexDirection: "row", alignItems: "center", alignSelf: "stretch" }}>
              <View style={{ flex: 1, height: 2, backgroundColor: i === 0 ? "transparent" : n <= step ? reached : t.border }} />
              <View
                style={{
                  width: 32,
                  height: 32,
                  borderRadius: radius.full,
                  alignItems: "center",
                  justifyContent: "center",
                  backgroundColor: done ? t.brandSolid : t.surface,
                  borderWidth: done ? 0 : current ? 2 : 1,
                  borderColor: current ? reached : t.borderStrong,
                }}
              >
                {done ? (
                  <Ionicons name="checkmark" size={16} color={t.onBrandSolid} />
                ) : (
                  <T style={{ fontFamily: font.sansSemibold, fontSize: typeScale.label, color: current ? t.brandText : t.textMuted }}>{n}</T>
                )}
              </View>
              <View style={{ flex: 1, height: 2, backgroundColor: n === TOTAL_STEPS ? "transparent" : done ? reached : t.border }} />
            </View>
            <T
              numberOfLines={2}
              style={{
                marginTop: 6,
                textAlign: "center",
                fontSize: typeScale.caption,
                fontFamily: current || done ? font.sansSemibold : font.sans,
                color: current || done ? t.textPrimary : t.textMuted,
              }}
            >
              {name}
            </T>
          </View>
        );
      })}
    </View>
  );
}

/** Web's setup header: the mark and wordmark, with the quiet way out on the right. */
function BrandBar({ action }: { action?: React.ReactNode }) {
  const t = useTheme();
  return (
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space.md, marginBottom: space.lg }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm, flexShrink: 1 }}>
        <Mascot state="brandMark" size={36} />
        <T style={{ fontFamily: font.displayBold, fontSize: typeScale.title, color: t.brandText }}>FinSight</T>
      </View>
      {action}
    </View>
  );
}

/**
 * The daily target drawn as the sum it is — monthly expenses ÷ open days — the
 * same preview web's setup shows, so the two inputs explain themselves.
 */
function TargetPreview({ draft }: { draft: BusinessProfileDraft }) {
  const t = useTheme();
  const { width, fontScale } = useWindowDimensions();
  if (draft.expensesUnsure) {
    return (
      <View style={{ borderRadius: radius.lg, borderWidth: 1, borderColor: t.border, backgroundColor: t.surfaceSunken, padding: space.md, marginBottom: space.md }}>
        <T style={{ fontSize: typeScale.bodySm, color: t.textSecondary }}>{`No daily sales target yet. ${UNSURE_TARGET_COPY}`}</T>
      </View>
    );
  }
  const stacked = width < 360 || fontScale > 1.2;
  const expenses = parseAmountInput(draft.expectedMonthlyExpenses) ?? 0;
  const days = Number(draft.operatingDays);
  const hasDays = Number.isInteger(days) && days > 0;
  const ready = expenses > 0 && hasDays;
  const cells = [
    { icon: "wallet-outline" as const, label: "Monthly expenses", value: expenses > 0 ? formatMoney(expenses) : null },
    { icon: "calendar-outline" as const, label: "Open days", value: hasDays ? String(days) : null },
    { icon: "flag-outline" as const, label: "Daily target", value: ready ? formatMoney(expenses / days) : null },
  ];
  return (
    <View
      accessible
      accessibilityLiveRegion="polite"
      accessibilityLabel={
        ready
          ? `Starting daily sales target ${formatMoney(expenses / days)}, from ${formatMoney(expenses)} over ${days} open days.`
          : "Enter monthly expenses and open days to see your starting daily sales target."
      }
      style={{ borderRadius: radius.lg, borderWidth: 1, borderColor: t.border, backgroundColor: t.surfaceSunken, padding: space.md, marginBottom: space.md }}
    >
      <View style={{ flexDirection: stacked ? "column" : "row", alignItems: "center", gap: space.xs }}>
        {cells.map((cell, i) => {
          const result = i === 2 && ready;
          return (
            <View key={cell.label} style={{ flexDirection: stacked ? "column" : "row", alignItems: "center", gap: space.xs, flex: stacked ? undefined : 1, alignSelf: stacked ? "stretch" : undefined }}>
              {i > 0 ? <T style={{ color: t.textMuted, fontFamily: font.sansSemibold }}>{i === 1 ? "÷" : "="}</T> : null}
              <View
                style={{
                  flex: stacked ? undefined : 1,
                  alignSelf: "stretch",
                  alignItems: "center",
                  borderRadius: radius.md,
                  paddingVertical: space.sm,
                  paddingHorizontal: space.xs,
                  backgroundColor: result ? t.brandSolid : t.surface,
                  borderWidth: result ? 0 : 1,
                  borderColor: t.border,
                }}
              >
                <Ionicons name={cell.icon} size={16} color={result ? t.onBrandSolidMuted : t.textMuted} />
                <T numberOfLines={1} style={{ marginTop: 2, fontSize: typeScale.micro, color: result ? t.onBrandSolidMuted : t.textMuted }}>
                  {cell.label}
                </T>
                <T
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  style={{ fontFamily: font.monoSemibold, fontVariant: ["tabular-nums"], fontSize: typeScale.bodySm, color: result ? t.onBrandSolid : cell.value ? t.textPrimary : t.textMuted }}
                >
                  {cell.value ?? "?"}
                </T>
              </View>
            </View>
          );
        })}
      </View>
      <T variant="caption" style={{ marginTop: space.sm, textAlign: "center", color: t.textMuted }}>
        Your first target. Once a full month of records is in, FinSight uses those instead.
      </T>
    </View>
  );
}

/** The divider above a step's buttons, as web's form footer has. */
function StepFooter({ children }: { children: React.ReactNode }) {
  const t = useTheme();
  return <View style={{ borderTopWidth: 1, borderTopColor: t.border, paddingTop: space.lg, marginTop: space.md }}>{children}</View>;
}

/** One line of the readiness summary: what was saved, in the owner's own figures. */
function ReadyLine({ label, value }: { label: string; value: string }) {
  const t = useTheme();
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: space.sm }}>
      <Ionicons
        name="checkmark-circle-outline"
        size={18}
        color={t.statusText.good}
        // Decorative: every line here is a completed one, and the heading above
        // already says so. Announcing "checkmark" four times says nothing.
        accessibilityElementsHidden
        importantForAccessibility="no"
      />
      <T variant="caption" style={{ flex: 1, color: t.textSecondary }}>
        <T variant="caption" style={{ color: t.textPrimary }}>
          {label}:{" "}
        </T>
        {value}
      </T>
    </View>
  );
}

/** A number the owner typed, as pesos — or a dash where they left it blank. */
function pesos(raw: string): string {
  const value = parseAmountInput(raw);
  return value === null ? "not set" : formatMoney(value);
}

/**
 * The same wizard reached deliberately, from the dashboard's "Continue setup"
 * prompt, rather than automatically on launch.
 *
 * It exists so that resuming works the same way it does on the web, where
 * /onboarding is a route anyone can navigate to regardless of whether they
 * dismissed it. Without it, an owner who skipped would have no way back in
 * short of reinstalling.
 */
/**
 * Where each end-of-setup action lands. One table, used by both entry points,
 * so the resumed wizard and the first-run wizard cannot disagree about what
 * "Scan a receipt" means.
 *
 * Every one of these is a screen in the Records stack — see App.tsx's
 * `<Stack.Screen name=…>` list, which tests/navigationTargets.test.ts pins.
 */
export const ONBOARDING_NEXT_SCREENS: Record<OnboardingNext, "AddSales" | "AddExpense" | "ScanReceipt" | "ImportCsv"> = {
  sale: "AddSales",
  expense: "AddExpense",
  scan: "ScanReceipt",
  import: "ImportCsv",
};

export function OnboardingResumeScreen({ navigation }: DashboardScreenProps<"Onboarding">) {
  return (
    <OnboardingScreen
      onDone={(next) => {
        navigation.goBack();
        // Resolved up the tree to the Records tab — all four destinations are
        // siblings of this stack, not children of it.
        if (next) openInTab(navigation, "Records", ONBOARDING_NEXT_SCREENS[next]);
      }}
    />
  );
}

export function OnboardingScreen({
  onDone,
}: {
  /**
   * Leaves the wizard for the main app. A `next` also opens the screen the
   * owner picked on the readiness step — see ONBOARDING_NEXT_SCREENS.
   */
  onDone: (next?: OnboardingNext) => void;
}) {
  const t = useTheme();
  const { profile: user } = useAuth();
  const { createProfile } = useBusinessProfiles();

  const [step, setStep] = useState(1);
  const [draft, setDraft] = useState<BusinessProfileDraft>(EMPTY_DRAFT);
  const [starterCategoryKeys, setStarterCategoryKeys] = useState<string[]>([]);
  const [fieldErrors, setFieldErrors] = useState<BusinessFieldErrors>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const creating = useRef(false);
  const [confirmingSkip, setConfirmingSkip] = useState(false);
  /** Set once step 2 succeeds, so step 3 knows the business exists. */
  const [created, setCreated] = useState(false);
  const [customType, setCustomType] = useState(false);

  const userId = user?.id ?? 0;

  /*
   * Each step slides in from the side the owner is heading, as web's does.
   * A layout effect, so the new step never paints at rest before moving.
   */
  const reduceMotion = useReducedMotion();
  const fade = useRef(new Animated.Value(1)).current;
  const slide = useRef(new Animated.Value(0)).current;
  const shownStep = useRef(step);
  useLayoutEffect(() => {
    const direction = step > shownStep.current ? 1 : -1;
    shownStep.current = step;
    if (reduceMotion) return;
    fade.setValue(0);
    slide.setValue(direction * 24);
    const easing = Easing.out(Easing.cubic);
    Animated.parallel([
      Animated.timing(fade, { toValue: 1, duration: 260, easing, useNativeDriver: true }),
      Animated.timing(slide, { toValue: 0, duration: 260, easing, useNativeDriver: true }),
    ]).start();
  }, [step, reduceMotion, fade, slide]);
  useEffect(() => {
    // Turned on mid-slide: land the step where it belongs rather than finish moving.
    if (!reduceMotion) return;
    fade.setValue(1);
    slide.setValue(0);
  }, [reduceMotion, fade, slide]);

  // Restoring is async here (SecureStore), unlike the web's synchronous
  // localStorage — so the fields fill in a moment after mount rather than on
  // first paint. Guarded against a resolve that lands after the owner has
  // already started typing, which would otherwise overwrite them.
  const touched = useRef(false);
  useEffect(() => {
    if (!userId) return;
    let active = true;
    void readOnboarding(userId).then((stored) => {
      if (!active || touched.current || !stored.draft) return;
      setDraft((d) => ({ ...d, ...stored.draft }));
      const type = stored.draft.type;
      // Case-insensitively: a stored "Food Business" is the list's "Food
      // business", not a type the chips have no word for. See matchBusinessType.
      if (type && matchBusinessType(type) === null) setCustomType(true);
    });
    return () => {
      active = false;
    };
  }, [userId]);

  useEffect(() => {
    if (userId && touched.current && !created) void saveOnboardingDraft(userId, draft);
  }, [userId, draft, created]);

  /*
   * A FLUSH ON THE WAY TO THE BACKGROUND.
   *
   * The effect above already writes on every change, so in the normal case
   * the keystore is current. What it does not cover is the write that was
   * in flight — SecureStore is async — when Android decided to reclaim the
   * process behind a phone call or a camera app. Writing once more as the app
   * leaves the foreground costs nothing and closes that window; the write is
   * idempotent, so a duplicate is harmless.
   *
   * A REF, not the state, is read here: this subscription is set up once, and
   * capturing `draft` in the closure would freeze it at whatever was typed
   * before the listener was attached.
   */
  const latestDraft = useRef(draft);
  latestDraft.current = draft;
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (next) => {
      if (next === "active") return;
      if (userId && touched.current && !created) void saveOnboardingDraft(userId, latestDraft.current);
    });
    return () => subscription.remove();
  }, [userId, created]);

  const fundsRef = useRef<TextInputInstance>(null);
  const monthlyRef = useRef<TextInputInstance>(null);
  const daysRef = useRef<TextInputInstance>(null);
  const thresholdRef = useRef<TextInputInstance>(null);

  function update(key: BusinessTextField, value: string) {
    touched.current = true;
    if (key === "type" && value.trim() !== draft.type.trim()) setStarterCategoryKeys([]);
    setDraft((d) => applyFieldUpdate(d, key, value));
    // Cleared on edit rather than revalidated per keystroke: an error that
    // disappears as you start fixing it encourages, one that rewrites itself
    // mid-word is noise.
    setFieldErrors((e) => (key in e ? { ...e, [key]: undefined } : e));
  }

  function continueFromBasics() {
    const errors = validateBasics(draft);
    if (hasErrors(errors)) return setFieldErrors(errors);
    setStep(2);
  }

  async function create() {
    if (creating.current) return;
    const errors = validateNumbers(draft);
    if (hasErrors(errors)) return setFieldErrors(errors);

    setError(null);
    creating.current = true;
    setBusy(true);
    try {
      const payload = toBusinessProfileInput(draft);
      await createProfile(starterCategoryKeys.length ? { ...payload, starterCategoryKeys } : payload);
      if (userId) await clearOnboarding(userId);
      setCreated(true);
      setStep(3);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      creating.current = false;
      setBusy(false);
    }
  }

  async function skip() {
    if (creating.current) return;
    setConfirmingSkip(false);
    if (userId) await dismissOnboarding(userId);
    onDone();
  }

  /**
   * What the Android back gesture does inside the wizard.
   *
   * WHY IT NEEDS HANDLING AT ALL. This screen renders three different steps in
   * one component, so as far as the navigator is concerned there is nothing to
   * go back to: on the first-run path the wizard is not even in a stack. Back
   * from step 2 therefore did what back always does at the root — it dropped
   * the app to the home screen, mid-setup, with the owner's answers still on
   * screen. They survive (the draft is in the keystore), but nothing said so,
   * and "I pressed back and lost it" is not a thing anyone tries twice.
   *
   * Now: back walks the wizard BACKWARDS a step, and only asks to leave from
   * step 1 — through the same confirmation the Skip button uses, so there is
   * one wording and one consequence. Step 3 does not intercept: the business
   * exists by then and the step is optional, so back may leave.
   */
  const onBack = useCallback(() => {
    if (creating.current) return true;
    if (confirmingSkip) {
      setConfirmingSkip(false);
      return true;
    }
    if (step === 2) {
      setStep(1);
      return true;
    }
    if (step === 1) {
      setConfirmingSkip(true);
      return true;
    }
    return false;
  }, [confirmingSkip, step]);

  useEffect(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", onBack);
    return () => subscription.remove();
  }, [onBack]);

  const businessName = draft.name.trim();
  const heading =
    step === 1
      ? { title: "Tell us about your business", subtitle: "Name it and pick the closest fit." }
      : step === 2
        ? { title: "Your starting figures", subtitle: "Rough numbers are fine. You can change them later." }
        : {
            title: businessName ? `${businessName} is set up` : "Your business is set up",
            subtitle: "Your dashboard is ready. Pick one thing to do first.",
          };

  return (
    <Screen safeTop>
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1 }}>
        <ContentScrollView
          contentContainerStyle={{ padding: space.lg, paddingBottom: space.xxl * 2 }}
          keyboardShouldPersistTaps="handled"
        >
          {/*
            Skip is a ghost button on purpose. It has to be findable — someone
            who cannot leave a setup screen is trapped — but the quieter of the
            two actions should be the one that abandons the task.
          */}
          <BrandBar
            action={
              step < 3 ? (
                <Button title="Skip for now" variant="ghost" disabled={busy} onPress={() => setConfirmingSkip(true)} />
              ) : undefined
            }
          />

          <Card>
            <StepRail step={step} />

            <Animated.View style={{ opacity: fade, transform: [{ translateX: slide }] }}>
              {step === 3 ? (
                <View style={{ flexDirection: "row", alignItems: "center", gap: space.md, marginBottom: space.lg }}>
                  <View
                    style={{ width: 52, height: 52, borderRadius: radius.full, borderWidth: 3, borderColor: t.brandBorder, alignItems: "center", justifyContent: "center" }}
                  >
                    <Ionicons name="checkmark" size={26} color={t.textMuted} />
                  </View>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <T accessibilityRole="header" style={{ fontFamily: font.displayBold, fontSize: typeScale.subpageTitle, lineHeight: 29, color: t.textPrimary }}>
                      {heading.title}
                    </T>
                    <T variant="caption" style={{ marginTop: 2 }}>{heading.subtitle}</T>
                  </View>
                </View>
              ) : (
                <View style={{ marginBottom: space.lg }}>
                  <T accessibilityRole="header" style={{ fontFamily: font.displayBold, fontSize: typeScale.subpageTitle, lineHeight: 29, color: t.textPrimary }}>
                    {heading.title}
                  </T>
                  <T variant="caption" style={{ marginTop: 2 }}>{heading.subtitle}</T>
                </View>
              )}

              {step === 1 ? (
                <>
                  <Field
                    label="Business name"
                    value={draft.name}
                    onChangeText={(v) => update("name", v)}
                    error={fieldErrors.name}
                    maxLength={FIELD_LIMITS.businessName}
                    placeholder="e.g. Aling Nena's Store"
                    autoFocus
                    returnKeyType="done"
                  />

                  <T variant="label" style={{ marginBottom: space.sm, color: t.textSecondary }}>
                    Business type
                  </T>
                  {/*
                    Chips rather than the web's dropdown. A picker wheel on a phone
                    hides every option but one behind a tap, and with six choices
                    showing them all costs less space than the control that would
                    conceal them.
                  */}
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.sm, marginBottom: space.md }}>
                    {BUSINESS_TYPES.map((type) => (
                      <SelectChip
                        key={type}
                        label={type}
                        // Compared through the same case-insensitive match the
                        // restore above uses, so a chip is lit for a stored
                        // "Food Business" rather than none of them being.
                        selected={!customType && matchBusinessType(draft.type) === type}
                        onPress={() => {
                          setCustomType(false);
                          update("type", type);
                        }}
                      />
                    ))}
                    <SelectChip
                      label="Other…"
                      selected={customType}
                      onPress={() => {
                        setCustomType(true);
                        // Cleared rather than kept: the box below is empty, and
                        // leaving the old value in state would save a type the
                        // owner can no longer see.
                        update("type", "");
                      }}
                    />
                  </View>

                  {customType ? (
                    <Field
                      label="Tell us what kind"
                      value={draft.type}
                      onChangeText={(v) => update("type", v)}
                      maxLength={FIELD_LIMITS.businessType}
                      placeholder="e.g. Tire shop, laundry, printing"
                      autoFocus
                      returnKeyType="done"
                    />
                  ) : null}

                  {fieldErrors.type ? <ErrorNote>{fieldErrors.type}</ErrorNote> : null}

                  <StarterCategoryChoices
                    businessType={draft.type}
                    selectedKeys={starterCategoryKeys}
                    onChange={setStarterCategoryKeys}
                    disabled={busy}
                  />

                  <StepFooter>
                    <Button title="Continue" variant="primary" onPress={continueFromBasics} />
                  </StepFooter>
                </>
              ) : null}

              {step === 2 ? (
                <>
                  {/* One line per field, as web's setup has it: what to enter, not an essay on why. */}
                  <Field
                    ref={fundsRef}
                    label="Opening balance (PHP)"
                    hint="Cash the business has right now."
                    value={draft.availableFunds}
                    onChangeText={(v) => update("availableFunds", v)}
                    error={fieldErrors.availableFunds}
                    keyboardType="decimal-pad"
                    placeholder="0"
                    autoFocus
                    returnKeyType="next"
                    submitBehavior="submit"
                    onSubmitEditing={() => monthlyRef.current?.focus()}
                  />
                  <Field
                    ref={monthlyRef}
                    label="Starting monthly expense estimate (PHP)"
                    hint="Rent, stock, wages and bills in a normal month."
                    labelInfo={
                      <InfoTip title="What the monthly estimate is for" label="About the starting monthly expense estimate">
                        <MonthlyEstimateGuide />
                      </InfoTip>
                    }
                    value={draft.expectedMonthlyExpenses}
                    onChangeText={(v) => {
                      update("expectedMonthlyExpenses", v);
                      if (draft.expensesUnsure) setDraft((d) => ({ ...d, expensesUnsure: false }));
                    }}
                    error={fieldErrors.expectedMonthlyExpenses}
                    keyboardType="decimal-pad"
                    placeholder={draft.expensesUnsure ? "Not sure yet" : "0"}
                    returnKeyType="next"
                    submitBehavior="submit"
                    onSubmitEditing={() => daysRef.current?.focus()}
                  />
                  <EstimateUnsure
                    draft={draft}
                    onUnsureChange={(unsure) => {
                      touched.current = true;
                      setDraft((d) => applyExpensesUnsure(d, unsure));
                      setFieldErrors((e) => ({ ...e, expectedMonthlyExpenses: undefined }));
                    }}
                  />
                  <Field
                    ref={daysRef}
                    label="Operating days per month"
                    hint="Days you are open in a normal month."
                    value={draft.operatingDays}
                    onChangeText={(v) => update("operatingDays", v)}
                    error={fieldErrors.operatingDays}
                    keyboardType="number-pad"
                    returnKeyType="next"
                    submitBehavior="submit"
                    onSubmitEditing={() => thresholdRef.current?.focus()}
                  />

                  {/*
                    ASKED IN PESOS, STORED AS A PERCENT — see lib/largeExpenseThreshold.ts.
                    Optional because it is a setting with a sensible default, not
                    a fact about the business.
                  */}
                  <Field
                    ref={thresholdRef}
                    label="Flag single expenses over (PHP), optional"
                    hint="Bigger expenses get a second look. We suggest an amount."
                    labelInfo={
                      <InfoTip title="What the large-expense flag does" label="About the large-expense flag">
                        <LargeExpenseThresholdGuide />
                      </InfoTip>
                    }
                    value={thresholdDisplayValue(draft)}
                    onChangeText={(v) => update("largeExpenseThresholdPesos", v)}
                    error={fieldErrors.largeExpenseThresholdPesos}
                    keyboardType="decimal-pad"
                    placeholder="0"
                    returnKeyType="done"
                    // Mirrors the button's own `loading` guard: a second submit
                    // while the first is in flight would create two businesses.
                    onSubmitEditing={() => {
                      if (!busy) void create();
                    }}
                  />

                  <TargetPreview draft={draft} />

                  {error ? <ErrorNote>{error}</ErrorNote> : null}

                  <StepFooter>
                    <View style={{ flexDirection: "row", gap: space.sm }}>
                      <Button title="Back" variant="secondary" onPress={() => setStep(1)} disabled={busy} style={{ paddingHorizontal: space.xl }} />
                      <Button title="Create my business" variant="primary" onPress={() => void create()} loading={busy} style={{ flex: 1 }} />
                    </View>
                  </StepFooter>
                </>
              ) : null}

              {step === 3 ? (
                <>
                  {/*
                    THE READINESS SUMMARY, in web's tinted completion panel.

                    THE FIGURES ARE ECHOED BACK, not recomputed: every line is a
                    value the owner typed on step 2, formatted.

                    The approved completion pose, shown once, after the profile is
                    genuinely created — `created` is only true past a successful POST.
                  */}
                  {/* On the card, not the tint: the pose art is opaque on near-white (see MascotState's plate). */}
                  <View style={{ alignItems: "center", marginBottom: space.md }}>
                    <Mascot state="onboardingComplete" size={96} />
                  </View>
                  <View
                    style={{ borderRadius: radius.lg, borderWidth: 1, borderColor: t.brandBorder, backgroundColor: t.brandSurface, padding: space.lg }}
                  >
                    <View style={{ gap: space.sm }}>
                      <ReadyLine label="Business" value={draft.type.trim() || "Type not set"} />
                      <ReadyLine label="Opening balance" value={pesos(draft.availableFunds)} />
                      <ReadyLine
                        label="Starting monthly expense estimate"
                        value={draft.expensesUnsure
                          ? "Not sure yet"
                          : `${pesos(draft.expectedMonthlyExpenses)} over ${draft.operatingDays || "not set"} operating days`}
                      />
                      <ReadyLine
                        label="Large expenses flagged over"
                        value={draft.expensesUnsure ? "Needs a monthly estimate" : pesos(thresholdDisplayValue(draft))}
                      />
                    </View>
                  </View>

                  {/*
                    ONE PRIMARY ACTION, and it is recording a sale: the move an
                    owner makes several times a day, and the one that makes the
                    dashboard show something real fastest.
                  */}
                  <StepFooter>
                    <Button title="Add your first sale" variant="primary" onPress={() => onDone("sale")} />
                    <View style={{ flexDirection: "row", gap: space.sm, marginTop: space.sm }}>
                      <Button title="Add an expense" variant="secondary" onPress={() => onDone("expense")} style={{ flex: 1 }} />
                      <Button title="Scan a receipt" variant="secondary" onPress={() => onDone("scan")} style={{ flex: 1 }} />
                    </View>
                    {/* The CSV importer keeps its place, one level quieter. */}
                    <Button title="Import records from a CSV" variant="ghost" onPress={() => onDone("import")} style={{ marginTop: space.sm }} />
                    <Button title="Not now, take me to Home" variant="ghost" testID="onboarding-finish-home" onPress={() => onDone()} />
                  </StepFooter>
                </>
              ) : null}
            </Animated.View>
          </Card>

          {step === 3 ? (
            <T variant="caption" style={{ textAlign: "center", marginTop: space.md }}>
              Nothing here is required. Everything above is already saved.
            </T>
          ) : (
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, marginTop: space.md }}>
              <Ionicons name="shield-checkmark-outline" size={14} color={t.textMuted} accessibilityElementsHidden importantForAccessibility="no" />
              <T variant="caption" style={{ color: t.textMuted }}>Private to you. No bank connection.</T>
            </View>
          )}
        </ContentScrollView>
      </KeyboardAvoidingView>

      {/*
        Only steps 1 and 2 confirm. By step 3 the business exists and skipping
        costs nothing but an optional import, so a dialog there would protect
        nobody — and one people learn to dismiss is one they will also dismiss
        when it matters.
      */}
      <ConfirmSheet
        visible={confirmingSkip}
        title="Skip setup for now?"
        body="Without starting figures FinSight cannot calculate current funds or a monthly target. Anything you've typed is kept, and you can pick up where you left off from your dashboard."
        confirmLabel="Skip for now"
        cancelLabel="Keep setting up"
        onConfirm={() => void skip()}
        onCancel={() => setConfirmingSkip(false)}
      />
    </Screen>
  );
}
