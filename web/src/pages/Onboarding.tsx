import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Check, FileSpreadsheet } from "lucide-react";
import { useAuth } from "../context/AuthContext";
import { useBusinessProfiles } from "../context/BusinessProfileContext";
import { useConfirm } from "../components/ConfirmDialog";
import { Button } from "../components/Button";
import { StarterCategories } from "../components/StarterCategories";
import { FormError } from "../components/Field";
import { Wordmark } from "../components/Wordmark";
import { BusinessBasicsFields, BusinessOperatingDaysField, DetailRow } from "../components/BusinessFields";
import { getErrorMessage } from "../lib/errors";
import {
  EMPTY_DRAFT,
  businessOwnerName,
  hasErrors,
  toBusinessProfileDetails,
  toNewBusinessProfileInput,
  validateSetupDetails,
  type BusinessFieldErrors,
  type BusinessSetupDraft,
} from "../lib/businessProfileDraft";
import {
  clearOnboarding,
  dismissOnboarding,
  readOnboarding,
  saveOnboardingDraft,
} from "../lib/onboardingDraft";

const STEPS = [
  { title: "Your business", detail: "Business details" },
  { title: "Past records", detail: "Optional CSV import" },
] as const;
const TOTAL_STEPS = STEPS.length;

/**
 * The step list on the left of the card (lg and up).
 *
 * Not clickable: jumping to step 2 before step 1 is valid would produce a
 * profile that cannot be created, and a control that sometimes refuses is
 * worse than no control. The connector below a step fills once it is done.
 */
function StepList({ step }: { step: number }) {
  return (
    <ol>
      {STEPS.map((s, i) => {
        const n = i + 1;
        const done = n < step;
        const current = n === step;
        return (
          <li key={s.title} className="relative flex gap-3.5 pb-7 last:pb-0" aria-current={current ? "step" : undefined}>
            {n < TOTAL_STEPS ? (
              <span aria-hidden className="absolute bottom-1 left-[15px] top-10 w-0.5 overflow-hidden rounded-full bg-paper-200">
                <span
                  className={`block h-full w-full origin-top bg-brand-500 transition-transform duration-500 ease-shell ${
                    done ? "scale-y-100" : "scale-y-0"
                  }`}
                />
              </span>
            ) : null}
            <span
              aria-hidden
              className={`relative flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm font-semibold transition-colors duration-300 ${
                done
                  ? "bg-brand-600 text-white"
                  : current
                    ? "bg-paper text-tone-brand ring-2 ring-brand-500"
                    : "bg-paper text-ink-600 ring-1 ring-paper-300"
              }`}
            >
              {done ? <Check className="h-4 w-4 animate-badge-in" strokeWidth={3} /> : n}
            </span>
            <span className="min-w-0 pt-1">
              <span className={`block text-sm font-semibold ${current || done ? "text-ink-900" : "text-ink-600"}`}>
                {s.title}
                <span className="sr-only">{done ? " (done)" : current ? " (current step)" : ""}</span>
              </span>
              <span className="block text-xs text-ink-600">{s.detail}</span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/** Below lg the step list is hidden, so a count and a filling bar stand in for it. */
function CompactProgress({ step }: { step: number }) {
  return (
    <div className="mb-6 lg:hidden">
      <div className="mb-2 flex items-center justify-between gap-3 text-xs">
        <p className="eyebrow">
          Step {step} of {TOTAL_STEPS}
        </p>
        <p className="truncate text-ink-600">{STEPS[step - 1].title}</p>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-paper-200" role="presentation">
        <div
          className="h-full rounded-full bg-brand-500 transition-[width] duration-500 ease-shell"
          style={{ width: `${(step / TOTAL_STEPS) * 100}%` }}
        />
      </div>
    </div>
  );
}

export function Onboarding() {
  const { profile: user } = useAuth();
  const { profiles, createProfile, loading } = useBusinessProfiles();
  const navigate = useNavigate();
  const confirm = useConfirm();

  const userId = user?.id ?? 0;
  const stored = useMemo(() => (userId ? readOnboarding(userId) : {}), [userId]);

  const [draft, setDraft] = useState<BusinessSetupDraft>(() => ({
    name: stored.draft?.name ?? EMPTY_DRAFT.name,
    type: stored.draft?.type ?? EMPTY_DRAFT.type,
    operatingDays: stored.draft?.operatingDays ?? EMPTY_DRAFT.operatingDays,
  }));
  const [starterCategoryKeys, setStarterCategoryKeys] = useState<string[]>([]);
  const [fieldErrors, setFieldErrors] = useState<BusinessFieldErrors>({});
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [createdProfileId, setCreatedProfileId] = useState<number | null>(null);
  const step = createdProfileId === null ? 1 : 2;
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (loading || createdProfileId !== null) return;
    if (profiles.length > 0) navigate("/dashboard", { replace: true });
  }, [loading, profiles.length, createdProfileId, navigate]);

  // Persisted on every change rather than on step transitions: the interruption
  // this protects against is a closed tab, which gives no chance to save.
  useEffect(() => {
    if (userId && createdProfileId === null) saveOnboardingDraft(userId, draft);
  }, [userId, draft, createdProfileId]);

  useEffect(() => {
    document.title = `Set up FinSight · Step ${step} of ${TOTAL_STEPS}`;
  }, [step]);

  function update(key: keyof BusinessSetupDraft, value: string) {
    if (key === "type" && value.trim() !== draft.type.trim()) setStarterCategoryKeys([]);
    setDraft((d) => ({ ...d, [key]: value }));
    setFieldErrors((e) => (key in e ? { ...e, [key]: undefined } : e));
  }

  async function handleSkip() {
    const ok = await confirm({
      title: "Skip setup for now?",
      body: "You can finish setting up your business later from the dashboard. We’ll keep your draft.",
      confirmLabel: "Skip for now",
      cancelLabel: "Keep setting up",
      tone: "brand",
    });
    if (!ok) return;
    if (userId) dismissOnboarding(userId);
    navigate("/dashboard", { replace: true });
  }

  async function handleCreate() {
    if (submitting) return;
    const errors = validateSetupDetails(draft);
    if (hasErrors(errors)) {
      setFieldErrors(errors);
      requestAnimationFrame(() => formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());
      return;
    }

    setError(null);
    setSubmitting(true);
    try {
      const input = toNewBusinessProfileInput(toBusinessProfileDetails(draft));
      if (starterCategoryKeys.length) input.starterCategoryKeys = starterCategoryKeys;
      const created = await createProfile(input);
      if (userId) clearOnboarding(userId);
      setCreatedProfileId(created.id);
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  const businessName = draft.name.trim();
  const heading =
    step === 1
      ? { title: "Tell us about your business" }
      : {
          title: businessName ? `${businessName} is set up` : "Your business is set up",
          subtitle: "Your dashboard is ready.",
        };

  return (
    <div className="app-canvas min-h-dvh px-4 py-5 sm:px-6 sm:py-8">
      <div className="mx-auto w-full max-w-5xl">
        <header className="mb-5 flex items-center justify-between gap-3 sm:mb-7">
          <div className="flex min-w-0 items-center gap-2.5">
            <img src="/newmascotlogo.png" alt="" aria-hidden className="h-9 w-9 shrink-0 rounded-lg object-contain" />
            <Wordmark className="text-lg text-tone-brand" />
          </div>
          {/*
            A GHOST button on purpose. Skip has to be findable (someone who
            cannot leave a setup screen is trapped), but the quieter of the two
            actions should be the one that abandons the task.
          */}
          {step === 1 ? (
            <Button type="button" variant="ghost" size="sm" onClick={handleSkip} className="shrink-0">
              Skip for now
            </Button>
          ) : null}
        </header>

        <main
          id="main-content"
          className="animate-rise overflow-hidden rounded-2xl border border-paper-200 bg-paper shadow-md lg:grid lg:grid-cols-[minmax(0,19rem)_minmax(0,1fr)]"
        >
          <aside className="hidden flex-col gap-7 border-r border-paper-200 bg-paper-50 p-6 lg:flex">
            <p className="eyebrow">Set up FinSight</p>
            <StepList step={step} />
          </aside>

          <div className="min-w-0 px-4 py-6 sm:px-8 sm:py-8">
            <CompactProgress step={step} />

            {/*
              Keyed by step so React remounts on transition rather than reusing
              the previous step's DOM. That lets autoFocus land on the first
              field of each step, and the slide follows the button pressed.
            */}
            <div key={step} className="animate-step-next">
              {step === 2 ? (
                <div className="mb-6 flex items-center gap-4">
                  <span className="relative flex h-14 w-14 shrink-0 animate-pop-in items-center justify-center text-ink-500">
                    <span aria-hidden className="absolute inset-0 animate-soft-pulse rounded-full ring-4 ring-edge-brand" />
                    <Check aria-hidden className="h-7 w-7" strokeWidth={2.75} />
                  </span>
                  <div className="min-w-0">
                    <h1 className="font-display text-xl font-bold text-ink-900 [overflow-wrap:anywhere] sm:text-2xl">
                      {heading.title}
                    </h1>
                    <p className="mt-1 text-sm text-ink-600">{heading.subtitle}</p>
                  </div>
                </div>
              ) : (
                <div className="mb-6">
                  <h1 className="font-display text-xl font-bold text-ink-900 sm:text-2xl">{heading.title}</h1>
                </div>
              )}

              {step === 1 ? (
                <form
                  ref={formRef}
                  className="space-y-4"
                  noValidate
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleCreate();
                  }}
                >
                  <dl><DetailRow label="Owner">{businessOwnerName(user)}</DetailRow></dl>
                  <fieldset className="grid min-w-0 gap-4 sm:grid-cols-2" disabled={submitting}>
                    <BusinessBasicsFields draft={draft} errors={fieldErrors} update={update} autoFocus={false} brief />
                    <BusinessOperatingDaysField draft={draft} errors={fieldErrors} update={update} />
                    {draft.type.trim() ? (
                      <StarterCategories
                        key={draft.type.trim()}
                        businessType={draft.type.trim()}
                        selected={starterCategoryKeys}
                        onChange={setStarterCategoryKeys}
                        disabled={submitting}
                      />
                    ) : null}
                  </fieldset>

                  {error ? <FormError>{error}</FormError> : null}

                  <div className="flex items-center justify-end gap-3 border-t border-paper-200 pt-5">
                    <Button type="submit" variant="primary" disabled={submitting}>
                      {submitting ? "Saving…" : "Create my business"}
                    </Button>
                  </div>
                </form>
              ) : null}

              {step === 2 ? (
                <div className="space-y-5">
                  {/* The profile already exists here (see the file header), so this
                      is the completion moment even though one optional step remains. */}
                  <div className="flex flex-col items-center gap-5 rounded-2xl border border-paper-200 bg-tint-brand p-5 sm:flex-row sm:items-start">
                    <img
                      src="/mascot/01-onboarding/onboardingcomplete.webp"
                      alt=""
                      aria-hidden
                      width={96}
                      height={96}
                      className="h-24 w-24 shrink-0 animate-bob select-none"
                      draggable={false}
                    />
                    <div className="min-w-0">
                      <p className="flex items-center gap-2 text-sm font-semibold text-ink-900">
                        <FileSpreadsheet aria-hidden className="h-4 w-4 shrink-0 text-ink-500" />
                        Have past records?
                      </p>
                      <p className="mt-1.5 text-sm text-ink-700">
                        Import a CSV so your insights start with real history. You check a preview
                        before anything is saved.
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-col gap-3 border-t border-paper-200 pt-5 sm:flex-row-reverse sm:items-center sm:justify-start">
                    <Button
                      type="button"
                      variant="primary"
                      onClick={() =>
                        // The existing importer, flagged to finish at the dashboard
                        // so the wizard ends where it promised to.
                        navigate("/records/csv-imports/new", { state: { fromOnboarding: true } })
                      }
                    >
                      Import CSV
                    </Button>
                    <Button type="button" variant="secondary" onClick={() => navigate("/dashboard", { replace: true })}>
                      Go to my dashboard
                    </Button>
                  </div>
                </div>
              ) : null}
            </div>
          </div>
        </main>
      </div>
    </div>
  );
}
