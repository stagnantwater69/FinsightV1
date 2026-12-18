import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useBusinessProfiles } from "../context/BusinessProfileContext";
import { CategorySelect } from "../components/CategorySelect";
import { useAutomaticCategory } from "../components/useAutomaticCategory";
import { ExpenseCategorySuggestion, FilingRuleRetry } from "../components/ExpenseCategorySuggestion";
import { Celebration } from "../components/Confirmation";
import { hasCelebratedFirstRecord, markFirstRecordCelebrated } from "../components/Confirmation";
import { Button, ButtonLink } from "../components/Button";
import { useToast } from "../components/Toast";
import { Field, FormError, MoneyInput, TextInput } from "../components/Field";
import { Money } from "../components/Money";
import { api } from "../lib/api";
import { getErrorMessage } from "../lib/errors";
import type { RecordItem } from "../lib/types";
import { FormPage } from "../components/ui";
import { FIELD_LIMITS } from "../lib/fieldLimits";
import { NoBusinessProfile } from "../components/NoBusinessProfile";
import { TransactionDateField, useTransactionDate } from "../components/TransactionDateField";
import { useAuth } from "../context/AuthContext";
import { useManualRecordCreate } from "../lib/useManualRecordCreate";
import { ManualCreateRecovery } from "../components/ManualCreateRecovery";
import { firstInvalidField, validateRecordFields } from "../lib/recordFormValidation";

interface DuplicateExpenseState {
  description: string;
  vendor: string;
  categoryId?: number;
  amount: number;
}

export function AddExpense() {
  const { selected } = useBusinessProfiles();
  const { profile } = useAuth();
  return <AddExpenseForm key={`${profile?.id}:${selected?.id}`} />;
}

function AddExpenseForm() {
  const { selected } = useBusinessProfiles();
  const navigate = useNavigate();
  const toast = useToast();
  // Prefilled by the "Duplicate" action on Records. The date starts at today
  // rather than being copied, since a duplicate is almost always "the same
  // thing, today".
  const duplicateFrom = (useLocation().state as { duplicateFrom?: DuplicateExpenseState } | null)?.duplicateFrom;
  const [manualCategoryId, setCategoryId] = useState<number | "">(duplicateFrom?.categoryId ?? "");
  const dateField = useTransactionDate();
  const [description, setDescription] = useState(duplicateFrom?.description ?? "");
  const [vendor, setVendor] = useState(duplicateFrom?.vendor ?? "");
  const [amount, setAmount] = useState<number | "">(duplicateFrom?.amount ?? "");
  const [amountText, setAmountText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [acceptingCategory, setAcceptingCategory] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  // Peak-End: the first expense a business ever records is the moment the
  // product becomes true for this owner. It earns a real confirmation screen
  // rather than a silent redirect back to an empty list.
  const [firstRecord, setFirstRecord] = useState<RecordItem | null>(null);
  const savePending = useRef(false);
  const confirmedSave = useRef(false);
  const recovery = useManualRecordCreate(selected?.id, "expense");
  const formScope = `${recovery.ownerId}:${selected?.id}`;
  const currentScope = useRef(formScope);
  currentScope.current = formScope;
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const frozenBody = recovery.pending?.body ?? recovery.deferredDraft;
  const setTransactionDate = dateField.setDate;
  useEffect(() => {
    if (!frozenBody) return;
    setCategoryId(frozenBody.categoryId ?? "");
    setTransactionDate(frozenBody.date);
    setDescription(frozenBody.description); setVendor(frozenBody.vendor ?? ""); setAmount(frozenBody.amount); setAmountText("");
  }, [frozenBody, setTransactionDate]);

  const field = useAutomaticCategory({
    scope: formScope, businessProfileId: selected?.id, description, vendor, manualCategoryId, setCategoryId, submitting,
    enabled: !firstRecord && !recovery.loading && (!recovery.frozen || submitting),
  });
  const { categoryId } = field;

  if (!selected) return <NoBusinessProfile />;

  const errors = validateRecordFields("expense", { amount, amountText, description, categoryId: field.validCategoryId, date: dateField.date });
  const shownErrors = showErrors ? errors : {};

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (acceptingCategory || confirmedSave.current || savePending.current || recovery.busy || recovery.loading) return;
    if (!recovery.pending) {
      const first = firstInvalidField({ ...errors, date: errors.date ?? dateField.error ?? undefined });
      if (first) {
        setShowErrors(true);
        document.getElementById(first === "date" ? dateField.id : first)?.focus();
        return;
      }
      if (!dateField.check()) return;
    }
    const requestScope = formScope;
    const isCurrent = () => mounted.current && currentScope.current === requestScope;
    savePending.current = true;
    setError(null);
    setSubmitting(true);
    try {
      const data = await recovery.save(recovery.pending?.body ?? {
        businessProfileId: selected!.id,
        categoryId: Number(categoryId),
        date: dateField.date,
        description,
        vendor: vendor || undefined,
        amount: Number(amount),
      });
      if (!data || !isCurrent()) return;
      confirmedSave.current = true;
      if (!await field.saveRuleAfterExpense() || !isCurrent()) return;

      // Only celebrate if this business has never done it before.
      //
      // The localStorage check runs FIRST because it is free and it is false
      // for every save after the first. Previously the /records/search call
      // came first, so every single save fetched the business's entire expense
      // history purely to answer a boolean that had already been decided.
      let isFirst = false;
      try {
        if (!hasCelebratedFirstRecord(selected!.id)) {
          const existing = await api.get<{ items: RecordItem[]; nextCursor: string | null }>("/records/search", {
            params: { businessProfileId: selected!.id, type: "expense", limit: 2 },
          });
          isFirst = existing.data.items.length <= 1;
        }
      } catch { /* An optional celebration lookup cannot change a confirmed save. */ }
      if (!isCurrent()) return;

      if (isFirst) {
        try { markFirstRecordCelebrated(selected!.id); } catch { /* Saving the milestone is optional. */ }
        setFirstRecord(data);
        return;
      }
      toast("Expense saved");
      navigate("/records");
    } catch (err) {
      if (!isCurrent()) return;
      if (confirmedSave.current) { setError("Your expense is saved. Open Records to see it."); return; }
      if (recovery.pending || !dateField.absorb(err)) {
        if (isCurrent()) setError(getErrorMessage(err));
      }
    } finally {
      savePending.current = false;
      if (isCurrent()) setSubmitting(false);
    }
  }

  if (field.needsRuleRetry) {
    return (
      <FormPage eyebrow="Records" title="Expense saved">
        <FilingRuleRetry retry={field.saveRuleAfterExpense} onDone={() => navigate("/records")} />
      </FormPage>
    );
  }

  if (firstRecord) {
    return (
      <div className="mx-auto w-full max-w-md">
        <Celebration
          title="That's your first expense recorded"
          action={
            <>
              <ButtonLink to="/dashboard" variant="primary">
                See your dashboard
              </ButtonLink>
              <Button type="button" variant="secondary" onClick={() => {
                confirmedSave.current = false; setFirstRecord(null); setShowErrors(false); setCategoryId(""); setDescription("");
                setVendor(""); setAmount(""); setAmountText(""); setError(null); dateField.setDate(dateField.today);
              }}>
                Add another
              </Button>
            </>
          }
        >
          <span className="block">
            <strong className="text-ink-800">{firstRecord.description}</strong> —{" "}
            <Money value={firstRecord.amount} />
          </span>

        </Celebration>
        <p className="mt-4 text-center text-sm">
          <Link to="/records" className="tap-inline link-action">
            Back to all records
          </Link>
        </p>
      </div>
    );
  }

  return (
    <FormPage eyebrow="Records" title="Add expense">
      {/* noValidate: errors show under each field instead of the browser's tooltip. */}
      <form onSubmit={handleSubmit} className="space-y-4" noValidate>
        <ManualCreateRecovery recovery={recovery} />
        <fieldset className="min-w-0 space-y-4" disabled={submitting || recovery.loading || recovery.frozen}>
        <Field label="Amount" htmlFor="amount" required error={shownErrors.amount}>
          <MoneyInput
            min={0.01}
            required
            value={amount}
            onChange={(e) => { setAmountText(e.target.value); setAmount(e.target.value === "" ? "" : Number(e.target.value)); }}
          />
        </Field>
        <Field label="Description" htmlFor="description" required error={shownErrors.description}>
          <TextInput
            required
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="e.g. Rice sacks"
            maxLength={FIELD_LIMITS.recordDescription}
          />
        </Field>
        <Field label="Vendor" htmlFor="vendor" optional>
          <TextInput value={vendor} onChange={(e) => setVendor(e.target.value)}
            maxLength={FIELD_LIMITS.vendor}
          />
        </Field>
        <Field label="Category" htmlFor="category" required error={shownErrors.category}>
          <CategorySelect
            id="category" value={categoryId} onChange={field.choose} onClear={() => field.choose("")}
            available={field.categories} onCatalogChange={setAcceptingCategory}
            suggestedIds={field.choices.map((choice) => choice.id)}
            onFocus={field.onPickerFocus} onBlur={field.onPickerBlur}
          >
            <ExpenseCategorySuggestion
              key={field.key} categoryFieldId="category" businessProfileId={selected.id} field={field}
              onApply={field.choose} onAcceptingChange={setAcceptingCategory}
            />
          </CategorySelect>
        </Field>
        <TransactionDateField field={dateField} error={shownErrors.date} />
        </fieldset>
        {error ? <FormError>{error}</FormError> : null}
        <Button type="submit" variant="primary" fullWidth disabled={acceptingCategory || confirmedSave.current || submitting || recovery.busy || recovery.loading || recovery.corrupt || (!recovery.pending && dateField.invalid)}>
          {submitting ? "Saving…" : recovery.pending?.confirmedRecord ? "Finish recovery" : recovery.pending ? "Retry original save" : "Save expense"}
        </Button>
      </form>
    </FormPage>
  );
}
