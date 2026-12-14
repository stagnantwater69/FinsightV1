import { useMemo } from "react";
import type { ImportBatchPage, ImportBatchSummary } from "./types";
import { useCursorCollection } from "./useCursorCollection";
import { useInsight } from "./useInsight";

const IMPORT_BATCHES_PATH = "/records/csv-imports/batches";

export function useImportBatchCollection(businessProfileId: number | undefined, enabled: boolean) {
  const query = { businessProfileId, pageSize: 50 };
  const front = useInsight<ImportBatchPage | ImportBatchSummary[]>(IMPORT_BATCHES_PATH, query, [businessProfileId], {
    enabled: Boolean(businessProfileId) && enabled,
  });
  const page = useMemo(() => Array.isArray(front.data) ? { items: front.data, nextCursor: null } : front.data, [front.data]);
  const collection = useCursorCollection<ImportBatchSummary, string>(
    { data: page, lastUpdatedAt: front.lastUpdatedAt, refreshing: front.refreshing },
    IMPORT_BATCHES_PATH, query, String(businessProfileId), "cursor", (item) => String(item.id),
  );
  return { front, collection };
}
