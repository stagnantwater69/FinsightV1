import { useLayoutEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import { getErrorMessage } from "../lib/errors";
import { useConfirm } from "./ConfirmDialog";
import { useToast } from "./Toast";
import { IncludeEditedChoice } from "./IncludeEditedChoice";

interface UndoPreview { records: number; editedRecords: number; status: string }
interface UndoResult { deleted: number; kept: number; status: string }

export type UndoImportOptions = {
  batchId: number;
  businessProfileId: number;
  importTitle?: string;
  onUndone: (result: UndoResult) => void;
  label?: string;
  title?: string;
  /** One more sentence in the confirmation, e.g. which import stays. */
  note?: string;
  /** History can also close out a finished import that saved no records. */
  allowEmpty?: boolean;
};

/** The undo flow without its button, for a caller that starts it from elsewhere (a row menu). */
export function useUndoImport({ batchId, businessProfileId, importTitle, onUndone, label = "Undo this import", title = "Undo this import?", note, allowEmpty = false }: UndoImportOptions) {
  const confirm = useConfirm();
  const toast = useToast();
  const pending = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useLayoutEffect(() => {
    setBusy(false);
    setError(null);
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, [batchId, businessProfileId]);

  async function undo() {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    const { signal } = controller;
    setError(null);
    setBusy(true);
    try {
      const { data: preview } = await api.get<UndoPreview>(`/records/csv-imports/batches/${batchId}/undo`, { signal });
      if (signal.aborted) return;
      if (preview.records === 0 && !allowEmpty) {
        setError("This import has no records left to remove.");
        return;
      }
      let includeEdited = false;
      const unedited = preview.records - preview.editedRecords;
      const ok = await confirm({
        title,
        body: (
          <>
            {importTitle ? <p className="mb-2 break-words font-semibold text-ink-900">{importTitle}</p> : null}
            {preview.records === 0 ? (
              <p>This marks the import as Undone. It has no saved records to remove.</p>
            ) : (
              <p>
                This deletes {unedited.toLocaleString()} records this import added.
                The import will be marked Undone when all its records are removed.
              </p>
            )}
            {note ? <p className="mt-2">{note}</p> : null}
            {preview.editedRecords > 0 ? (
              <>
                <p className="mt-2">
                  You edited {preview.editedRecords.toLocaleString()} of its records after importing. Those are kept unless
                  you tick below.
                </p>
                <IncludeEditedChoice count={preview.editedRecords} onChange={(checked) => { includeEdited = checked; }} />
              </>
            ) : null}
          </>
        ),
        confirmLabel: label === "Undo this import" ? "Undo import" : label,
        tone: "danger",
      }, signal);
      if (!ok || signal.aborted) return;
      const { data } = await api.post<UndoResult>(
        `/records/csv-imports/batches/${batchId}/undo`,
        { includeEdited },
        { serverStateScope: { businessProfileId } },
      );
      toast(data.kept === 0 && data.deleted === 0 ? "Import marked Undone" : data.kept > 0
        ? `Removed ${data.deleted.toLocaleString()} records. Kept ${data.kept.toLocaleString()} you edited.`
        : `Removed ${data.deleted.toLocaleString()} records from this import.`);
      if (!signal.aborted) onUndone(data);
    } catch (err) {
      if (!signal.aborted) setError(getErrorMessage(err));
    } finally {
      if (!signal.aborted) {
        pending.current = null;
        setBusy(false);
      }
    }
  }

  return { undo, busy, error };
}
