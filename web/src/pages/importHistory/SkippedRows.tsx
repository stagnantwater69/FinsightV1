import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { Button } from "../../components/Button";
import { useConfirm } from "../../components/ConfirmDialog";
import { Field, FormError, TextInput } from "../../components/Field";
import { useToast } from "../../components/Toast";
import { api } from "../../lib/api";
import { getErrorMessage } from "../../lib/errors";
import type { SkippedRowReview } from "../../lib/types";

type RowProps = {
  batchId: number;
  businessProfileId: number;
  onResolved: (row: number) => void;
};

export function SkippedRows({ rows, truncated, ...scope }: RowProps & { rows: SkippedRowReview[]; truncated: boolean }) {
  const [editing, setEditing] = useState<number | null>(null);
  return (
    <>
      {rows.length > 0 ? (
        <>
          <p className="text-sm text-ink-700">Edit a row to import it, or delete it from review.</p>
          <ul className="divide-y divide-paper-200 rounded-xl border border-paper-200">
            {rows.map((row) => (
              <SkippedRow key={row.row} {...scope} row={row} expanded={editing === row.row}
                onToggle={() => setEditing((current) => current === row.row ? null : row.row)} />
            ))}
          </ul>
        </>
      ) : null}
      {truncated ? <p className="text-xs text-ink-600">This import saved details for a limited number of skipped rows.</p> : null}
    </>
  );
}

function SkippedRow({ row, batchId, businessProfileId, expanded, onToggle, onResolved }: RowProps & {
  row: SkippedRowReview;
  expanded: boolean;
  onToggle: () => void;
}) {
  const confirm = useConfirm();
  const toast = useToast();
  const [values, setValues] = useState(row.cells);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const endpoint = `/records/csv-imports/batches/${batchId}/skipped-rows/${row.row}`;
  const editorId = `skipped-${batchId}-${row.row}`;
  const set = (field: keyof NonNullable<SkippedRowReview["cells"]>) => (event: { target: { value: string } }) => {
    const value = event.target.value;
    setValues((current) => current ? { ...current, [field]: value } : current);
  };

  async function importRow(event: FormEvent) {
    event.preventDefault();
    if (busy || !values) return;
    setBusy(true);
    setError(null);
    try {
      const { data } = await api.post<{ duplicate: boolean }>(
        `${endpoint}/retry`, { businessProfileId, ...values }, { serverStateScope: { businessProfileId } },
      );
      toast(data.duplicate ? `Imported row ${row.row}. It looks like a duplicate, so it's flagged for review.` : `Imported row ${row.row}`);
      onResolved(row.row);
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function deleteRow() {
    if (busy) return;
    const ok = await confirm({
      title: `Delete row ${row.row} from review?`,
      body: "This row was already skipped during import. Deleting it clears it from the review list.",
      confirmLabel: "Delete row",
      tone: "danger",
    });
    if (!ok) return;
    setBusy(true);
    setError(null);
    try {
      await api.delete(endpoint, { params: { businessProfileId }, serverStateScope: { businessProfileId } });
      toast(`Removed row ${row.row} from review`);
      onResolved(row.row);
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="min-w-0">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 px-3 py-3 sm:px-4">
        <div className="min-w-0 flex-1 basis-48">
          <p className="text-xs font-semibold text-ink-600">Row {row.row}</p>
          {row.cells?.description ? <p className="mt-0.5 break-words text-sm font-semibold text-ink-900">{row.cells.description}</p> : null}
          <p className="mt-0.5 break-words text-sm text-tone-accent">{row.reason}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {values ? (
            <Button type="button" variant="secondary" size="sm" aria-expanded={expanded} aria-controls={editorId}
              aria-label={`${expanded ? "Close editor for" : "Edit"} row ${row.row}`} disabled={busy} onClick={onToggle}>
              {expanded ? "Close editor" : "Edit"}
            </Button>
          ) : null}
          <Button type="button" variant="danger" size="sm" aria-label={`Delete row ${row.row}`} disabled={busy} onClick={() => void deleteRow()}>
            Delete row
          </Button>
        </div>
      </div>
      {!values ? (
        <p className="px-3 pb-3 text-sm text-ink-600 sm:px-4">
          The original file is no longer stored. <Link to="/records/expenses/new" className="link">Add the record by hand</Link>.
        </p>
      ) : null}
      {error ? <div className="px-3 pb-3 sm:px-4"><FormError>{error}</FormError></div> : null}
      <div id={editorId} hidden={!expanded}>
        {expanded && values ? (
          <form className="space-y-4 border-t border-paper-200 bg-paper-50 px-3 py-3 sm:px-4" onSubmit={(event) => void importRow(event)}>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Date" htmlFor={`${editorId}-date`} hint="Use the same date format as the CSV." fillRow>
                <TextInput value={values.date} onChange={set("date")} required maxLength={40} />
              </Field>
              <Field label="Amount" htmlFor={`${editorId}-amount`} hint="Use up to two decimal places." fillRow>
                <TextInput value={values.amount} onChange={set("amount")} required maxLength={40} inputMode="decimal" />
              </Field>
              <Field label="Description" htmlFor={`${editorId}-description`} className="sm:col-span-2">
                <TextInput value={values.description} onChange={set("description")} required maxLength={255} />
              </Field>
              <Field label="Vendor" htmlFor={`${editorId}-vendor`} optional>
                <TextInput value={values.vendor} onChange={set("vendor")} maxLength={150} />
              </Field>
              <Field label="Category" htmlFor={`${editorId}-category`} optional>
                <TextInput value={values.category} onChange={set("category")} maxLength={100} />
              </Field>
            </div>
            <div className="flex justify-end">
              <Button type="submit" variant="brand" size="sm" disabled={busy}>Import row</Button>
            </div>
          </form>
        ) : null}
      </div>
    </li>
  );
}
