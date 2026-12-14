import type { RecordOrigin } from "./types";

export function receiptOriginLines(origin: Extract<RecordOrigin, { kind: "receipt_scan" }>) {
  const siblingCategories = new Map(origin.siblings.map((record) => [record.id, record.categoryName]));
  return [
    ...origin.items.map((item) => ({ ...item, key: `item-${item.id}`, mine: true })),
    ...(origin.otherLines ?? []).map((line) => ({
      ...line,
      key: `line-${line.lineNumber}`,
      mine: false,
      addedByOwner: false,
      categoryName: line.recordId === null ? null : siblingCategories.get(line.recordId) ?? null,
    })),
  ].sort((a, b) => a.lineNumber - b.lineNumber);
}
