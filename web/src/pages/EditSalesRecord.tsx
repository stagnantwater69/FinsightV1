import { useEffect, useState, type FormEvent } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { api } from "../lib/api";
import { getErrorMessage } from "../lib/errors";
import type { RecordItem } from "../lib/types";
import { Callout, FormPage } from "../components/ui";
import { SkeletonFormFields } from "../components/Skeleton";
import { Button, ButtonLink } from "../components/Button";
import { useToast } from "../components/Toast";
import { Field, FormError, MoneyInput, TextInput } from "../components/Field";
import { TransactionDateField, useTransactionDate } from "../components/TransactionDateField";
import { FIELD_LIMITS } from "../lib/fieldLimits";
import { useBusinessProfiles } from "../context/BusinessProfileContext";
import { AvailableFundsBaselineChoice, useAvailableFundsBaselineChoice } from "../components/AvailableFundsBaselineChoice";
import { firstInvalidField, validateRecordFields } from "../lib/recordFormValidation";

export function EditSalesRecord() {
  const { selected } = useBusinessProfiles();
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const toast = useToast();
  const [record, setRecord] = useState<RecordItem | null>(null);
  const dateField = useTransactionDate("");
  const baselineChoice = useAvailableFundsBaselineChoice(dateField.date);
  const setBaselineFromRecord = baselineChoice.setFromRecord;
  const setLoadedDate = dateField.setDate;
  const [description, setDescription] = useState("");
  const [amount, setAmount] = useState<number | "">("");
  const [amountText, setAmountText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [showErrors, setShowErrors] = useState(false);

  /*
    The read, with both endings handled — see the matching note on EditExpense.
    A deleted record (404) or a lapsed session (403) has to say so; a response
    arriving after unmount, or after Retry has queued a newer request, is
    dropped rather than written into state.
  */
  useEffect(() => {
    let cancelled = false;
    setLoadError(null);
    api
      .get<RecordItem>(`/records/sales/${id}`)
      .then(({ data }) => {
        if (cancelled) return;
        setRecord(data);
        setLoadedDate(data.date.slice(0, 10));
        setDescription(data.description);
        setAmount(data.amount); setAmountText("");
        setBaselineFromRecord(
          data.includedInAvailableFundsBaseline ?? null,
          data.availableFundsDeltaBaselineAt,
        );
      })
      .catch((err) => {
        if (!cancelled) setLoadError(getErrorMessage(err));
      });
    return () => {
      cancelled = true;
    };
  }, [id, attempt, setLoadedDate, setBaselineFromRecord]);

  const errors = validateRecordFields("sales", { amount, amountText, description, date: dateField.date });
  const shownErrors = showErrors ? errors : {};

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const first = firstInvalidField({ ...errors, date: errors.date ?? dateField.error ?? undefined });
    if (first) {
      setShowErrors(true);
      document.getElementById(first === "date" ? dateField.id : first)?.focus();
      return;
    }
    if (!dateField.check() || !baselineChoice.check()) return;
    setError(null);
    setSubmitting(true);
    try {
      await api.patch(
        `/records/sales/${id}`,
        { date: dateField.date, description, amount, ...baselineChoice.requestFields() },
        { serverStateScope: { businessProfileId: selected!.id } },
      );
      toast("Changes saved");
      navigate("/records");
    } catch (err) {
      if (!dateField.absorb(err) && !(await baselineChoice.absorb(err))) setError(getErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  if (loadError) {
    return (
      <FormPage eyebrow="Records" title="Edit sale">
        <Callout tone="warn">
          <b className="font-semibold">Couldn't load this sale.</b> {loadError}
          <div className="mt-2 flex flex-wrap gap-2">
            <Button type="button" variant="secondary" size="sm" onClick={() => setAttempt((n) => n + 1)}>
              Retry
            </Button>
            <ButtonLink to="/records" variant="ghost" size="sm">
              Back to records
            </ButtonLink>
          </div>
        </Callout>
      </FormPage>
    );
  }

  if (!record) {
    return (
      <FormPage eyebrow="Records" title="Edit sale">
        <SkeletonFormFields />
      </FormPage>
    );
  }

  return (
    <FormPage eyebrow="Records" title="Edit sale">
      {/* noValidate: errors show under each field instead of the browser's tooltip. */}
      <form onSubmit={handleSubmit} className="space-y-4" noValidate>
        <Field label="Amount" htmlFor="amount" required error={shownErrors.amount}>
          <MoneyInput
            min={0.01}
            required
            value={amount}
            onChange={(e) => { setAmountText(e.target.value); setAmount(e.target.value === "" ? "" : Number(e.target.value)); }}
          />
        </Field>
        <Field label="Description" htmlFor="description" required error={shownErrors.description}>
          <TextInput required value={description} onChange={(e) => setDescription(e.target.value)}
            maxLength={FIELD_LIMITS.recordDescription}
          />
        </Field>
        <TransactionDateField field={dateField} error={shownErrors.date} />
        <AvailableFundsBaselineChoice choice={baselineChoice} disabled={submitting} />
        {error ? <FormError>{error}</FormError> : null}
        <Button type="submit" variant="primary" fullWidth disabled={submitting || dateField.invalid}>
          {submitting ? "Saving…" : "Save changes"}
        </Button>
      </form>
    </FormPage>
  );
}
