export const IMPORT_HISTORY_PATH = "/records/history";
export const CSV_IMPORT_HISTORY_PATH = `${IMPORT_HISTORY_PATH}?tab=csv`;

export function csvBatchRecordsPath(batchId: number) {
  return `/records?source=CSV_UPLOAD&importBatchId=${batchId}`;
}
