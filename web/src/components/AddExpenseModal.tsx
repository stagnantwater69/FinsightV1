import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Modal } from "./Modal";
import { Button } from "./Button";
import { useToast } from "./Toast";
import { useConfirm } from "./ConfirmDialog";
import { Callout } from "./ui";
import { Field, FormError, MoneyInput, TextInput } from "./Field";
import { CategorySelect } from "./CategorySelect";
import { useExpenseCategoryField } from "./useExpenseCategoryField";
import { useAutomaticCategory } from "./useAutomaticCategory";
import { ExpenseCategorySuggestion, FilingRuleRetry } from "./ExpenseCategorySuggestion";
import { Money } from "./Money";
import { SkeletonFormFields } from "./Skeleton";
import { api } from "../lib/api";
import { getErrorMessage, isFutureDateError } from "../lib/errors";
import type { RecordDetail } from "../lib/types";
import { FUTURE_DATE_MESSAGE, futureDateError, todayIso } from "../lib/dates";
import { useBusinessProfiles } from "../context/BusinessProfileContext";
import { useManualRecordCreate } from "../lib/useManualRecordCreate";
import { ManualCreateRecovery } from "./ManualCreateRecovery";
import { RecordSourceModal } from "./RecordSourceModal";
import { hasRecordSource } from "../lib/recordSource";
import { firstInvalidField, validateRecordFields, type RecordFieldErrors } from "../lib/recordFormValidation";

type FieldErrors = RecordFieldErrors;

function validate(values: {
  amountText: string;
  categoryId: number | "";
  date: string;
  description: string;
  amount: number | "";
  today: string;
}): FieldErrors {
  const errors = validateRecordFields("expense", values);
  if (!errors.date) errors.date = futureDateError(values.date, values.today) ?? undefined;
  return errors;
}

// Compared against the opened/loaded values so an untouched form never asks before closing.
const snapshot = (v: { categoryId: number | ""; date: string; description: string; vendor: string; amount: number | "" }) =>
  JSON.stringify([v.categoryId, v.date, v.description, v.vendor, v.amount]);

export interface DuplicateExpenseSeed {
  description: string;
  vendor: string;
  categoryId: number | "";
  amount: number | "";
}

/**
 * "Add expense" as a popup on the Records page — see AddSalesModal for why
 * this doesn't reuse the full-page AddExpense.tsx. That page's first-expense
 * celebration doesn't come along either: a full-screen "you did it" moment
 * doesn't fit inside a modal that's about to close, and it still fires the
 * first time an owner uses the full-page route (Quick Add, Dashboard's empty
 * state) if they never happen to use this popup first.
 *
 * The same modal doubles as Edit and Duplicate: passing `recordId` switches
 * it to fetch-and-PATCH an existing record; passing `duplicateFrom` seeds a
 * fresh (POST) form from another record's fields without carrying its id or
 * date along. Both still go through the one set of fields and one submit
 * path, which is what keeps them behaving identically to Add in every way
 * that isn't the point of the difference.
 */
export function AddExpenseModal({
  businessProfileId,
  open,
  onClose,
  onSaved,
  recordId,
  duplicateFrom,
  automaticSuggestions = true,
  title,
}: {
  businessProfileId: number;
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
  recordId?: number;
  duplicateFrom?: DuplicateExpenseSeed;
  automaticSuggestions?: boolean;
  /** Overrides "Add expense", e.g. the calendar's "Record payment". */
  title?: string;
}) {
  const toast = useToast();
  const confirm = useConfirm();
  const { selected } = useBusinessProfiles();
  const today = () => todayIso(selected?.timezone);
  const editing = recordId !== undefined;
  const [date, setDate] = useState(today());
  const [description, setDescription] = useState("");
  const [vendor, setVendor] = useState("");
  const [amount, setAmount] = useState<number | "">("");
  const [amountText, setAmountText] = useState("");
  const [savedRecord, setSavedRecord] = useState<RecordDetail | null>(null);
  const { categoryId: manualCategoryId, setCategoryId, costField, costPatch } = useExpenseCategoryField(editing ? savedRecord : null);
  const [showSource, setShowSource] = useState(false);
  const [loading, setLoading] = useState(false);
  // Edit mode: nothing can be changed or saved until the record has loaded.
  const [loaded, setLoaded] = useState(!editing);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [error, setError] = useState<string | null>(null);
  // Bumped on every open, so a request from an earlier open never counts as current.
  const [session, setSession] = useState(0);
  const [acceptingCategory, setAcceptingCategory] = useState(false);
  const [submittingScope, setSubmittingScope] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  // The server's refusal of the date, kept until the date is changed.
  const [serverDateError, setServerDateError] = useState<string | null>(null);
  // Errors appear on blur only for fields the owner has already left, so the
  // form doesn't turn red under a cursor that is still on the first input.
  const [touched, setTouched] = useState<Partial<Record<keyof FieldErrors, boolean>>>({});
  const recovery = useManualRecordCreate(businessProfileId, "expense", open && !editing);
  const savePending = useRef<string | null>(null);
  const confirmedSave = useRef(false);
  const blank = () => ({ categoryId: "" as const, date: today(), description: "", vendor: "", amount: "" as const });
  const pristine = useRef(snapshot(blank()));
  const closing = useRef(false);
  const formScope = `${recovery.ownerId}:${businessProfileId}:${open}:${recordId}:${session}`;
  const submitting = submittingScope === formScope;
  const currentScope = useRef(formScope);
  currentScope.current = formScope;
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const frozenBody = recovery.pending?.body ?? recovery.deferredDraft;
  useEffect(() => {
    if (!frozenBody) return;
    setCategoryId(frozenBody.categoryId ?? ""); setDate(frozenBody.date); setDescription(frozenBody.description);
    setVendor(frozenBody.vendor ?? ""); setAmount(frozenBody.amount); setAmountText(""); setFieldErrors({}); setTouched({}); setServerDateError(null);
  }, [frozenBody, setCategoryId]);

  function reset() {
    setCategoryId("");
    setDate(today());
    setDescription("");
    setVendor("");
    setAmount(""); setAmountText("");
    setSavedRecord(null);
    setShowSource(false);
    setError(null);
    setFieldErrors({});
    setServerDateError(null);
    setTouched({});
  }

  // Re-seeds every time the modal opens, from whichever of the three modes
  // (blank Add, edit-existing, duplicate-from) it was opened in — the modal
  // stays mounted the whole time (see Modal.tsx), so nothing else clears a
  // previous open's fields on its own.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    confirmedSave.current = false;
    setSession((n) => n + 1);
    reset();
    setLoadError(null);
    setLoaded(!editing);
    pristine.current = snapshot(blank());
    if (editing && recordId !== undefined) {
      setLoading(true);
      api
        .get<RecordDetail>(`/records/expenses/${recordId}`)
        .then(({ data }) => {
          if (cancelled) return;
          setCategoryId(data.categoryId ?? "");
          setDate(data.date.slice(0, 10));
          setDescription(data.description);
          setVendor(data.vendor ?? "");
          setAmount(data.amount); setAmountText("");
          setSavedRecord(data);
          pristine.current = snapshot({
            categoryId: data.categoryId ?? "", date: data.date.slice(0, 10), description: data.description, vendor: data.vendor ?? "", amount: data.amount,
          });
          setLoaded(true);
        })
        .catch((err) => { if (!cancelled) setLoadError(getErrorMessage(err)); })
        .finally(() => { if (!cancelled) setLoading(false); });
    } else {
      setLoading(false);
      if (duplicateFrom) {
        setCategoryId(duplicateFrom.categoryId);
        setDescription(duplicateFrom.description);
        setVendor(duplicateFrom.vendor);
        setAmount(duplicateFrom.amount); setAmountText("");
        pristine.current = snapshot({ ...duplicateFrom, date: today() });
      }
    }
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, recordId, businessProfileId, loadAttempt]);

  const field = useAutomaticCategory({
    scope: formScope, businessProfileId, description, vendor, manualCategoryId, setCategoryId, submitting,
    enabled: automaticSuggestions && open && !editing && !recovery.loading && (!recovery.frozen || submitting),
  });
  const { categoryId } = field;
  const errors = validate({
    amountText, categoryId: editing ? categoryId : field.validCategoryId, date, description, amount, today: today(),
  });
  // A future date is shown as soon as it is entered, not on blur: the save
  // button is disabled because of it, and a disabled button needs its reason.
  const futureDate = futureDateError(date, today());
  const shownErrors: FieldErrors = {
    category: touched.category || fieldErrors.category ? errors.category : undefined,
    date: futureDate ?? serverDateError ?? (touched.date || fieldErrors.date ? errors.date : undefined),
    description: touched.description || fieldErrors.description ? errors.description : undefined,
    amount: touched.amount || fieldErrors.amount ? errors.amount : undefined,
  };

  function markTouched(key: keyof FieldErrors) {
    setTouched((t) => ({ ...t, [key]: true }));
  }

  function handleClose() {
    onClose();
    reset();
  }

  function finishSave() {
    reset();
    try { onSaved(); } finally { onClose(); }
  }

  async function requestClose() {
    if (submitting || closing.current) return;
    if (field.needsRuleRetry) return finishSave();
    // A recovery body is already stored durably, so closing loses nothing; once it clears, the
    // fields it filled count as changes against the opening values.
    if (!recovery.pending && (costPatch || snapshot({ categoryId, date, description, vendor, amount }) !== pristine.current)) {
      closing.current = true;
      const discard = await confirm({
        title: "Discard changes?",
        body: "What you entered in this form will not be saved.",
        confirmLabel: "Discard",
        cancelLabel: "Keep editing",
      });
      closing.current = false;
      if (!discard) return;
    }
    handleClose();
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    /*
     * This used to `return` silently on an invalid category or amount, so the
     * Save button did nothing at all and said nothing about why. Anything the
     * browser would have caught is now caught here instead, because the native
     * tooltip is unstyled, untranslated, and vanishes on the next keystroke.
     */
    if (acceptingCategory || confirmedSave.current || savePending.current === formScope || recovery.busy || (!editing && recovery.loading) || !loaded) return;
    const firstInvalid = recovery.pending ? undefined : firstInvalidField(errors);
    if (firstInvalid) {
      setFieldErrors(errors);
      setTouched({ category: true, date: true, description: true, amount: true });
      document.getElementById({ amount: amountFieldId, description: descriptionFieldId, category: categoryFieldId, date: dateFieldId }[firstInvalid])?.focus();
      return;
    }
    const requestScope = formScope;
    savePending.current = requestScope;
    const isCurrent = () => mounted.current && currentScope.current === requestScope;
    setFieldErrors({});
    setError(null);
    setSubmittingScope(requestScope);
    try {
      const payload = {
        categoryId,
        date,
        description,
        vendor: vendor || (editing ? null : undefined),
        amount,
      };
      if (editing && recordId !== undefined) {
        await api.patch(`/records/expenses/${recordId}`, { ...payload, ...costPatch }, {
          serverStateScope: { businessProfileId },
        });
        if (!isCurrent()) return;
        confirmedSave.current = true;
        toast("Changes saved");
      } else {
        const saved = await recovery.save(recovery.pending?.body ?? {
          businessProfileId, ...payload, categoryId: Number(categoryId), amount: Number(amount), vendor: vendor || undefined,
        });
        if (!saved || !isCurrent()) return;
        confirmedSave.current = true;
        if (!await field.saveRuleAfterExpense() || !isCurrent()) return;
        toast("Expense saved");
      }
      finishSave();
    } catch (err) {
      if (!isCurrent()) return;
      if (confirmedSave.current) { setError("Your record is saved. Close this form and refresh Records to see it."); return; }
      if (recovery.pending) { setError(getErrorMessage(err)); return; }
      if (isFutureDateError(err)) {
        setServerDateError(FUTURE_DATE_MESSAGE);
        document.getElementById(dateFieldId)?.focus();
      } else {
        setError(getErrorMessage(err));
      }
    } finally {
      // Request-owned: a forced close or reopen must not leave the form stuck on "Saving…".
      if (savePending.current === requestScope) savePending.current = null;
      if (mounted.current) setSubmittingScope((s) => (s === requestScope ? null : s));
    }
  }

  /*
    Whether the amount still matches the receipt it was scanned from.

    Editing the amount on a scanned record is allowed — the owner may well be
    correcting a figure OCR got wrong. But it silently breaks the arithmetic
    the note below points at, so it is worth saying out loud rather than
    leaving the two to disagree on screen. A warning, never a block: the
    record is the owner's, not the scanner's.
  */
  const origin = savedRecord?.origin ?? null;
  const originAmount = savedRecord?.amount ?? 0;
  const scanned = origin?.kind === "receipt_scan" ? origin : null;
  const sourceRecord = open && savedRecord && savedRecord.id === recordId
    && savedRecord.businessProfileId === businessProfileId && hasRecordSource(savedRecord) ? savedRecord : null;
  const amountDrifted =
    scanned !== null && amount !== "" && Math.round(Number(amount) * 100) !== Math.round(originAmount * 100);

  // CategorySelect needs the id handed to it explicitly (it renders its own
  // <select>), and it must be unique per mounted instance — Quick Add mounts
  // a second copy of this form alongside Records' own, and a fixed id made
  // every label point at whichever control came first in the document.
  const categoryFieldId = useId();
  const dateFieldId = useId();
  const amountFieldId = useId();
  const descriptionFieldId = useId();

  if (field.needsRuleRetry) {
    return (
      <Modal open={open} onClose={finishSave} title="Expense saved">
        <FilingRuleRetry retry={field.saveRuleAfterExpense} onDone={finishSave} />
      </Modal>
    );
  }

  return (<>
    <Modal open={open} onClose={() => void requestClose()} busy={submitting} title={title ?? (editing ? "Edit expense" : "Add expense")}>
      {/* noValidate hands validation to the code above; see handleSubmit. */}
      <form onSubmit={handleSubmit} className="space-y-4" noValidate>
        {!editing ? <ManualCreateRecovery recovery={recovery} /> : null}
        {loading ? <SkeletonFormFields fields={4} label="Loading expense…" /> : null}
        {loadError ? (
          <FormError>
            {loadError}
            <div className="mt-2">
              <Button type="button" variant="secondary" size="sm" onClick={() => setLoadAttempt((n) => n + 1)}>
                Try again
              </Button>
            </div>
          </FormError>
        ) : null}
        <fieldset className="min-w-0 space-y-4" disabled={submitting || !loaded || (!editing && (recovery.loading || recovery.frozen))}>
        {sourceRecord ? (
          <Button type="button" variant="secondary" size="sm" onClick={() => setShowSource(true)}>View source</Button>
        ) : null}
        <Field label="Amount" htmlFor={amountFieldId} required error={shownErrors.amount}>
          <MoneyInput
            min={0.01}
            value={amount}
            onChange={(e) => { setAmountText(e.target.value); setAmount(e.target.value === "" ? "" : Number(e.target.value)); }}
            onBlur={() => markTouched("amount")}
          />
        </Field>
        <Field label="Description" htmlFor={descriptionFieldId} required error={shownErrors.description}>
          <TextInput
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            onBlur={() => markTouched("description")}
            placeholder="e.g. Rice sacks"
          />
        </Field>
        <Field label="Vendor" optional>
          <TextInput value={vendor} onChange={(e) => setVendor(e.target.value)} />
        </Field>
        <Field label="Category" htmlFor={categoryFieldId} required error={shownErrors.category}>
          <CategorySelect
            key={formScope}
            id={categoryFieldId}
            value={categoryId}
            available={field.categories}
            onChange={editing ? setCategoryId : field.choose}
            onClear={editing || !automaticSuggestions ? undefined : () => field.choose("")}
            onCatalogChange={setAcceptingCategory}
            suggestedIds={field.choices.map((choice) => choice.id)}
            onFocus={field.onPickerFocus}
            onBlur={() => { field.onPickerBlur(); markTouched("category"); }}
          >
            {automaticSuggestions && open && !editing && !recovery.frozen ? (
              <ExpenseCategorySuggestion
                key={field.key} categoryFieldId={categoryFieldId} businessProfileId={businessProfileId} field={field}
                onApply={field.choose} onAcceptingChange={setAcceptingCategory}
              />
            ) : null}
          </CategorySelect>
        </Field>
        {costField}
        <Field label="Date" htmlFor={dateFieldId} required error={shownErrors.date}>
          <TextInput
            type="date"
            value={date}
            max={today()}
            onChange={(e) => {
              setDate(e.target.value);
              setServerDateError(null);
            }}
            onBlur={() => markTouched("date")}
          />
        </Field>
        {/*
          A condensed stand-in for the full-page RecordOriginPanel — this
          modal has no room for the item table or the receipt photo, but
          losing all trace that the record came off a scan would leave the
          owner guessing why the amount looks oddly specific. The full
          breakdown is one click away on the record's own edit page.
        */}
        {scanned ? (
          <Callout tone="info">
            From a scanned receipt, scanned {new Date(scanned.scannedAt).toLocaleDateString()}
            {scanned.extractedVendor ? ` · ${scanned.extractedVendor}` : ""}
            {scanned.items.length > 0 ? ` · ${scanned.items.length} item${scanned.items.length === 1 ? "" : "s"}` : ""}.{" "}
            <a
              href={`/records/expenses/${recordId}/edit`}
              className="tap-inline font-medium underline-offset-2 hover:underline"
            >
              View the full breakdown
            </a>
          </Callout>
        ) : origin?.kind === "csv_import" ? (
          <Callout tone="info">
            From a CSV import, {origin.title}, imported {new Date(origin.uploadDate).toLocaleDateString()}.{" "}
            <a
              href={`/records/expenses/${recordId}/edit`}
              className="tap-inline font-medium underline-offset-2 hover:underline"
            >
              See the file rows
            </a>
          </Callout>
        ) : null}
        {amountDrifted ? (
          <Callout tone="warn">
            This no longer matches the receipt breakdown, which comes to{" "}
            <Money value={originAmount} decimals />. Saving is fine — the breakdown will just no longer
            add up to the record.
          </Callout>
        ) : null}
        </fieldset>
        {error ? <FormError>{error}</FormError> : null}
        <Button type="submit" variant="primary" fullWidth disabled={acceptingCategory || confirmedSave.current || submitting || !loaded || recovery.busy || recovery.corrupt || loading || (!editing && recovery.loading) || (!recovery.pending && futureDate !== null)}>
          {submitting ? "Saving…" : editing ? "Save changes" : recovery.pending?.confirmedRecord ? "Finish recovery" : recovery.pending ? "Retry original save" : "Save expense"}
        </Button>
        <Button type="button" variant="ghost" fullWidth onClick={() => void requestClose()} disabled={submitting}>
          Cancel
        </Button>
      </form>
    </Modal>
    {sourceRecord ? (
      <RecordSourceModal record={showSource ? sourceRecord : null} onClose={() => setShowSource(false)} />
    ) : null}
  </>);
}
