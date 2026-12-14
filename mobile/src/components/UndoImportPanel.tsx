import { useState } from "react";
import { View } from "react-native";
import { Button, Checkbox, ErrorNote, T } from "./ui";
import { api, errorMessage } from "../lib/api";
import { space } from "../theme/tokens";

interface UndoPreview { records: number; editedRecords: number }
interface UndoResult { deleted: number; kept: number; status: string }

/**
 * Removes the records one CSV import created. Asked inline rather than in a
 * ConfirmSheet because the question carries a checkbox: records the owner
 * edited after importing stay unless they tick it.
 */
export function UndoImportPanel({ batchId, businessProfileId, importTitle, onUndone, label = "Undo this import", title = "Undo this import?", note }: {
  batchId: number;
  businessProfileId: number;
  importTitle?: string;
  onUndone: (result: UndoResult) => void;
  /** History says "Delete import" once the owner confirmed the whole import is a duplicate. */
  label?: string;
  title?: string;
  /** One more sentence in the confirmation, e.g. which import stays. */
  note?: string;
}) {
  const [preview, setPreview] = useState<UndoPreview | null>(null);
  const [includeEdited, setIncludeEdited] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function ask() {
    setError(null);
    setBusy(true);
    try {
      const data = await api.get<UndoPreview>(`/records/csv-imports/batches/${batchId}/undo`);
      if (data.records === 0) setError("This import has no records left to remove.");
      else { setIncludeEdited(false); setPreview(data); }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function undo() {
    setError(null);
    setBusy(true);
    try {
      const result = await api.post<UndoResult>(
        `/records/csv-imports/batches/${batchId}/undo`,
        { includeEdited },
        { cacheScope: { businessProfileId } },
      );
      setPreview(null);
      onUndone(result);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  if (!preview) {
    return (
      <View style={{ gap: space.xs }}>
        <Button
          title={label}
          accessibilityLabel={importTitle ? `${label === "Undo this import" ? "Undo import" : label} ${importTitle}` : undefined}
          variant="secondary"
          loading={busy}
          disabled={busy}
          onPress={() => void ask()}
        />
        {error ? <ErrorNote>{error}</ErrorNote> : null}
      </View>
    );
  }

  const deleting = includeEdited ? preview.records : preview.records - preview.editedRecords;
  return (
    <View style={{ gap: space.sm }}>
      <T variant="label">{title}</T>
      <T variant="caption">
        This deletes {deleting} record{deleting === 1 ? "" : "s"} this import added. The import stays in your history, marked Undone.
      </T>
      {note ? <T variant="caption">{note}</T> : null}
      {preview.editedRecords > 0 ? (
        <Checkbox
          label={`Also delete the ${preview.editedRecords} record${preview.editedRecords === 1 ? "" : "s"} I edited`}
          hint="Edited records are kept unless you tick this."
          checked={includeEdited}
          onChange={setIncludeEdited}
        />
      ) : null}
      {error ? <ErrorNote>{error}</ErrorNote> : null}
      <Button title={label === "Undo this import" ? "Undo import" : label} variant="danger" loading={busy} disabled={busy || deleting === 0} onPress={() => void undo()} />
      <Button title="Cancel" variant="ghost" disabled={busy} onPress={() => setPreview(null)} />
    </View>
  );
}
