import { api } from "./api";

/**
 * Tells Activity history that an Undo brought a deleted record back. Best
 * effort: the server checks it against its own delete entry, and if the call
 * fails the history simply keeps showing the record as added.
 */
export function linkRestoredRecord(businessProfileId: number, type: "expense" | "sales", deletedRecordId: number, restoredRecordId: number) {
  return Promise.resolve()
    .then(() => api.post("/activity-history/restores", {
      businessProfileId,
      kind: type === "expense" ? "EXPENSE" : "SALE",
      deletedRecordId,
      restoredRecordId,
    }))
    .then(() => undefined, () => undefined);
}
