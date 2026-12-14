import { useEffect, useRef, useState } from "react";
import { isPageSize, PAGE_SIZES, type PageSize } from "../components/Pagination";
import { api } from "./api";
import { getErrorMessage } from "./errors";
import { usePersistentState } from "./hooks";

type HistoryKind = "receipts" | "csv";

type HistoryPage<T> = { items: T[]; totalCount: number };
type HistoryResult<T> = HistoryPage<T> & {
  scope: string;
  page: number;
  pageSize: PageSize;
  revision: number;
  error: string | null;
};

export function useImportHistoryPage<T>(businessProfileId: number, kind: HistoryKind) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = usePersistentState<PageSize>(`finsight.pageSize.importHistory.${kind}`, PAGE_SIZES[0], isPageSize);
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<HistoryResult<T> | null>(null);
  const request = useRef<AbortController | null>(null);
  const scope = `${businessProfileId}:${kind}`;

  useEffect(() => {
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    const offset = (page - 1) * pageSize;
    const url = kind === "receipts" ? "/records/receipts" : "/records/csv-imports/batches";
    const params = kind === "receipts"
      ? { businessProfileId, offset, take: pageSize, status: "all" }
      : { businessProfileId, offset, pageSize };

    async function load() {
      try {
        const { data } = await api.get<HistoryPage<T>>(url, { params, signal });
        if (signal.aborted) return;
        const lastPage = Math.max(1, Math.ceil(data.totalCount / pageSize));
        setResult({ ...data, scope, page, pageSize, revision, error: null });
        if (page > lastPage) setPage(lastPage);
      } catch (error) {
        if (signal.aborted) return;
        setResult((previous) => ({
          scope, page, pageSize, revision,
          items: previous?.scope === scope && previous.page === page && previous.pageSize === pageSize ? previous.items : [],
          totalCount: previous?.scope === scope ? previous.totalCount : 0,
          error: getErrorMessage(error),
        }));
      }
    }

    void load();
    return () => controller.abort();
  }, [businessProfileId, kind, page, pageSize, revision, scope]);

  const scoped = result?.scope === scope ? result : null;
  const current = scoped?.page === page && scoped.pageSize === pageSize ? scoped : null;
  const loading = !current || current.revision !== revision;

  function changePage(next: number) {
    if (next === page) return;
    request.current?.abort();
    setPage(next);
  }

  function changePageSize(size: PageSize) {
    if (size === pageSize) return;
    request.current?.abort();
    setPageSize(size);
    setPage(1);
  }

  function reload(updateItems?: (items: T[]) => T[]) {
    request.current?.abort();
    if (updateItems) {
      setResult((previous) => previous?.scope === scope && previous.page === page && previous.pageSize === pageSize
        ? { ...previous, items: updateItems(previous.items) }
        : previous);
    }
    setRevision((currentRevision) => currentRevision + 1);
  }

  return {
    items: current?.items ?? [],
    totalCount: scoped?.totalCount ?? 0,
    loading,
    error: loading ? null : current.error,
    page,
    pageSize,
    setPage: changePage,
    changePageSize,
    reload,
  };
}
