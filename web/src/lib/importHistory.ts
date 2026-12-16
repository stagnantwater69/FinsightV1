export const ACTIVITY_HISTORY_PATH = "/activity-history";
/** Receipt scan history: where "View past scans" goes. */
export const IMPORT_HISTORY_PATH = `${ACTIVITY_HISTORY_PATH}?tab=receipts`;
export const CSV_IMPORT_HISTORY_PATH = `${ACTIVITY_HISTORY_PATH}?tab=csv`;

export function csvBatchRecordsPath(batchId: number) {
  return `/records?source=CSV_UPLOAD&importBatchId=${batchId}`;
}
