import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Modal } from "./Modal";
import { Button } from "./Button";
import { useToast } from "./Toast";
import { useConfirm } from "./ConfirmDialog";
import { Field, FormError, MoneyInput, TextInput } from "./Field";
import { SkeletonFormFields } from "./Skeleton";
import { TransactionDateField, useTransactionDate } from "./TransactionDateField";
import { api } from "../lib/api";
import { getErrorMessage } from "../lib/errors";
import type { RecordItem } from "../lib/types";
import { useManualRecordCreate } from "../lib/useManualRecordCreate";
import { ManualCreateRecovery } from "./ManualCreateRecovery";
import { RecordSourceModal } from "./RecordSourceModal";
import { hasRecordSource } from "../lib/recordSource";
import { firstInvalidField, validateRecordFields } from "../lib/recordFormValidation";

// Compared against the opened/loaded values so an untouched form never asks before closing.
const snapshot = (date: string, description: string, amount: number | "") =>
  JSON.stringify([date, description, amount]);

export interface DuplicateSalesSeed {
  description: string;
  amount: number | "";
}

/**
 * "Add sales" as a popup on the Records page, rather than a navigation to
 * /records/sales/new. Deliberately doesn't reuse AddSalesRecord.tsx's JSX —
 * that page owns a route, a FormPage shell, and a `navigate()` call none of
 * which apply here, and a modal closes + refreshes the list in place instead.
 * The full-page route stays for Quick Add and every other entry point that
 * isn't already looking at this table.
 *
 * Also doubles as Edit (`recordId` set → fetch-and-PATCH) and Duplicate
 * (`duplicateFrom` set → seed a fresh POST, no id or date carried over) — see
 * AddExpenseModal for why the three share one form and one submit path.
 */
export function AddSalesModal({
  businessProfileId,
  open,
  onClose,
  onSaved,
  recordId,
  duplicateFrom,
}: {
  businessProfileId: number;
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
  recordId?: number;
  duplicateFrom?: DuplicateSalesSeed;
}) {
  const toast = useToast();
  const confirm = useConfirm();
  const editing = recordId !== undefined;
  const dateField = useTransactionDate();
  const date = dateField.date;
  const [description, setDescription] = useState("Daily sales");
  const [amount, setAmount] = useState<number | "">("");
  const [amountText, setAmountText] = useState("");
  const [savedRecord, setSavedRecord] = useState<RecordItem | null>(null);
  const [showSource, setShowSource] = useState(false);
  const [loading, setLoading] = useState(false);
  // Edit mode: nothing can be changed or saved until the record has loaded.
  const [loaded, setLoaded] = useState(!editing);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [showErrors, setShowErrors] = useState(false);
  // Bumped on every open, so a request from an earlier open never counts as current.
  const [session, setSession] = useState(0);
  const [submittingScope, setSubmittingScope] = useState<string | null>(null);
  const recovery = useManualRecordCreate(businessProfileId, "sales", open && !editing);
  const savePending = useRef<string | null>(null);
  const confirmedSave = useRef(false);
  const pristine = useRef(snapshot(dateField.today, "Daily sales", ""));
  const closing = useRef(false);
  const amountId = useId();
  const descriptionId = useId();
  const formScope = `${recovery.ownerId}:${businessProfileId}:${open}:${recordId}:${session}`;
  const submitting = submittingScope === formScope;
  const currentScope = useRef(formScope);
  currentScope.current = formScope;
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const frozenBody = recovery.pending?.body ?? recovery.deferredDraft;
  const setTransactionDate = dateField.setDate;
  useEffect(() => {
    if (!frozenBody) return;
    setTransactionDate(frozenBody.date); setDescription(frozenBody.description); setAmount(frozenBody.amount); setAmountText("");
  }, [frozenBody, setTransactionDate]);

  function reset() {
    dateField.setDate(dateField.today);
    setDescription("Daily sales");
    setAmount(""); setAmountText("");
    setSavedRecord(null);
    setShowSource(false);
    setError(null);
    setShowErrors(false);
  }

  // See AddExpenseModal's identical effect — the modal stays mounted across
  // opens (Modal.tsx), so this is what re-seeds it for whichever of the
  // three modes it was opened in.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    confirmedSave.current = false;
    setSession((n) => n + 1);
    reset();
    setLoadError(null);
    setLoaded(!editing);
    pristine.current = snapshot(dateField.today, "Daily sales", "");
    if (editing && recordId !== undefined) {
      setLoading(true);
      api
        .get<RecordItem>(`/records/sales/${recordId}`)
        .then(({ data }) => {
          if (cancelled) return;
          dateField.setDate(data.date.slice(0, 10));
          setDescription(data.description);
          setAmount(data.amount); setAmountText("");
          setSavedRecord(data);
          pristine.current = snapshot(data.date.slice(0, 10), data.description, data.amount);
          setLoaded(true);
        })
        .catch((err) => { if (!cancelled) setLoadError(getErrorMessage(err)); })
        .finally(() => { if (!cancelled) setLoading(false); });
    } else {
      setLoading(false);
      if (duplicateFrom) {
        setDescription(duplicateFrom.description);
        setAmount(duplicateFrom.amount); setAmountText("");
        pristine.current = snapshot(dateField.today, duplicateFrom.description, duplicateFrom.amount);
      }
    }
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, recordId, businessProfileId, loadAttempt]);

  function handleClose() {
    onClose();
    reset();
  }

  async function requestClose() {
    if (submitting || closing.current) return;
    // A recovery body is already stored durably, so closing loses nothing; once it clears, the
    // fields it filled count as changes against the opening values.
    if (!recovery.pending && snapshot(date, description, amount) !== pristine.current) {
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

  const errors = validateRecordFields("sales", { amount, amountText, description, date });
  const shownErrors = showErrors ? errors : {};

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (confirmedSave.current || savePending.current === formScope || recovery.busy || (!editing && recovery.loading) || !loaded) return;
    if (!recovery.pending) {
      const first = firstInvalidField({ ...errors, date: errors.date ?? dateField.error ?? undefined });
      if (first) {
        setShowErrors(true);
        document.getElementById(first === "amount" ? amountId : first === "description" ? descriptionId : dateField.id)?.focus();
        return;
      }
      if (!dateField.check()) return;
    }
    const requestScope = formScope;
    savePending.current = requestScope;
    const isCurrent = () => mounted.current && currentScope.current === requestScope;
    setError(null);
    setSubmittingScope(requestScope);
    try {
      if (editing && recordId !== undefined) {
        await api.patch(
          `/records/sales/${recordId}`,
          { date, description, amount },
          { serverStateScope: { businessProfileId } },
        );
        if (!isCurrent()) return;
        confirmedSave.current = true;
        toast("Changes saved");
      } else {
        const saved = await recovery.save(recovery.pending?.body ?? {
          businessProfileId,
          date,
          description,
          amount: Number(amount),
        });
        if (!saved || !isCurrent()) return;
        confirmedSave.current = true;
        toast("Sale saved");
      }
      reset();
      try { onSaved(); } finally { onClose(); }
    } catch (err) {
      if (!isCurrent()) return;
      if (confirmedSave.current) { setError("Your record is saved. Close this form and refresh Records to see it."); return; }
      if (recovery.pending || !dateField.absorb(err)) {
        if (isCurrent()) setError(getErrorMessage(err));
      }
    } finally {
      // Request-owned: a forced close or reopen must not leave the form stuck on "Saving…".
      if (savePending.current === requestScope) savePending.current = null;
      if (mounted.current) setSubmittingScope((s) => (s === requestScope ? null : s));
    }
  }

  const sourceRecord = open && savedRecord && savedRecord.id === recordId
    && savedRecord.businessProfileId === businessProfileId && hasRecordSource(savedRecord) ? savedRecord : null;

  return (<>
    <Modal open={open} onClose={() => void requestClose()} busy={submitting} title={editing ? "Edit sale" : "Add sale"}>
      {/* noValidate: errors show under each field instead of the browser's tooltip. */}
      <form onSubmit={handleSubmit} className="space-y-4" noValidate>
        {!editing ? <ManualCreateRecovery recovery={recovery} /> : null}
        {loading ? <SkeletonFormFields fields={3} label="Loading sale…" /> : null}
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
        <Field label="Amount" htmlFor={amountId} required error={shownErrors.amount}>
          <MoneyInput
            min={0.01}
            required
            value={amount}
            onChange={(e) => { setAmountText(e.target.value); setAmount(e.target.value === "" ? "" : Number(e.target.value)); }}
          />
        </Field>
        <Field label="Description" htmlFor={descriptionId} required error={shownErrors.description}>
          <TextInput required value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <TransactionDateField field={dateField} error={shownErrors.date} />
        </fieldset>
        {error ? <FormError>{error}</FormError> : null}
        <Button type="submit" variant="primary" fullWidth disabled={confirmedSave.current || submitting || !loaded || recovery.busy || recovery.corrupt || loading || (!editing && recovery.loading) || (!recovery.pending && dateField.invalid)}>
          {submitting ? "Saving…" : editing ? "Save changes" : recovery.pending?.confirmedRecord ? "Finish recovery" : recovery.pending ? "Retry original save" : "Save sale"}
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
