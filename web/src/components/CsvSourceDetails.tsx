import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowDownUp, ArrowUp, Download, FileSpreadsheet, LocateFixed } from "lucide-react";
import { api } from "../lib/api";
import { dateRangeError, formatCalendarDate, INVALID_DATE_MESSAGE } from "../lib/dates";
import { getErrorMessage } from "../lib/errors";
import type { SourceSelection } from "../lib/recordSource";
import type { RecordItem, RecordSort, RecordSourceDetails } from "../lib/types";
import { AutoLoadMore } from "./AutoLoadMore";
import { Button } from "./Button";
import { SelectInput, TextInput } from "./Field";
import { Money } from "./Money";
import { SourceRowsSkeleton } from "./RecordSourceSkeleton";
import { Callout, Tag } from "./ui";

const PAGE_SIZE = 50;
const emptyFilters = { categoryId: "", type: "all", dateFrom: "", dateTo: "" };
const labelClass = "mb-1 block text-xs font-medium text-ink-600";
const scrollMarkerClass = "flex justify-center empty:h-px";
const sortOptions: Record<RecordSort, string> = {
  date_desc: "Newest date first",
  date_asc: "Oldest date first",
  amount_desc: "Highest amount first",
  amount_asc: "Lowest amount first",
};

type CsvSummary = NonNullable<RecordSourceDetails["csvSummary"]>;
type RecordsPage = { items: RecordItem[]; totalCount: number };
type LoadedRows = RecordsPage & { offset: number };
type ScrollDirection = "previous" | "next";

export function CsvSourceDetails({ record, source, summary }: { record: SourceSelection; source: RecordSourceDetails; summary: CsvSummary }) {
  const { businessProfileId, id, type } = record;
  const fieldId = useId();
  const fromDateRef = useRef<HTMLInputElement>(null);
  const tableRef = useRef<HTMLDivElement>(null);
  const selectedRef = useRef<HTMLTableRowElement>(null);
  const jumpRequest = useRef<AbortController | null>(null);
  const scrollRequest = useRef<AbortController | null>(null);
  const scrollAnchor = useRef<{ row: HTMLTableRowElement; top: number } | null>(null);
  const selectedAction = useRef<"reveal" | "focus" | null>("reveal");
  const [filters, setFilters] = useState(emptyFilters);
  const [sort, setSort] = useState<RecordSort>("date_desc");
  const [startOffset, setStartOffset] = useState(() => batchOffset(source.selectedPosition ?? 0));
  const [retry, setRetry] = useState(0);
  const [scrollLoading, setScrollLoading] = useState<ScrollDirection | null>(null);
  const [scrollErrors, setScrollErrors] = useState<Partial<Record<ScrollDirection, string>>>({});
  const [jumping, setJumping] = useState(false);
  const [jumpError, setJumpError] = useState<string | null>(null);
  const [jumpStatus, setJumpStatus] = useState("");
  const dateError = dateRangeError(filters.dateFrom, filters.dateTo);
  const invalidDates = Boolean(dateError);
  const hasFilters = Boolean(filters.categoryId || filters.dateFrom || filters.dateTo || filters.type !== "all");
  const { categoryId, type: filterType, dateFrom, dateTo } = filters;
  const request = useMemo(() => ({
    params: {
      businessProfileId,
      source: "CSV_UPLOAD",
      importBatchId: source.sourceId,
      categoryId: categoryId || undefined,
      type: filterType,
      dateFrom: dateFrom || undefined,
      dateTo: dateTo || undefined,
      sort,
      limit: PAGE_SIZE,
      offset: startOffset,
      includeTotal: "true",
    },
    retry,
  }), [businessProfileId, source.sourceId, categoryId, filterType, dateFrom, dateTo, sort, startOffset, retry]);
  const [result, setResult] = useState<{ request: typeof request; data?: LoadedRows; error?: string } | null>(null);
  const current = !invalidDates && result?.request === request ? result : null;
  const loading = !invalidDates && !current;
  const rows = current?.data;
  const categories = useMemo(() => new Map(summary.categories.map(({ id, name }) => [id, name])), [summary.categories]);
  const dateRange = summary.firstDate && summary.lastDate
    ? [summary.firstDate, ...(summary.firstDate !== summary.lastDate ? [summary.lastDate] : [])].map(formatCalendarDate).join(" to ")
    : null;

  useEffect(() => {
    if (invalidDates) return;
    if (tableRef.current) tableRef.current.scrollTop = 0;
    const controller = new AbortController();
    api.get<RecordsPage>("/records/search", { signal: controller.signal, params: request.params }).then(({ data }) => {
      if (controller.signal.aborted) return;
      const lastOffset = batchOffset(Math.max(0, data.totalCount - 1));
      if (startOffset > lastOffset) setStartOffset(lastOffset);
      else setResult({ request, data: { ...data, offset: startOffset } });
    }, (error: unknown) => {
      if (!controller.signal.aborted) setResult({ request, error: getErrorMessage(error) });
    });
    return () => controller.abort();
  }, [invalidDates, request, startOffset]);

  useEffect(() => () => {
    jumpRequest.current?.abort();
    scrollRequest.current?.abort();
  }, []);

  useLayoutEffect(() => {
    const anchor = scrollAnchor.current;
    const table = tableRef.current;
    if (anchor && table) {
      table.scrollTop += anchor.row.getBoundingClientRect().top - anchor.top;
      scrollAnchor.current = null;
    }
  }, [rows]);

  useEffect(() => {
    const action = selectedAction.current;
    if (!current?.data || !action) return;
    selectedAction.current = null;
    const row = selectedRef.current;
    const table = tableRef.current;
    if (!row || !table) return;
    if (action === "focus") {
      focusSelectedRow(row);
    } else if (row.getBoundingClientRect().bottom > table.getBoundingClientRect().bottom) {
      table.scrollTop += row.getBoundingClientRect().top - table.getBoundingClientRect().top - table.clientHeight / 2;
    }
  }, [current]);

  function cancelJump() {
    jumpRequest.current?.abort();
    jumpRequest.current = null;
    selectedAction.current = null;
    setJumping(false);
    setJumpError(null);
    setJumpStatus("");
  }

  function changeFilters(next: typeof filters) {
    cancelJump();
    resetScrollLoad();
    setFilters(next);
    setStartOffset(0);
  }

  function changeSort(next: RecordSort) {
    cancelJump();
    resetScrollLoad();
    setSort(next);
    setStartOffset(0);
  }

  function resetScrollLoad() {
    scrollRequest.current?.abort();
    scrollRequest.current = null;
    scrollAnchor.current = null;
    setScrollLoading(null);
    setScrollErrors({});
  }

  async function loadMore(direction: ScrollDirection) {
    if (!rows || !rows.items.length || scrollRequest.current) return;
    const previous = direction === "previous";
    const offset = previous ? Math.max(0, rows.offset - PAGE_SIZE) : rows.offset + rows.items.length;
    if (previous ? rows.offset === 0 : offset >= rows.totalCount) return;

    const controller = new AbortController();
    scrollRequest.current = controller;
    setScrollLoading(direction);
    setScrollErrors((errors) => ({ ...errors, [direction]: undefined }));
    try {
      const { data } = await api.get<RecordsPage>("/records/search", {
        signal: controller.signal,
        params: { ...request.params, offset },
      });
      if (controller.signal.aborted) return;
      const anchorRow = tableRef.current?.querySelector<HTMLTableRowElement>("tbody tr");
      if (previous && anchorRow) scrollAnchor.current = { row: anchorRow, top: anchorRow.getBoundingClientRect().top };
      setResult({ request, data: {
        offset: previous ? offset : rows.offset,
        totalCount: data.totalCount,
        items: previous ? [...data.items, ...rows.items] : [...rows.items, ...data.items],
      } });
    } catch (error) {
      if (!controller.signal.aborted) setScrollErrors((errors) => ({ ...errors, [direction]: getErrorMessage(error) }));
    } finally {
      if (!controller.signal.aborted) {
        scrollRequest.current = null;
        setScrollLoading(null);
      }
    }
  }

  async function jumpToSelected() {
    if (selectedRef.current) {
      focusSelectedRow(selectedRef.current);
      return;
    }
    const controller = new AbortController();
    jumpRequest.current = controller;
    setJumping(true);
    setJumpError(null);
    try {
      const { data } = await api.get<RecordSourceDetails>("/records/source", {
        signal: controller.signal,
        params: { businessProfileId, recordId: id, recordType: type, csvReview: "true", csvSort: sort },
      });
      if (controller.signal.aborted) return;
      if (data.selectedPosition === undefined) throw new Error("The selected record is unavailable.");
      resetScrollLoad();
      selectedAction.current = "focus";
      setFilters(emptyFilters);
      setStartOffset(batchOffset(data.selectedPosition));
      setRetry((count) => count + 1);
      if (hasFilters) setJumpStatus("Filters cleared to show the selected record.");
    } catch (error) {
      if (!controller.signal.aborted) setJumpError(getErrorMessage(error));
    } finally {
      if (!controller.signal.aborted) {
        jumpRequest.current = null;
        setJumping(false);
      }
    }
  }

  return (
    <div className="min-w-0 space-y-5 rounded-2xl border border-paper-200 bg-paper p-4 motion-safe:animate-fade-up sm:p-6">
      <header className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2 border-b border-paper-200 pb-4">
        <div className="min-w-0">
          <p className="flex items-center gap-2 text-sm font-medium text-ink-600"><FileSpreadsheet size={17} aria-hidden /> CSV upload</p>
          <h2 className="mt-1 text-xl font-bold text-ink-900 [overflow-wrap:anywhere]">{source.title}</h2>
          <p className="mt-1 text-sm text-ink-600">
            <span className="figure font-semibold text-ink-800">{summary.totalRows.toLocaleString()}</span>{" "}
            {summary.totalRows === 1 ? "imported row" : "imported rows"}{dateRange ? <> <span aria-hidden>·</span> {dateRange}</> : null}
          </p>
        </div>
        {source.files[0] ? (
          <a href={source.files[0].url} download className="link inline-flex min-h-tap items-center gap-2 text-sm">
            <Download size={16} aria-hidden /> Download original CSV
          </a>
        ) : <p className="text-sm text-ink-600">The original file is unavailable.</p>}
      </header>

      <section aria-labelledby={`${fieldId}-heading`} className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-x-4">
          <h3 id={`${fieldId}-heading`} className="text-lg font-semibold text-ink-900">Imported rows</h3>
          <div className="flex items-center gap-2">
            {rows && rows.totalCount > 0 ? (
              <p className="text-sm text-ink-600" aria-live="polite">
                <span className="figure">{rows.totalCount.toLocaleString()}</span> {rows.totalCount === 1 ? "matching row" : "matching rows"}
              </p>
            ) : null}
            <Button type="button" variant="ghost" size="sm" aria-label="Show selected record" title="Show selected record" onClick={() => void jumpToSelected()} disabled={jumping}>
              <LocateFixed size={17} aria-hidden />
            </Button>
          </div>
        </div>
        {jumpError ? <p role="alert" className="text-sm text-tone-danger">{jumpError}</p> : null}

        <div className="grid grid-cols-2 gap-3 lg:flex lg:flex-wrap">
          {summary.categories.length > 0 ? (
            <div className="min-w-0 lg:w-40">
              <label htmlFor={`${fieldId}-category`} className={labelClass}>Category</label>
              <SelectInput id={`${fieldId}-category`} value={categoryId} disabled={filterType === "sales"} onChange={(e) => changeFilters({ ...filters, categoryId: e.target.value })}>
                <option value="">All categories</option>
                {summary.categories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
              </SelectInput>
            </div>
          ) : null}
          {summary.mixedTypes ? (
            <div className="min-w-0 lg:w-32">
              <label htmlFor={`${fieldId}-type`} className={labelClass}>Type</label>
              <SelectInput id={`${fieldId}-type`} value={filterType} onChange={(e) => changeFilters({ ...filters, type: e.target.value, categoryId: e.target.value === "sales" ? "" : categoryId })}>
                <option value="all">All types</option>
                <option value="expense">Expenses</option>
                <option value="sales">Sales</option>
              </SelectInput>
            </div>
          ) : null}
          <div className="col-span-2 grid grid-cols-2 gap-3 lg:w-[20rem]">
            <div className="min-w-0">
              <label htmlFor={`${fieldId}-from`} className={labelClass}>From date</label>
              <TextInput ref={fromDateRef} id={`${fieldId}-from`} type="date" className="min-w-0 px-2" value={dateFrom} aria-invalid={invalidDates || undefined} aria-describedby={invalidDates ? `${fieldId}-range-error` : undefined} onChange={(e) => changeFilters({ ...filters, dateFrom: e.target.value })} />
            </div>
            <div className="min-w-0">
              <label htmlFor={`${fieldId}-to`} className={labelClass}>To date</label>
              <TextInput id={`${fieldId}-to`} type="date" className="min-w-0 px-2" value={dateTo} aria-invalid={invalidDates || undefined} aria-describedby={invalidDates ? `${fieldId}-range-error` : undefined} onChange={(e) => changeFilters({ ...filters, dateTo: e.target.value })} />
            </div>
          </div>
          <div className="col-span-2 min-w-0 sm:hidden">
            <label htmlFor={`${fieldId}-sort`} className={labelClass}>Sort by</label>
            <SelectInput id={`${fieldId}-sort`} value={sort} onChange={(e) => changeSort(e.target.value as RecordSort)}>
              {Object.entries(sortOptions).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </SelectInput>
          </div>
          {hasFilters ? (
            <Button type="button" variant="ghost" size="sm" className="justify-self-start lg:self-end" onClick={() => { changeFilters(emptyFilters); fromDateRef.current?.focus(); }}>Clear filters</Button>
          ) : null}
        </div>

        {invalidDates ? <p id={`${fieldId}-range-error`} role="alert" className="text-sm text-tone-danger">{dateError === INVALID_DATE_MESSAGE ? dateError : "Choose an end date on or after the start date."}</p> : null}
        {loading ? <span role="status" className="sr-only">Loading imported rows…</span> : null}
        {jumpStatus ? <p role="status" className="text-sm text-ink-600">{jumpStatus}</p> : null}
        {current?.error ? (
          <Callout tone="warn">
            <p role="alert">{current.error}</p>
            <Button type="button" variant="secondary" size="sm" className="mt-2" onClick={() => setRetry((count) => count + 1)}>Try again</Button>
          </Callout>
        ) : null}
        <div className="overflow-hidden rounded-xl border border-paper-200">
          <div ref={tableRef} className="scroll-slim relative max-h-[65vh] overflow-auto [overflow-anchor:none] focus-visible:outline-focus" role="region" aria-label="Imported rows table" tabIndex={0}>
            {rows && rows.offset > 0 ? (
              <AutoLoadMore className={scrollMarkerClass} label="Load earlier rows" loading={scrollLoading === "previous"} paused={Boolean(scrollErrors.previous)} onLoadMore={() => void loadMore("previous")} />
            ) : null}
            <table className="w-full text-left text-sm">
              <caption className="sr-only">Records imported from this CSV</caption>
              <thead className="sticky top-0 z-10 bg-paper-100 text-xs text-ink-600">
                <tr>
                  <th scope="col" className="hidden px-3 py-2 sm:table-cell">Type</th>
                  <SortHeader label="Date" field="date" sort={sort} onSort={changeSort} />
                  <th scope="col" className="px-3 py-2">Description</th>
                  <th scope="col" className="px-3 py-2 sm:w-1/5">Category</th>
                  <SortHeader label="Amount" field="amount" sort={sort} onSort={changeSort} />
                </tr>
              </thead>
              <tbody className="divide-y divide-paper-200">
                {rows?.items.map((row) => {
                  const selected = row.id === id && row.type === type;
                  const date = formatCalendarDate(row.date);
                  const category = row.categoryId === undefined ? undefined : categories.get(row.categoryId);
                  return (
                    <tr key={`${row.type}:${row.id}`} ref={selected ? selectedRef : undefined} tabIndex={selected ? -1 : undefined} aria-current={selected ? "true" : undefined} className={selected ? "bg-tint-brand focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-focus" : undefined}>
                      <td className="hidden px-3 py-2 sm:table-cell"><Tag kind={row.type} /></td>
                      <td className="hidden whitespace-nowrap px-3 py-2 text-ink-600 sm:table-cell">{date}</td>
                      <th scope="row" className={`px-3 py-2 text-ink-900 ${selected ? "font-semibold" : "font-medium"}`}>
                        <span className="block [overflow-wrap:anywhere]">{row.description}</span>
                        <span className="block text-xs font-normal text-ink-600 sm:hidden">{row.type === "expense" ? "Expense" : "Sale"} · {date}</span>
                        {selected ? <span className="block text-xs font-semibold text-tone-brand">Selected record</span> : null}
                      </th>
                      <td className="px-3 py-2 text-ink-600 [overflow-wrap:anywhere]">{category ?? "—"}</td>
                      <td className="whitespace-nowrap px-3 py-2 text-right text-ink-900"><Money value={row.amount} /></td>
                    </tr>
                  );
                })}
                {loading ? <SourceRowsSkeleton kind="csv_import" count={8} /> : null}
                {rows?.items.length === 0 || invalidDates || current?.error ? (
                  <tr><td colSpan={5} className="px-3 py-5 text-ink-600">
                    <span role="status">
                      {invalidDates ? "Update the date range to see matching rows." : current?.error ? "Imported rows could not be loaded." : hasFilters ? "No imported rows match these filters." : "This import has no saved rows."}
                    </span>
                  </td></tr>
                ) : null}
              </tbody>
            </table>
            {rows && rows.offset + rows.items.length < rows.totalCount ? (
              <AutoLoadMore className={scrollMarkerClass} label="Load more rows" loading={scrollLoading === "next"} paused={Boolean(scrollErrors.next)} onLoadMore={() => void loadMore("next")} />
            ) : null}
          </div>
          {scrollErrors.previous || scrollErrors.next ? <p role="alert" className="px-3 py-2 text-sm text-tone-danger">{scrollErrors.previous ?? scrollErrors.next}</p> : null}
        </div>
      </section>
    </div>
  );
}

function batchOffset(position: number) {
  return Math.floor(position / PAGE_SIZE) * PAGE_SIZE;
}

function SortHeader({ field, label, sort, onSort }: { field: "date" | "amount"; label: string; sort: RecordSort; onSort: (sort: RecordSort) => void }) {
  const active = sort.startsWith(field);
  const descending = sort.endsWith("desc");
  const Icon = active ? descending ? ArrowDown : ArrowUp : ArrowDownUp;
  return (
    <th scope="col" aria-sort={active ? descending ? "descending" : "ascending" : undefined} className={field === "date" ? "hidden px-3 sm:table-cell" : "px-3 text-right"}>
      <button type="button" onClick={() => onSort(`${field}_${active && descending ? "asc" : "desc"}`)} className="inline-flex min-h-tap items-center gap-1 font-semibold hover:text-ink-900">
        {label} <Icon size={13} aria-hidden />
      </button>
    </th>
  );
}

function focusSelectedRow(row: HTMLTableRowElement) {
  row.scrollIntoView({ block: "center" });
  row.focus({ preventScroll: true });
}
