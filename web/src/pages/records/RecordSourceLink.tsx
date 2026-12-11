import { ChevronRight, FileSpreadsheet, ReceiptText } from "lucide-react";
import { generatePath } from "react-router-dom";
import { PrefetchLink } from "../../components/PrefetchLink";
import { RECORD_SOURCE_PATH } from "../../lib/recordSource";
import type { RecordItem } from "../../lib/types";

export function RecordSourceLink({ record, search }: { record: RecordItem; search: string }) {
  const receipt = record.receiptScanId != null;
  const label = receipt ? "Receipt scan" : "CSV upload";
  const Icon = receipt ? ReceiptText : FileSpreadsheet;
  const pathname = generatePath(RECORD_SOURCE_PATH, {
    businessId: String(record.businessProfileId),
    type: record.type,
    id: String(record.id),
  });
  return (
    <PrefetchLink
      to={{ pathname, search }}
      state={{ recordSourceKind: receipt ? "receipt_scan" : "csv_import" }}
      aria-label={`${label} for ${record.description}`}
      className="link-action inline-flex min-h-tap items-center gap-1.5 whitespace-nowrap text-sm"
    >
      <Icon size={16} aria-hidden className="text-ink-600" />
      {label}
      <ChevronRight size={13} aria-hidden />
    </PrefetchLink>
  );
}
