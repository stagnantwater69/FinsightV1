import { useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { Pencil, Store, Wallet, type LucideIcon } from "lucide-react";
import type { BusinessProfileInput } from "../lib/types";
import { Button } from "./Button";
import { StarterCategories } from "./StarterCategories";
import { FormError } from "./Field";
import { BusinessBasicsFields, BusinessNumbersFields, DetailRow } from "./BusinessFields";
import { Card } from "./ui";
import {
  EMPTY_DRAFT,
  applyExpensesUnsure,
  applyFieldUpdate,
  draftFromProfile,
  hasErrors,
  toBusinessProfileInput,
  validateDraft,
  type BusinessFieldErrors,
  type BusinessProfileDraft,
  type BusinessTextField,
} from "../lib/businessProfileDraft";

type SettingsSection = "identity" | "figures";

interface Props {
  initialValues?: BusinessProfileInput;
  submitLabel: string;
  onSubmit: (input: BusinessProfileInput) => Promise<void>;
  /**
   * The logo control, rendered inside the identity section.
   *
   * Passed in rather than owned here because uploading needs a profile id, and
   * this form is also used before one exists.
   */
  logo?: ReactNode;
  /** Where "Cancel" goes. Omitted on screens with nowhere to go back to. */
  onCancel?: () => void;
  /** Condensed presentation for the wide modal; full pages retain guidance. */
  compact?: boolean;
  /** Independent financial controls and tools shown after the settings form. */
  settingsAside?: ReactNode;
  onDirtyChange?: (dirty: boolean) => void;
  /** The saved business being edited, so its operating schedule can be checked. */
  profileId?: number;
  profileTimeZone?: string;
}

/**
 * One titled band of the form.
 *
 * WHY THE FORM IS BANDED AT ALL. It asks six questions of two completely
 * different kinds — what the business IS, and what its money looks like — and
 * rendered them as one undifferentiated stack of controls. Nothing said where
 * one subject ended and the next began, so the only way to find a field was to
 * read every label from the top.
 *
 * The two bands are also the two steps of the setup wizard, in the same order
 * and under the same names. An owner who set the business up and comes back to
 * edit it a month later meets the shape they already learned.
 */
function Section({
  title,
  description,
  icon: Icon,
  children,
}: {
  title: string;
  description?: string;
  /** Full-page create form only; the compact modal keeps the plain heading. */
  icon?: LucideIcon;
  children: ReactNode;
}) {
  return (
    <section className="border-t border-paper-200 pt-5 first:border-t-0 first:pt-0">
      {Icon ? (
        // Icon flush with the fields' left edge, not floating in a box beside it.
        <div className="mb-5 flex items-start gap-2.5">
          <Icon aria-hidden className="mt-1 h-5 w-5 shrink-0 text-ink-500" />
          <div className="min-w-0">
            <h2 className="font-display text-lg font-semibold text-ink-900">{title}</h2>
            {description ? <p className="text-sm text-ink-600">{description}</p> : null}
          </div>
        </div>
      ) : (
        <>
          <h2 className="text-sm font-semibold text-ink-900">
            {title}
          </h2>
          {description ? (
            <p className="mt-0.5 mb-4 text-sm text-ink-500">{description}</p>
          ) : (
            <div className="mb-4" />
          )}
        </>
      )}
      <div className="space-y-4">{children}</div>
    </section>
  );
}

/**
 * The single-screen form, used for EDITING an existing business.
 *
 * Creating one goes through the three-step wizard in pages/Onboarding instead,
 * which asks for these same fields a few at a time. Both render the field
 * groups from BusinessFields.tsx, so the questions and their explanations
 * cannot drift apart.
 */
export function BusinessProfileForm({
  initialValues,
  submitLabel,
  onSubmit,
  logo,
  onCancel,
  compact = false,
  settingsAside,
  onDirtyChange,
  profileId,
  profileTimeZone,
}: Props) {
  const [draft, setDraft] = useState<BusinessProfileDraft>(() =>
    initialValues ? draftFromProfile(initialValues) : EMPTY_DRAFT,
  );
  const [baseline, setBaseline] = useState<BusinessProfileDraft>(() =>
    initialValues ? draftFromProfile(initialValues) : EMPTY_DRAFT,
  );
  const [fieldErrors, setFieldErrors] = useState<BusinessFieldErrors>({});
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [starterCategoryKeys, setStarterCategoryKeys] = useState<string[]>([]);
  const [dirty, setDirty] = useState(false);
  const [resetVersion, setResetVersion] = useState(0);
  // Settings only: which card is open for editing; the rest show saved values.
  const [editing, setEditing] = useState<SettingsSection | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const identityEditRef = useRef<HTMLButtonElement>(null);
  const figuresEditRef = useRef<HTMLButtonElement>(null);

  function beginEditing(section: SettingsSection) {
    setEditing(section);
    requestAnimationFrame(() =>
      document.getElementById(section === "identity" ? "name" : "availableFunds")?.focus(),
    );
  }

  function finishEditing() {
    const button = editing === "identity" ? identityEditRef : figuresEditRef;
    setEditing(null);
    requestAnimationFrame(() => button.current?.focus());
  }

  function cancelOnEscape(e: KeyboardEvent) {
    if (e.key !== "Escape" || submitting) return;
    e.preventDefault();
    handleCancel();
  }

  function update(key: BusinessTextField, value: string) {
    if (key === "type" && value.trim() !== draft.type.trim()) setStarterCategoryKeys([]);
    const next = applyFieldUpdate(draft, key, value);
    const nextDirty = !sameDraft(next, baseline);
    setDraft(next);
    setDirty(nextDirty);
    onDirtyChange?.(nextDirty);
    // Clearing on edit rather than revalidating on every keystroke: an error
    // that disappears the moment you start fixing it is encouraging, whereas
    // one that rewrites itself mid-word is noise.
    setFieldErrors((e) => (key in e ? { ...e, [key]: undefined } : e));
  }

  function setExpensesUnsure(unsure: boolean) {
    const next = applyExpensesUnsure(draft, unsure);
    const nextDirty = !sameDraft(next, baseline);
    setDraft(next);
    setDirty(nextDirty);
    onDirtyChange?.(nextDirty);
    setFieldErrors((e) => ({ ...e, expectedMonthlyExpenses: undefined }));
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);

    const errors = validateDraft(draft);
    if (hasErrors(errors)) {
      setFieldErrors(errors);
      requestAnimationFrame(() => {
        formRef.current
          ?.querySelector<HTMLElement>('[aria-invalid="true"]')
          ?.focus();
      });
      return;
    }

    setSubmitting(true);
    try {
      const input = toBusinessProfileInput(draft);
      if (!initialValues && !profileId && starterCategoryKeys.length) input.starterCategoryKeys = starterCategoryKeys;
      await onSubmit(input);
      setBaseline(draft);
      setDirty(false);
      if (editing) finishEditing();
      onDirtyChange?.(false);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Something went wrong. Please try again.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  function handleCancel() {
    setStarterCategoryKeys([]);
    setDraft(baseline);
    setFieldErrors({});
    setError(null);
    setDirty(false);
    setResetVersion((version) => version + 1);
    if (editing) finishEditing();
    onDirtyChange?.(false);
    onCancel?.();
  }

  if (settingsAside) {
    const identityEditing = editing === "identity";
    const figuresEditing = editing === "figures";
    const actions = (
      <div className="mt-6 flex flex-col-reverse gap-3 border-t border-paper-200 pt-5 sm:flex-row sm:items-center sm:justify-end">
        <p className="text-sm text-ink-500 sm:mr-auto" aria-live="polite">
          {dirty ? "Unsaved changes" : ""}
        </p>
        <Button type="button" variant="secondary" disabled={submitting} onClick={handleCancel} className="w-full sm:w-auto sm:min-w-28">
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={submitting || !dirty} className="w-full sm:w-auto sm:min-w-36">
          {submitting ? "Saving…" : submitLabel}
        </Button>
      </div>
    );
    const editButton = (section: SettingsSection, label: string) =>
      editing === section ? null : (
        <Button
          ref={section === "identity" ? identityEditRef : figuresEditRef}
          type="button"
          variant="secondary"
          size="sm"
          // One card at a time, so Save never sends half-finished edits from the other card.
          disabled={editing !== null}
          aria-label={label}
          onClick={() => beginEditing(section)}
        >
          <Pencil size={16} aria-hidden />
          Edit
        </Button>
      );

    return (
      <>
        {/* Two cards, side by side once there is room for both: identity and
            money are edited for different reasons, so they read as separate
            groups. Each shows saved values until its own Edit is pressed, the
            same view-then-edit pattern as My profile. */}
        <div className="grid gap-4 xl:grid-cols-2">
          <Card className="p-5 shadow-none sm:p-7">
            <section aria-labelledby="business-identity-heading">
              <SettingsSectionHeading
                id="business-identity-heading"
                icon={Store}
                title="Business identity"
                description="Name, type, and logo."
                action={editButton("identity", "Edit business identity")}
              />
              {logo ? <div className="mt-6 min-w-0 rounded-xl bg-paper-50 p-4 ring-1 ring-paper-200">{logo}</div> : null}
              {identityEditing ? (
                <form ref={formRef} onSubmit={handleSubmit} onKeyDown={cancelOnEscape} noValidate className="mt-6">
                  <div className="min-w-0 space-y-5">
                    <BusinessBasicsFields
                      key={resetVersion}
                      draft={draft}
                      errors={fieldErrors}
                      update={update}
                      autoFocus={false}
                      settings
                    />
                  </div>
                  {error ? <div className="mt-4"><FormError>{error}</FormError></div> : null}
                  {actions}
                </form>
              ) : (
                <dl className="mt-2">
                  <DetailRow label="Business name">{draft.name}</DetailRow>
                  <DetailRow label="Business type">{draft.type}</DetailRow>
                </dl>
              )}
            </section>
          </Card>

          <Card className="p-5 shadow-none sm:p-7">
            <section aria-labelledby="starting-figures-heading">
              <SettingsSectionHeading
                id="starting-figures-heading"
                icon={Wallet}
                title="Starting figures"
                description="Your balance and monthly estimates."
                action={editButton("figures", "Edit starting figures")}
              />
              {figuresEditing ? (
                <form ref={formRef} onSubmit={handleSubmit} onKeyDown={cancelOnEscape} noValidate className="mt-6 space-y-5">
                  <BusinessNumbersFields
                    draft={draft}
                    errors={fieldErrors}
                    update={update}
                    setExpensesUnsure={setExpensesUnsure}
                    existingProfile={Boolean(initialValues)}
                    scheduleProfileId={profileId}
                    scheduleTimeZone={profileTimeZone}
                    settings
                  />
                  {error ? <FormError>{error}</FormError> : null}
                  {actions}
                </form>
              ) : (
                <div className="mt-2 space-y-5">
                  <BusinessNumbersFields
                    draft={draft}
                    errors={fieldErrors}
                    update={update}
                    scheduleProfileId={profileId}
                    scheduleTimeZone={profileTimeZone}
                    settings
                    readOnly
                  />
                </div>
              )}
            </section>
          </Card>
        </div>

        <div className="mt-8 min-w-0 space-y-6">{settingsAside}</div>
      </>
    );
  }

  return (
    <form
      ref={formRef}
      onSubmit={handleSubmit}
      className={compact ? "space-y-4" : "space-y-6"}
      noValidate
    >
      <Section
        title="About your business"
        icon={compact ? undefined : Store}
        description={compact ? undefined : "Name it and pick the closest fit."}
      >
        {/* The logo belongs with the name and the type: all three are the
            business's identity, and it was previously stranded above the form
            with no heading to say what it was part of. */}
        {logo}
        <BusinessBasicsFields
          draft={draft}
          errors={fieldErrors}
          update={update}
          compact={compact}
          brief={!compact}
        />
        {!initialValues && !profileId && draft.type.trim() ? (
          <StarterCategories
            key={draft.type.trim()}
            businessType={draft.type.trim()}
            selected={starterCategoryKeys}
            onChange={setStarterCategoryKeys}
            disabled={submitting}
          />
        ) : null}
      </Section>

      <Section
        title="Starting figures"
        icon={compact ? undefined : Wallet}
        description={compact ? undefined : "Rough numbers are fine. You can change them later."}
      >
        <BusinessNumbersFields
          draft={draft}
          errors={fieldErrors}
          update={update}
          setExpensesUnsure={setExpensesUnsure}
          compact={compact}
          brief={!compact}
          existingProfile={Boolean(initialValues)}
          scheduleProfileId={profileId}
          scheduleTimeZone={profileTimeZone}
        />
      </Section>

      {error ? <FormError>{error}</FormError> : null}

      {/*
        Actions on their own band, separated from the last field.

        Save used to sit flush under the final input, where it read as that
        field's control rather than the form's. Cancel is new: the only way off
        this screen was the browser's back button, which on a form with unsaved
        edits is the one control nobody wants to guess about.
      */}
      <div className="flex flex-wrap items-center justify-end gap-3 border-t border-paper-200 pt-5">
        {onCancel ? (
          <Button
            type="button"
            variant="secondary"
            onClick={handleCancel}
            disabled={submitting}
          >
            Cancel
          </Button>
        ) : null}
        <Button type="submit" variant="primary" disabled={submitting}>
          {submitting ? "Saving…" : submitLabel}
        </Button>
      </div>
    </form>
  );
}

function sameDraft(a: BusinessProfileDraft, b: BusinessProfileDraft) {
  return (
    a.name === b.name &&
    a.type === b.type &&
    a.availableFunds === b.availableFunds &&
    a.expectedMonthlyExpenses === b.expectedMonthlyExpenses &&
    a.operatingDays === b.operatingDays &&
    a.largeExpenseThresholdPesos === b.largeExpenseThresholdPesos &&
    a.thresholdTouched === b.thresholdTouched &&
    a.expensesUnsure === b.expensesUnsure
  );
}

function SettingsSectionHeading({
  id,
  icon: Icon,
  title,
  description,
  action,
}: {
  id: string;
  icon: LucideIcon;
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex min-w-0 items-start gap-3 border-b border-paper-200 pb-5">
      <span aria-hidden className="flex h-10 w-10 shrink-0 items-center justify-center text-ink-500">
        <Icon className="h-5 w-5" />
      </span>
      <div className="min-w-0 flex-1">
      <h2 id={id} className="font-display text-lg font-semibold text-ink-900">
        {title}
      </h2>
      <p className="mt-0.5 max-w-[70ch] text-sm leading-relaxed text-ink-500">
        {description}
      </p>
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
  );
}
