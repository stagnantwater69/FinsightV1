import { useRef, useState } from "react";
import { api } from "../lib/api";
import { getErrorMessage } from "../lib/errors";
import { Button } from "./Button";
import { useConfirm } from "./ConfirmDialog";
import { useToast } from "./Toast";

interface UndoPreview { records: number; editedRecords: number; status: string }
interface UndoResult { deleted: number; kept: number; status: string }

/** Its own state, because the confirm dialog renders the body it was given once. */
function IncludeEditedChoice({ count, onChange }: { count: number; onChange: (checked: boolean) => void }) {
  const [checked, setChecked] = useState(false);
  return (
    <label className="mt-3 flex min-h-tap cursor-pointer items-center gap-2.5">
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => { setChecked(event.target.checked); onChange(event.target.checked); }}
        className="h-4 w-4 shrink-0 accent-brand-600"
      />
      <span className="text-sm font-medium text-ink-800">
        Also delete the {count.toLocaleString()} {count === 1 ? "record" : "records"} I edited
      </span>
    </label>
  );
}

/**
 * Removes the records one CSV import created. Records the owner edited after
 * importing stay unless they tick the box; the import stays in history as
 * "Undone".
 */
export function UndoImportButton({ batchId, businessProfileId, onUndone }: {
  batchId: number;
  businessProfileId: number;
  onUndone: () => void;
}) {
  const confirm = useConfirm();
  const toast = useToast();
  const includeEdited = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function undo() {
    setError(null);
    setBusy(true);
    try {
      const { data: preview } = await api.get<UndoPreview>(`/records/csv-imports/batches/${batchId}/undo`);
      if (preview.records === 0) {
        setError("This import has no records left to remove.");
        return;
      }
      includeEdited.current = false;
      const unedited = preview.records - preview.editedRecords;
      const ok = await confirm({
        title: "Undo this import?",
        body: (
          <>
            <p>
              This deletes {(preview.editedRecords > 0 ? unedited : preview.records).toLocaleString()} records this import
              added. The import stays in your history, marked Undone.
            </p>
            {preview.editedRecords > 0 ? (
              <>
                <p className="mt-2">
                  You edited {preview.editedRecords.toLocaleString()} of its records after importing. Those are kept unless
                  you tick below.
                </p>
                <IncludeEditedChoice count={preview.editedRecords} onChange={(checked) => { includeEdited.current = checked; }} />
              </>
            ) : null}
          </>
        ),
        confirmLabel: "Undo import",
        tone: "danger",
      });
      if (!ok) return;
      const { data } = await api.post<UndoResult>(
        `/records/csv-imports/batches/${batchId}/undo`,
        { includeEdited: includeEdited.current },
        { serverStateScope: { businessProfileId } },
      );
      toast(data.kept > 0
        ? `Removed ${data.deleted.toLocaleString()} records. Kept ${data.kept.toLocaleString()} you edited.`
        : `Removed ${data.deleted.toLocaleString()} records from this import.`);
      onUndone();
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <Button type="button" variant="secondary" size="sm" onClick={() => void undo()} disabled={busy}>
        {busy ? "Working…" : "Undo this import"}
      </Button>
      {error ? <p role="alert" className="mt-1 text-xs text-tone-danger">{error}</p> : null}
    </div>
  );
}
