import { ContentScrollView } from "../components/ContentScrollView";
/**
 * The three-step business setup a new owner lands in after their first login.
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
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Animated, AppState, BackHandler, Easing, KeyboardAvoidingView, Platform, View } from "react-native";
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
import { StarterCategories } from "../components/StarterCategories";
import { useAuth } from "../context/AuthContext";
import { useBusinessProfiles } from "../context/BusinessProfileContext";
import { errorMessage } from "../lib/api";
import { FIELD_LIMITS } from "../lib/fieldLimits";
import { profileName } from "../lib/text";
import { font, radius, space, typeScale } from "../theme/tokens";
import { useReducedMotion } from "../lib/useReducedMotion";
import { useTheme } from "../context/ThemeContext";
import {
  BUSINESS_TYPES,
  EMPTY_DRAFT,
  hasErrors,
  matchBusinessType,
  toNewBusinessProfileInput,
  validateBasics,
  validateOperatingDays,
  type BusinessDetailsDraft,
  type BusinessFieldErrors,
  type BusinessProfileDraft,
} from "../lib/businessProfileDraft";
import {
  clearOnboarding,
  dismissOnboarding,
  readOnboarding,
  saveOnboardingDraft,
} from "../lib/onboardingDraft";
import type { DashboardScreenProps } from "../navigation/types";
import { openInTab } from "../navigation/openInTab";

/**
 * The steps, named.
 *
 * A bare "Step 2 of 3" says how far along but not what is coming, which is the
 * question an owner deciding whether to carry on is actually asking. The names
 * are also what the rail announces to a screen reader, where a row of bars is
 * nothing at all.
 */
const STEP_NAMES = ["Your business", "Operating days", "You're ready"] as const;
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

/** The divider above a step's buttons, as web's form footer has. */
function StepFooter({ children }: { children: React.ReactNode }) {
  const t = useTheme();
  return <View style={{ borderTopWidth: 1, borderTopColor: t.border, paddingTop: space.lg, marginTop: space.md }}>{children}</View>;
}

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
  const [starterKeys, setStarterKeys] = useState<string[]>([]);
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

  function update(key: keyof BusinessDetailsDraft, value: string) {
    touched.current = true;
    if (key === "type" && value.trim() !== draft.type.trim()) setStarterKeys([]);
    setDraft((d) => ({ ...d, [key]: value }));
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
    const errors = validateOperatingDays(draft);
    if (hasErrors(errors)) return setFieldErrors(errors);

    setError(null);
    creating.current = true;
    setBusy(true);
    try {
      await createProfile(toNewBusinessProfileInput(draft, starterKeys));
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
        ? { title: "When is your business open?", subtitle: "Use a typical month." }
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
                  {user ? (
                    <View style={{ gap: space.xs, marginBottom: space.md }}>
                      <T variant="label">Owner</T>
                      <T>{profileName(user) || user.email}</T>
                    </View>
                  ) : null}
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

                  <StepFooter>
                    <Button title="Continue" variant="primary" onPress={continueFromBasics} />
                  </StepFooter>
                </>
              ) : null}

              {step === 2 ? (
                <>
                  <Field
                    label="Operating days per month"
                    hint="Days you are open in a typical month."
                    value={draft.operatingDays}
                    onChangeText={(value) => update("operatingDays", value)}
                    error={fieldErrors.operatingDays}
                    keyboardType="number-pad"
                    editable={!busy}
                    returnKeyType="done"
                    onSubmitEditing={() => void create()}
                  />
                  <StarterCategories key={draft.type.trim()} type={draft.type} selected={starterKeys} onChange={setStarterKeys} disabled={busy} />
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
                  {/* On the card, not the tint: the pose art is opaque on near-white (see MascotState's plate). */}
                  <View style={{ alignItems: "center", marginBottom: space.md }}>
                    <Mascot state="onboardingComplete" size={96} />
                  </View>
                  <View
                    style={{ borderRadius: radius.lg, borderWidth: 1, borderColor: t.brandBorder, backgroundColor: t.brandSurface, padding: space.lg }}
                  >
                    <View style={{ gap: space.sm }}>
                      {user ? <ReadyLine label="Owner" value={profileName(user) || user.email} /> : null}
                      <ReadyLine label="Business name" value={businessName} />
                      <ReadyLine label="Business type" value={draft.type.trim()} />
                      <ReadyLine label="Operating days per month" value={draft.operatingDays} />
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
        body="You can finish setting up your business from the dashboard. Your answers will be there when you return."
        confirmLabel="Skip for now"
        cancelLabel="Keep setting up"
        onConfirm={() => void skip()}
        onCancel={() => setConfirmingSkip(false)}
      />
    </Screen>
  );
}
