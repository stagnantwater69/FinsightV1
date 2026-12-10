import type { RecordItem } from "./types";

export function hasRecordSource(record: Pick<RecordItem, "receiptScanId" | "importBatchId">): boolean {
  return record.receiptScanId != null || record.importBatchId != null;
}
