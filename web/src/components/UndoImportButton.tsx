import { Button } from "./Button";
import { useUndoImport, type UndoImportOptions } from "./useUndoImport";

/**
 * Removes the records one CSV import created. Records the owner edited after
 * importing stay unless they tick the box; the import stays in history as
 * "Undone".
 */
export function UndoImportButton(options: UndoImportOptions) {
  const { importTitle, label = "Undo this import" } = options;
  const { undo, busy, error } = useUndoImport(options);
  return (
    <div>
      <Button type="button" variant="secondary" size="sm" onClick={() => void undo()} disabled={busy} aria-label={importTitle && !busy ? `${label}, ${importTitle}` : undefined}>
        {busy ? "Working…" : label}
      </Button>
      {error ? <p role="alert" className="mt-1 text-xs text-tone-danger">{error}</p> : null}
    </div>
  );
}
