import type { RecordItem } from "./types";

export type SourceSelection = Pick<RecordItem, "businessProfileId" | "type" | "id">;
export type SourceKind = "receipt_scan" | "csv_import";

export const RECORD_SOURCE_PATH = "/records/source/:businessId/:type/:id";

export function recordSourceKind(state: unknown, type: string | undefined, search: string): SourceKind | undefined {
  if (type === "sales") return "csv_import";
  if (state && typeof state === "object" && "recordSourceKind" in state) {
    const kind = state.recordSourceKind;
    if (kind === "receipt_scan" || kind === "csv_import") return kind;
  }
  const source = new URLSearchParams(search).get("source");
  if (source === "RECEIPT_SCAN") return "receipt_scan";
  if (source === "CSV_UPLOAD") return "csv_import";
  return undefined;
}

export function hasRecordSource(record: Pick<RecordItem, "receiptScanId" | "importBatchId">): boolean {
  return record.receiptScanId != null || record.importBatchId != null;
}
