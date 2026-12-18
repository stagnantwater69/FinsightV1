import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { InfoTip } from "../components/InfoTip";
import { RecordStatusGuide } from "../lib/figureGuides";
import { Link, useSearchParams } from "react-router-dom";
import { useBusinessProfiles } from "../context/BusinessProfileContext";
import { useAuth } from "../context/AuthContext";
import { useExpenseCategories } from "../context/ExpenseCategoryContext";
import { api } from "../lib/api";
import { useImportBatchPages } from "../lib/useImportBatchPages";
import { cachedApiGet, peekCachedApiData } from "../lib/serverStateApi";
import { getErrorMessage } from "../lib/errors";
import { Money } from "../components/Money";
import { dateRangeError, formatCalendarDate } from "../lib/dates";
import { COST_BEHAVIOR_LABEL, COST_BEHAVIOR_OPTIONS, isExpenseCostBehavior, needsCategory, type SavedExpenseCost } from "../lib/expenseCostBehavior";
import { MoreActions } from "../components/MoreActions";
import { ReviewReason } from "../components/LargeExpenseReason";
import { useDismiss } from "../lib/hooks";
import { Button, ButtonLink } from "../components/Button";
import { EmptyState } from "../components/EmptyState";
import { DataTable, type Column, type SortState } from "../components/DataTable";
import { IconDuplicate, IconEdit, IconHistory, IconSearch, IconTrash } from "../components/icons";
import { RecordHistoryModal } from "./importHistory/ActivityTimeline";
import { linkRestoredRecord } from "../lib/restoreLink";
import {
  RECORD_SOURCE_LABELS,
  type BusinessProfile,
  type FlaggedRecordCounts,
  type RecordItem,
  type RecordSort,
  type RecordSource,
} from "../lib/types";
import { PageHead, Pill, Tag } from "../components/ui";
import { Check, CircleAlert, Copy, SlidersHorizontal, type LucideIcon } from "lucide-react";
import { SelectInput, TextInput } from "../components/Field";
import { CategoryFilter } from "../components/CategoryFilter";
import { useConfirm } from "../components/ConfirmDialog";
import { useDebounced } from "../lib/hooks";
import { useToast } from "../components/Toast";
import { ExportCsvButton } from "../components/ExportCsvButton";
import { InlineLoading } from "../components/InlineLoading";
import { useServerStateRefresh } from "../lib/useServerStateRefresh";
import { AddExpenseModal, type DuplicateExpenseSeed } from "../components/AddExpenseModal";
import { AddSalesModal, type DuplicateSalesSeed } from "../components/AddSalesModal";
import { clearPendingManualCreate, performManualRecordCreate, type ManualCreatePayload, type PendingManualCreate } from "../lib/manualRecordCreate";
import { captureServerStateAccount } from "../lib/serverStateCache";
import { DuplicateReviewModal } from "../components/DuplicateReviewModal";
import { RecordSourceLink } from "./records/RecordSourceLink";
import { FundsRecords } from "./records/FundsRecords";
import { hasRecordSource } from "../lib/recordSource";
import {
  activeAdvancedCount,
  emptyFilters,
  filtersAreActive,
  flaggedCountRequest,
  recordsListRequest,
  type Filters,
} from "./records/filters";


/**
 * The table's sort state, as the API spells it.
 *
 * Only Date and Amount are here because only Date and Amount are orderings the
 * server has — every other column would have to be sorted over the page that
 * happens to be loaded, which is the thing this replaced.
 */
function toRecordSort(sort: SortState): RecordSort {
  if (sort.key === "amount") return sort.direction === "asc" ? "amount_asc" : "amount_desc";
  return sort.direction === "asc" ? "date_asc" : "date_desc";
}

/** What the table starts on, and what the server returns when `sort` is omitted. */
const DEFAULT_SORT: SortState = { key: "date", direction: "desc" };
const OLDER_IMPORTS = "__older__";

/**
 * One status per row, not a stack of badges.
 *
 * A record can carry a duplicate flag, a large-expense flag and "Needs
 * Review" all at once, but the table only has room to say one thing at a
 * glance — so this picks the single most useful one, in priority order: a
 * possible duplicate is the most actionable (it's asking "is this the same
 * as another record?"), plain "needs review" is next, and everything settled
 * reads as "Reviewed". Large-expense records already carry reviewStatus
 * "Needs Review" (expenseRecord.service.ts), so they fall out of this
 * naturally without a fourth case.
 */
type RecordStatus = { label: string; hint: string; Icon: LucideIcon; className: string };

/**
 * A symbol plus a short word. Confirmed rows stay quiet so the two states that
 * need the owner (a check, a possible repeat) are what the eye lands on.
 */
function recordStatus(r: RecordItem): RecordStatus {
  if (r.duplicateStatus === "Flagged") {
    return {
      label: "Repeat?",
      hint: "Possible duplicate of another record",
      Icon: Copy,
      className: "rounded-full bg-tint-info px-2 py-0.5 font-semibold text-tone-info ring-1 ring-edge-info",
    };
  }
  if (r.reviewStatus === "Needs Review") {
    return {
      label: "Check",
      hint: "Needs your review",
      Icon: CircleAlert,
      className: "rounded-full bg-tint-accent px-2 py-0.5 font-semibold text-tone-accent ring-1 ring-edge-accent",
    };
  }
  return { label: "Confirmed", hint: "Confirmed record", Icon: Check, className: "font-medium text-ink-500" };
}

function RecordStatusBadge({ record }: { record: RecordItem }) {
  const { label, hint, Icon, className } = recordStatus(record);
  return (
    <span title={hint} className={`inline-flex items-center gap-1 whitespace-nowrap text-xs ${className}`}>
      <Icon aria-hidden className="size-3.5 shrink-0" />
      {label}
    </span>
  );
}

/** Why a "Check" record is waiting, from what the record itself carries. */
/**
 * The status is where the owner acts: "Repeat?" opens the compare window and
 * "Check" opens a short reason with Confirm and Edit. "Confirmed" has nothing
 * to do, so it stays plain text.
 */
function RecordStatusControl({
  record,
  profile,
  onCompare,
  onConfirm,
  onEdit,
}: {
  record: RecordItem;
  profile: BusinessProfile | null;
  onCompare: () => void;
  onConfirm: () => Promise<void>;
  onEdit: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const { ref, triggerRef } = useDismiss(open, close);
  const affordance = "cursor-pointer transition hover:brightness-95 hover:underline underline-offset-2";

  if (record.duplicateStatus === "Flagged") {
    return (
      <button
        type="button"
        onClick={onCompare}
        aria-label={`Possible duplicate: compare ${record.description}`}
        className={`tap-inline rounded-full ${affordance}`}
      >
        <RecordStatusBadge record={record} />
      </button>
    );
  }
  if (record.reviewStatus !== "Needs Review") return <RecordStatusBadge record={record} />;

  return (
    <div ref={ref} className="relative inline-block">
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={open}
        aria-label={`Needs your review: why ${record.description} was flagged`}
        onClick={() => setOpen((v) => !v)}
        className={`tap-inline rounded-full ${affordance}`}
      >
        <RecordStatusBadge record={record} />
      </button>
      {/* whitespace-normal: the Status column is nowrap, which ran the reason off the card. */}
      {open ? (
        <div className="absolute right-0 top-full z-30 mt-2 w-80 max-w-[calc(100vw-2rem)] animate-pop-down whitespace-normal rounded-2xl border border-paper-200 bg-paper p-4 text-left shadow-lg">
          <p className="text-xs font-semibold text-ink-500">Why this needs a check</p>
          <p className="mt-1.5 text-sm leading-relaxed text-ink-700">
            <ReviewReason record={record} profile={profile} />
          </p>
          <div className="mt-4 grid grid-cols-2 gap-2">
            <Button
              size="sm"
              variant="brand"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await onConfirm();
                  close();
                } finally {
                  setBusy(false);
                }
              }}
            >
              {busy ? "Confirming…" : "Confirm"}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                close();
                onEdit();
              }}
            >
              Edit
            </Button>
          </div>
          <Link
            to="/records/flagged"
            className="tap-inline mt-3 block border-t border-paper-200 pt-3 text-xs link-action"
          >
            See all notes in Needs review
          </Link>
        </div>
      ) : null}
    </div>
  );
}

/**
 * The filter <-> URL mapping, in one pair of functions so the two directions
 * cannot drift.
 *
 * Only non-default values are written, so an unfiltered /records stays a clean
 * URL rather than carrying six empty parameters.
 */
function filtersToParams(f: Filters): URLSearchParams {
  const params = new URLSearchParams();
  if (f.type !== "all") params.set("type", f.type);
  if (f.categoryId) params.set("categoryId", f.categoryId);
  if (f.categoryStatus) params.set("categoryStatus", f.categoryStatus);
  if (f.costBehavior) params.set("costBehavior", f.costBehavior);
  if (f.keyword) params.set("keyword", f.keyword);
  if (f.dateFrom) params.set("dateFrom", f.dateFrom);
  if (f.dateTo) params.set("dateTo", f.dateTo);
  if (f.source) params.set("source", f.source);
  // Only meaningful with source, so only ever written alongside it — but
  // written unconditionally on that, rather than re-deriving "is this a CSV
  // filter" here too.
  if (f.source && f.importBatchId) params.set("importBatchId", f.importBatchId);
  return params;
}

function filtersFromParams(params: URLSearchParams): Filters {
  const source = (params.get("source") as Filters["source"]) ?? "";
  const type = (params.get("type") as Filters["type"]) || "all";
  const costBehavior = params.get("costBehavior");
  const categoryStatus = params.get("categoryStatus");
  const undetermined = type !== "sales" && categoryStatus === "undetermined";
  return {
    type,
    categoryStatus: undetermined ? "undetermined" : type !== "sales" && categoryStatus === "determined" ? "determined" : "",
    categoryId: type === "sales" || undetermined ? "" : (params.get("categoryId") ?? ""),
    costBehavior: type !== "sales" && !undetermined && isExpenseCostBehavior(costBehavior) ? costBehavior : "",
    keyword: params.get("keyword") ?? "",
    dateFrom: params.get("dateFrom") ?? "",
    dateTo: params.get("dateTo") ?? "",
    source,
    // A stray ?importBatchId= surviving a source change in the URL (e.g. a
    // hand-edited link) should not silently scope the results to a batch the
    // Source select no longer shows as selected.
    importBatchId: source === "CSV_UPLOAD" ? (params.get("importBatchId") ?? "") : "",
  };
}

export function Records() {
  const { profile } = useAuth();
  const undoTasks = useRef(new Map<string, { busy: boolean; confirmed: boolean; pending?: PendingManualCreate; body?: ManualCreatePayload; controller?: AbortController }>());
  const activeUndoOwner = useRef(profile?.id);
  activeUndoOwner.current = profile?.id;
  const { selected } = useBusinessProfiles();
  useEffect(() => () => { for (const task of undoTasks.current.values()) task.controller?.abort(); }, [profile?.id, selected?.id]);
  const { categories } = useExpenseCategories();
  const [searchParams, setSearchParams] = useSearchParams();
  const confirm = useConfirm();
  const toast = useToast();

  // Seeded from the URL so a deep link can arrive pre-filtered — global search
  // sends "category X" here as ?type=expense&categoryId=N, and it would be a
  // dead end if the page ignored it.
  const [filters, setFilters] = useState<Filters>(() => filtersFromParams(searchParams));

  // A notification's "review this" link arrives as ?highlightRecordId=123.
  // Read once at mount — it isn't part of the filters<->URL round-trip below,
  // it just seeds it once (see the effect further down) and marks which row
  // gets the highlight treatment.
  const [highlightRecordId] = useState<number | null>(() => {
    const raw = searchParams.get("highlightRecordId");
    const parsed = raw ? Number(raw) : NaN;
    return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
  });

  /**
   * The search box is debounced; the selects are not.
   *
   * Typing fired one /records/search AND one /records/flagged per keystroke,
   * because the fetch effect depended on the whole `filters` object and its
   * identity changes on every setFilters. Choosing from a dropdown is a single
   * deliberate act and should feel immediate, so only the keyword waits.
   */
  const debouncedKeyword = useDebounced(filters.keyword, 250);

  // What the URL should say, given the filters that have actually been applied.
  // The debounced keyword rather than the raw one, so a burst of typing writes
  // one entry instead of one per character.
  const rangeError = dateRangeError(filters.dateFrom, filters.dateTo);
  // Keep the last valid dates while the owner corrects a range. A malformed
  // link has no previous range, so do not request an unfiltered ledger.
  const [lastRange, setLastRange] = useState<Pick<Filters, "dateFrom" | "dateTo"> | null>(null);
  if (!rangeError && (lastRange?.dateFrom !== filters.dateFrom || lastRange.dateTo !== filters.dateTo)) {
    setLastRange({ dateFrom: filters.dateFrom, dateTo: filters.dateTo });
  }
  const appliedFilters: Filters = {
    ...filters,
    dateFrom: lastRange?.dateFrom ?? "",
    dateTo: lastRange?.dateTo ?? "",
    keyword: debouncedKeyword,
  };
  const hasRange = lastRange !== null;
  const desiredQuery = filtersToParams(appliedFilters).toString();
  const queryKey = searchParams.toString();

  /**
   * Filters -> URL, so a filtered view can be bookmarked, shared and restored
   * with the back button. The page read filters FROM the URL already but never
   * wrote any back, so the address bar went stale the moment anything changed.
   *
   * `replace` because adjusting a filter is refining one view, not navigating
   * to a new one — otherwise Back would step through every intermediate state.
   */
  const lastWritten = useRef<string | null>(null);
  const keywordSettled = debouncedKeyword === filters.keyword;

  useEffect(() => {
    // Wait for the debounce to catch up before touching the URL. This does two
    // jobs. While typing it holds the write until the keyword stops changing,
    // so a burst of characters produces one history entry. More importantly it
    // keeps the Back button working: when the read effect below applies a URL
    // the user navigated to, `filters` updates immediately but
    // `debouncedKeyword` still holds the PREVIOUS keyword for another 250ms —
    // without this guard the stale value would be written straight back and
    // Back would look broken.
    if (!keywordSettled || rangeError) return;
    if (desiredQuery === queryKey) return;
    lastWritten.current = desiredQuery;
    setSearchParams(desiredQuery, { replace: true });
  }, [desiredQuery, queryKey, keywordSettled, rangeError, setSearchParams]);

  /**
   * URL -> filters, for navigation this page didn't cause: global search while
   * already on /records, a pasted link, the back button.
   *
   * The ref is what stops the two effects looping. A query string this
   * component just wrote is not new information, so it is ignored; anything
   * else is an actual navigation and gets applied.
   */
  useEffect(() => {
    if (queryKey === lastWritten.current) return;
    setFilters(filtersFromParams(new URLSearchParams(queryKey)));
  }, [queryKey]);

  const [records, setRecords] = useState<RecordItem[]>([]);
  /**
   * Which ordering the SERVER is applying — not a re-ordering of the rows on
   * screen.
   *
   * The table used to sort whatever page it had in hand while drawing an
   * ordinary sort arrow, so "Amount, highest first" answered "what was my
   * biggest spend?" with the biggest of the most recent 100 records, and
   * quietly changed its answer as more pages loaded. The sort is a property of
   * the query now (`sort=amount_desc`), so the answer is the whole ledger's.
   */
  const [sort, setSort] = useState<SortState>(DEFAULT_SORT);
  const recordsScopeKey = JSON.stringify({
    businessProfileId: selected?.id ?? null,
    filters: appliedFilters,
    sort: toRecordSort(sort),
  });
  const activeRecordsScopeRef = useRef(recordsScopeKey);
  activeRecordsScopeRef.current = recordsScopeKey;
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorKind, setErrorKind] = useState<"load" | "refresh" | "load-more" | null>(null);
  const [hasRecordsSnapshot, setHasRecordsSnapshot] = useState(false);
  const recordsSnapshotScopeRef = useRef<string | null>(null);
  const [flaggedCount, setFlaggedCount] = useState(0);
  // Only loaded once the owner has actually chosen "CSV Upload" as the
  // source — fetching every business profile's whole import history on every
  // Records page load would be wasted work on the common case of never
  // touching this filter.
  const importHistory = useImportBatchPages(selected?.id, filters.source === "CSV_UPLOAD");
  const importBatches = importHistory.items;
  // Hick's Law: the two filters people reach for most (type, search) stay
  // visible; the other four are collapsed until asked for. Auto-expanded when
  // any of them is already set, so an active filter is never hidden.
  const [showAdvanced, setShowAdvanced] = useState(false);
  // The Records page's own "Add expense" / "Add sales" now open as popups
  // rather than navigating away — everywhere else in the app (Quick Add,
  // Dashboard's empty state, GlobalSearch) still routes to the full page,
  // since only here is the list already on screen and worth staying on.
  const [addExpenseOpen, setAddExpenseOpen] = useState(false);
  const [addSalesOpen, setAddSalesOpen] = useState(false);
  const fundsScope = selected ? `${profile?.id}:${selected.id}` : null;
  const [fundsDialogScope, setFundsDialogScope] = useState<string | null>(null);
  if (fundsDialogScope && fundsDialogScope !== fundsScope) setFundsDialogScope(null);
  // Edit and Duplicate reuse the same two modals as Add — see
  // AddExpenseModal/AddSalesModal — rather than the full-page /edit routes,
  // for the same "stay on the list" reason as Add above.
  const [editingExpenseId, setEditingExpenseId] = useState<number | null>(null);
  const [editingSalesId, setEditingSalesId] = useState<number | null>(null);
  const [duplicateExpenseSeed, setDuplicateExpenseSeed] = useState<DuplicateExpenseSeed | null>(null);
  const [historyRecord, setHistoryRecord] = useState<RecordItem | null>(null);
  const [duplicateSalesSeed, setDuplicateSalesSeed] = useState<DuplicateSalesSeed | null>(null);
  /**
   * The record whose duplicate flag is being decided, if any.
   *
   * Seeded from ?reviewDuplicateId so a notification can link straight to the
   * decision rather than dropping the owner on the list to find it themselves.
   */
  const [reviewDuplicate, setReviewDuplicate] = useState<{ id: number; type: "expense" | "sales" } | null>(
    () => {
      const raw = searchParams.get("reviewDuplicateId");
      const parsed = raw ? Number(raw) : NaN;
      if (!Number.isInteger(parsed) || parsed <= 0) return null;
      // Notifications only ever carry an expense record id (notification.
      // expenseRecordId), so there is nothing else this could be.
      return { id: parsed, type: "expense" };
    },
  );

  async function loadRecords(signal?: AbortSignal, cursor?: string, force = false) {
    const requestScopeKey = recordsScopeKey;
    if (activeRecordsScopeRef.current !== requestScopeKey) return;
    const hadSnapshot = recordsSnapshotScopeRef.current === requestScopeKey;
    const markSnapshot = (value: boolean) => {
      recordsSnapshotScopeRef.current = value ? requestScopeKey : null;
      setHasRecordsSnapshot(value);
    };
    /*
     * No business — an owner who chose "Skip for now". This has to SETTLE
     * rather than bail: `loading` starts true, and returning silently left the
     * table under its skeleton forever. Loaded-and-empty is the true state,
     * and `isPristine` below turns it into the page's own empty state.
     */
    if (!selected || !hasRange) {
      setRecords([]);
      setNextCursor(null);
      setError(null);
      setErrorKind(null);
      setLoading(false);
      setLoadingMore(false);
      markSnapshot(true);
      return;
    }
    const { url, params, scope } = recordsListRequest(selected.id, appliedFilters, toRecordSort(sort), cursor);
    const cached = cursor
      ? null
      : peekCachedApiData<{ items: RecordItem[]; nextCursor: string | null }>(
          url,
          { params },
          scope,
        );

    if (cursor) {
      setLoadingMore(true);
    } else {
      setLoading(!cached && !force);
      setRefreshing(force || Boolean(cached?.stale));
      if (cached) {
        setRecords(cached.data.items);
        setNextCursor(cached.data.nextCursor);
        markSnapshot(true);
      } else if (!force) {
        setRecords([]);
        setNextCursor(null);
        markSnapshot(false);
      }
    }
    setError(null);
    setErrorKind(null);
    try {
      const { data } = await cachedApiGet<{ items: RecordItem[]; nextCursor: string | null }>(
        url,
        { signal, params },
        scope,
        { force },
      );
      if (activeRecordsScopeRef.current !== requestScopeKey) return;
      setRecords((current) => (cursor ? [...current, ...data.items] : data.items));
      setNextCursor(data.nextCursor);
      if (!cursor) markSnapshot(true);
    } catch (err) {
      // A superseded request is not a failure — reporting it would flash an
      // error every time the filters change faster than the network.
      if (
        signal?.aborted ||
        (err as { name?: string })?.name === "AbortError" ||
        activeRecordsScopeRef.current !== requestScopeKey
      ) return;
      setError(getErrorMessage(err));
      setErrorKind(cursor ? "load-more" : hadSnapshot || Boolean(cached) || force ? "refresh" : "load");
    } finally {
      if (!signal?.aborted && activeRecordsScopeRef.current === requestScopeKey) {
        setLoading(false);
        setLoadingMore(false);
        setRefreshing(false);
      }
    }
  }

  /**
   * The badge number, and nothing else.
   *
   * This used to GET /records/flagged and read `data.length` — the entire
   * flagged list, megabytes of it on a business that re-imported a
   * spreadsheet, downloaded and thrown away on every filter change purely to
   * render one integer. `/records/flagged/count` is two COUNTs.
   */
  async function loadFlaggedCount(signal?: AbortSignal, force = false) {
    const requestScopeKey = recordsScopeKey;
    if (activeRecordsScopeRef.current !== requestScopeKey) return;
    if (!selected) {
      setFlaggedCount(0);
      return;
    }
    const { url, params, scope } = flaggedCountRequest(selected.id);
    const cached = peekCachedApiData<FlaggedRecordCounts>(
      url,
      { params },
      scope,
    );
    if (cached) setFlaggedCount(cached.data.total);
    else if (!force) setFlaggedCount(0);
    try {
      const { data } = await cachedApiGet<FlaggedRecordCounts>(
        url,
        { signal, params },
        scope,
        { force },
      );
      if (activeRecordsScopeRef.current !== requestScopeKey) return;
      setFlaggedCount(data.total);
    } catch {
      // The badge is decoration; a failure here must not take out the page.
    }
  }

  // Depends on the individual filter values rather than the `filters` object,
  // whose identity changes on every keystroke — that identity was the reason a
  // single character re-issued both requests.
  useLayoutEffect(() => {
    const controller = new AbortController();
    loadRecords(controller.signal);
    loadFlaggedCount(controller.signal);
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    selected?.id,
    appliedFilters.type,
    appliedFilters.categoryId,
    appliedFilters.categoryStatus,
    appliedFilters.costBehavior,
    hasRange,
    appliedFilters.dateFrom,
    appliedFilters.dateTo,
    appliedFilters.keyword,
    appliedFilters.source,
    appliedFilters.importBatchId,
    // A sort change is a new query, not a re-render of the same one.
    sort.key,
    sort.direction,
  ]);

  useServerStateRefresh(
    [
      {
        resource: "/records/search",
        businessProfileId: selected?.id ?? null,
        filters: appliedFilters,
        sort: toRecordSort(sort),
        pagination: { cursor: null, limit: 100 },
        tags: ["records", "financial"],
      },
      {
        resource: "/records/flagged/count",
        businessProfileId: selected?.id ?? null,
        filters: { flagged: true },
        tags: ["records", "financial"],
      },
    ],
    (signal) => {
      void loadRecords(signal, undefined, true);
      void loadFlaggedCount(signal, true);
    },
  );

  /**
   * Changing the sort restarts the list from page 1.
   *
   * Not an optimisation — a requirement. A cursor is minted for the sort it
   * was issued under and the API rejects it under any other, so carrying the
   * one in hand across a column click would turn the next "Load more" into an
   * invalid-cursor error. Dropping it here also stops the button from being
   * offered against results that are already being replaced.
   */
  function handleSortChange(next: SortState) {
    setSort(next);
    setNextCursor(null);
  }

  /**
   * Arriving from a notification's "review this" link — looks up the real
   * record so the search can be seeded with its actual description, which is
   * what gets it onto page 1 without teaching DataTable anything about a
   * specific row. If the record is gone (deleted since the notification was
   * raised), this says so instead of silently landing on an empty filter.
   */
  useEffect(() => {
    if (!highlightRecordId || !selected) return;
    let cancelled = false;
    api
      .get<RecordItem>(`/records/expenses/${highlightRecordId}`)
      .then(({ data }) => {
        if (cancelled) return;
        setFilters((f) => ({ ...f, type: "expense", keyword: data.description }));
      })
      .catch(() => {
        if (!cancelled) toast("That record couldn't be found — it may have been deleted.");
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [highlightRecordId, selected?.id]);

  /**
   * Delete, with the row removed optimistically and an undo offered.
   *
   * The optimistic removal is what makes the table feel like it responded; the
   * undo is what makes the removal safe to be that eager. Restoring re-POSTs
   * the record rather than un-deleting it, because the API has no soft delete —
   * so the restored row is a new record with a new id, which is why the list is
   * reloaded from the server afterwards rather than patched back in memory.
   */
  async function handleConfirmRecord(record: RecordItem) {
    const requestScopeKey = recordsScopeKey;
    const path = record.type === "expense" ? `/records/expenses/${record.id}` : `/records/sales/${record.id}`;
    try {
      await api.patch(path, { reviewStatus: "Reviewed" }, {
        serverStateScope: { businessProfileId: record.businessProfileId },
      });
      if (activeRecordsScopeRef.current !== requestScopeKey) return;
      setRecords((rows) =>
        rows.map((r) => (r.type === record.type && r.id === record.id ? { ...r, reviewStatus: "Reviewed" } : r)),
      );
      loadFlaggedCount();
      toast(`Confirmed "${record.description}"`);
    } catch (err) {
      if (activeRecordsScopeRef.current !== requestScopeKey) return;
      setError(getErrorMessage(err));
    }
  }

  async function handleDelete(record: RecordItem) {
    const requestScopeKey = recordsScopeKey;
    const ok = await confirm({
      title: `Delete "${record.description}"?`,
      body: (
        <>
          It is removed from your history. You can undo for a few seconds.
        </>
      ),
      confirmLabel: "Delete record",
      tone: "danger",
    });
    if (!ok || activeRecordsScopeRef.current !== requestScopeKey) return;

    const path = record.type === "expense" ? `/records/expenses/${record.id}` : `/records/sales/${record.id}`;
    const key = `${record.type}-${record.id}`;
    const previous = records;

    setRecords((rows) => rows.filter((r) => `${r.type}-${r.id}` !== key));

    try {
      await api.delete(path, {
        serverStateScope: { businessProfileId: record.businessProfileId },
      });
      if (activeRecordsScopeRef.current !== requestScopeKey) return;
      loadFlaggedCount();
      const ownerId = profile?.id;
      toast("Record deleted", { actionLabel: "Undo", onAction: () => { if (ownerId) void restoreRecord(record, requestScopeKey, ownerId); } });
    } catch (err) {
      if (activeRecordsScopeRef.current !== requestScopeKey) return;
      // Put the row back: the server still has it, so leaving it hidden would
      // be lying about the state of their records.
      setRecords(previous);
      setError(getErrorMessage(err));
    }
  }

  async function restoreRecord(record: RecordItem, requestScopeKey: string, ownerId: number) {
    if (activeUndoOwner.current !== ownerId || activeRecordsScopeRef.current !== requestScopeKey) return;
    const taskKey = `${ownerId}:${record.businessProfileId}:${record.type}:${record.id}`;
    const task = undoTasks.current.get(taskKey) ?? { busy: false, confirmed: false };
    if (task.busy || (task.confirmed && !task.pending)) return;
    task.busy = true;
    undoTasks.current.set(taskKey, task);
    const controller = new AbortController();
    task.controller = controller;
    const scope = { ownerId, businessProfileId: record.businessProfileId, kind: record.type };
    const isCurrent = () => activeUndoOwner.current === ownerId && activeRecordsScopeRef.current === requestScopeKey && !controller.signal.aborted;
    try {
      if (task.confirmed && task.pending) {
        await clearPendingManualCreate(scope, task.pending.body.idempotencyKey);
        task.pending = undefined;
        if (isCurrent()) { toast("Record restored"); await Promise.allSettled([loadRecords(), loadFlaggedCount()]); }
        return;
      }
      const recordDate = record.date.slice(0, 10);
      // Restore the same-day balance answer only while it still belongs to the current balance.
      const baselineFields = record.includedInAvailableFundsBaseline != null
        && recordDate === selected?.availableFundsBaselineDate
        && record.availableFundsDeltaBaselineAt === selected?.availableFundsBaselineAt
        ? { includedInAvailableFundsBaseline: record.includedInAvailableFundsBaseline, availableFundsBaselineAt: record.availableFundsDeltaBaselineAt }
        : {};
      task.body ??= {
          businessProfileId: record.businessProfileId,
          date: recordDate,
          description: record.description,
          amount: record.amount,
          ...(record.type === "expense" ? { categoryId: record.categoryId, vendor: record.vendor || undefined } : {}),
          ...baselineFields,
      };
      const result = await performManualRecordCreate(scope, task.body, {
        signal: controller.signal, isCurrent, account: captureServerStateAccount(),
        expectedKey: task.pending?.body.idempotencyKey, requireFresh: !task.pending,
        onPending: (pending) => { task.pending = pending; task.body = pending.body; },
      });
      task.confirmed = true;
      task.pending = result.cleanupPending ? result.pending : undefined;
      void linkRestoredRecord(record.businessProfileId, record.type, record.id, result.record.id);
      if (!isCurrent()) return;
      toast("Record restored");
      if (result.cleanupPending) setError("The record is restored. Open its Add form to finish clearing recovery before adding another record.");
      await Promise.allSettled([loadRecords(), loadFlaggedCount()]);
    } catch (err) {
      if (!isCurrent()) return;
      setError(task.confirmed ? "The record is restored, but recovery cleanup could not finish. Open its Add form to finish recovery." : `${getErrorMessage(err)} Open the Add ${record.type === "expense" ? "expense" : "sale"} form to review a saved recovery request.`);
    } finally {
      task.busy = false;
      task.controller = undefined;
    }
  }

  function expenseCategory(record: RecordItem & SavedExpenseCost) {
    if (record.type !== "expense") return;
    const category = categories.find((c) => c.id === record.categoryId);
    if (!category) return;
    const pending = needsCategory(category.name);
    const costType = record.costBehaviorSnapshot ?? category.costBehavior ?? "UNCLASSIFIED";
    return { name: category.name, pending, label: pending ? "Needs category" : COST_BEHAVIOR_LABEL[costType] };
  }

  /*
   * There is deliberately no `if (!selected) return <NoBusinessProfile />`
   * here any more. Records only READS, so with no business it renders its
   * normal chrome around an empty table — the same page, genuinely empty —
   * rather than a card that made "Skip for now" skip to nothing. The reads of
   * `selected` below are guarded one at a time instead, and the write paths
   * (the add modals, Scan, Import) stand down with it.
   */

  const hasFilters = filtersAreActive(filters);

  /**
   * "This business has nothing yet" — as opposed to "nothing matched".
   *
   * The two are different pages, not two captions. When a filter hid the rows
   * the owner needs the toolbar (that is how they get their rows back); when
   * there is genuinely nothing to filter, a search box, a Type select and a
   * "More filters" toggle are three controls over an empty set, and they push
   * the one thing worth doing down the page. They also make the empty state
   * ambiguous: an owner cannot tell whether a filter is hiding their records.
   *
   * So this collapses the whole page down to a single invitation, and the
   * secondary add-strip and the header's own add button stand down while it is
   * showing — otherwise "add an expense" appears three times in two different
   * colours on a screen whose only job is to get the first record in.
   */
  const isPristine =
    hasRecordsSnapshot &&
    !loading &&
    !refreshing &&
    !error &&
    records.length === 0 &&
    !hasFilters;
  const recordsUnavailable = Boolean(error && records.length === 0);
  const salesAndFunds = selected ? (
    <>
      <Button variant="secondary" size={isPristine ? undefined : "sm"} onClick={() => setAddSalesOpen(true)}>
        + Add sales
      </Button>
      <Button variant="secondary" size={isPristine ? undefined : "sm"} onClick={() => setFundsDialogScope(fundsScope)}>
        + Add funds
      </Button>
    </>
  ) : null;
  const advancedCount = activeAdvancedCount(filters);

  // No confirmation: opening the form changes nothing until Save.
  function handleEdit(r: RecordItem) {
    if (r.type === "expense") setEditingExpenseId(r.id);
    else setEditingSalesId(r.id);
  }

  // Date is deliberately not carried over — a duplicate is almost always
  // "the same thing, today", and the Add modals already default the date
  // field to today on their own.
  async function handleDuplicate(r: RecordItem) {
    const ok = await confirm({
      title: `Duplicate "${r.description}"?`,
      body: <>Opens a pre-filled copy to review before saving.</>,
      confirmLabel: "Duplicate record",
      tone: "brand",
    });
    if (!ok) return;

    if (r.type === "expense") {
      setDuplicateExpenseSeed({ description: r.description, vendor: r.vendor ?? "", categoryId: r.categoryId ?? "", amount: r.amount });
    } else {
      setDuplicateSalesSeed({ description: r.description, amount: r.amount });
    }
  }

  // ---------------------------------------------------------------
  // Columns
  // ---------------------------------------------------------------
  // Every column except Description is "content" width — dates, amounts,
  // sources and status chips all have a known maximum size, so they shrink to
  // fit and Description absorbs everything left over. That is what gives
  // Description the room it needs at any window width without a hard-coded
  // percentage that would be wrong at some other width.
  const columns: Column<RecordItem>[] = [
    {
      key: "date",
      header: "Date",
      width: "content",
      // Date and Amount are the two the API can order by; every other column
      // below deliberately offers no sort affordance at all.
      sortable: true,
      cell: (r) => <span className="whitespace-nowrap text-ink-600">{formatCalendarDate(r.date)}</span>,
    },
    {
      key: "type",
      header: "Type",
      width: "content",
      cell: (r) => <Tag kind={r.type === "expense" ? "expense" : "sales"} />,
    },
    {
      key: "description",
      header: "Description",
      width: "grow",
      cell: (r) => (
        <span className="block w-0 min-w-full truncate font-semibold text-ink-900" title={r.description}>
          {r.description}
        </span>
      ),
    },
    {
      key: "category",
      header: "Category",
      width: "content",
      cell: (r) => {
        const category = expenseCategory(r);
        return category ? (
          <div className="text-ink-600">
            <span>{category.name}</span>
            <span className={`block text-xs ${category.pending ? "font-semibold text-tone-accent" : "text-ink-500"}`}>{category.label}</span>
          </div>
        ) : <span className="text-ink-600">—</span>;
      },
    },
    {
      key: "vendor",
      header: "Vendor",
      width: "content",
      cell: (r) => (
        <span className="block max-w-[8rem] truncate text-ink-500 2xl:max-w-[10rem]" title={r.vendor || undefined}>
          {r.vendor || "—"}
        </span>
      ),
    },
    {
      key: "amount",
      header: "Amount",
      width: "content",
      align: "right",
      sortable: true,
      cell: (r) => (
        <span className={`font-medium ${r.type === "expense" ? "text-ink-900" : "text-tone-brand"}`}>
          {/* Centavos, because this column is the record itself rather than a
              summary of it: a scanned 8.70 shown as "9" misstates what was
              saved, and the tooltip that carries the exact figure is not
              reachable by touch. Uniform 2dp also keeps the column aligned. */}
          <Money value={r.type === "expense" ? -r.amount : r.amount} decimals signed />
        </span>
      ),
    },
    {
      key: "source",
      header: "Source",
      width: "content",
      cell: (r) => (
        <div className="text-xs text-ink-500">
          {hasRecordSource(r) ? (
            <RecordSourceLink record={r} search={queryKey} />
          ) : RECORD_SOURCE_LABELS[r.source as RecordSource] ?? r.source}
        </div>
      ),
    },
    {
      key: "status",
      header: "Status",
      headerInfo: (
        <InfoTip title="What the status means" label="About record status">
          <RecordStatusGuide />
        </InfoTip>
      ),
      width: "content",
      cell: (r) => (
        <RecordStatusControl
          record={r}
          profile={selected}
          onCompare={() => setReviewDuplicate({ id: r.id, type: r.type })}
          onConfirm={() => handleConfirmRecord(r)}
          onEdit={() => handleEdit(r)}
        />
      ),
    },
    {
      key: "actions",
      header: "Actions",
      headerSrOnly: true,
      width: "content",
      align: "right",
      cell: (r) => (
        // Revealed on row hover or keyboard focus where a pointer can hover; always shown on touch.
        <div className="flex flex-nowrap items-center justify-end gap-1 transition-opacity [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:group-focus-within:opacity-100">
          <button
            type="button"
            onClick={() => handleEdit(r)}
            title="Edit"
            aria-label={`Edit ${r.description}`}
            className="tap flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-ink-500 transition hover:bg-paper-100 hover:text-ink-800"
          >
            <IconEdit className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => handleDuplicate(r)}
            title="Duplicate"
            aria-label={`Duplicate ${r.description}`}
            className="tap flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-ink-500 transition hover:bg-paper-100 hover:text-ink-800"
          >
            <IconDuplicate className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => setHistoryRecord(r)}
            title="History"
            aria-label={`History of ${r.description}`}
            className="tap flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-ink-500 transition hover:bg-paper-100 hover:text-ink-800"
          >
            <IconHistory className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => handleDelete(r)}
            title="Delete"
            aria-label={`Delete ${r.description}`}
            className="tap flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-ink-500 transition hover:bg-tint-danger hover:text-tone-danger"
          >
            <IconTrash className="h-4 w-4" />
          </button>
        </div>
      ),
    },
  ];

  // ---------------------------------------------------------------
  // Filters, rendered inside the table's own header bar
  // ---------------------------------------------------------------
  // Previously a separate floating card above the table. Folding them in
  // means the search box, the filters, the column headers and the rows all
  // share one border and one left edge, so the eye follows a single column
  // down the page instead of stepping across three stacked boxes.
  const fileActions = selected ? (
    <div className="ml-auto flex flex-wrap items-center gap-2">
      <ExportCsvButton
        businessProfileId={selected.id}
        timeZone={selected.timezone}
        filteredParams={isPristine || rangeError ? null : { businessProfileId: selected.id, ...Object.fromEntries(filtersToParams(appliedFilters)) }}
      />
    </div>
  ) : null;

  const toolbar = (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        {/* Capped rather than free-growing: `flex-1` alone stretched this to
            most of a wide desktop viewport, which reads as the page's main
            input and dwarfs the Type select sitting next to it. A description
            search does not need 1,000px of runway. */}
        <div className="relative min-w-0 flex-1 basis-full sm:max-w-md sm:basis-64">
          <label htmlFor="rec-search" className="sr-only">
            Search
          </label>
          <IconSearch
            aria-hidden
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-500"
          />
          <TextInput
            id="rec-search"
            value={filters.keyword}
            onChange={(e) => setFilters((f) => ({ ...f, keyword: e.target.value }))}
            placeholder="Search by description"
            className="pl-9 pr-3"
          />
        </div>

        <div>
          <label htmlFor="rec-type" className="sr-only">
            Type
          </label>
          <SelectInput
            id="rec-type"
            value={filters.type}
            onChange={(e) => {
              const type = e.target.value as Filters["type"];
              setFilters((f) => ({ ...f, type, ...(type === "sales" ? { categoryId: "", categoryStatus: "", costBehavior: "" } : {}) }));
            }}
            className="w-auto px-2"
          >
            <option value="all">All types</option>
            <option value="expense">Expense</option>
            <option value="sales">Sales</option>
          </SelectInput>
        </div>

        <button
          type="button"
          onClick={() => setShowAdvanced((v) => !v)}
          aria-expanded={showAdvanced}
          className="tap gap-2 rounded-[10px] border border-paper-200 px-3 text-[13px] font-semibold text-ink-700 transition hover:bg-paper-50 aria-expanded:bg-paper-100"
        >
          <SlidersHorizontal size={15} aria-hidden />
          {showAdvanced ? "Fewer filters" : "More filters"}
          {advancedCount > 0 && !showAdvanced ? (
            <span className="ml-1.5 rounded-full bg-brand-600 px-1.5 text-xs text-white">
              {advancedCount}
            </span>
          ) : null}
        </button>

        {hasFilters ? (
          <Button variant="ghost" size="sm" onClick={() => setFilters(emptyFilters)}>
            Clear filters
          </Button>
        ) : null}
        {fileActions}
      </div>

      {showAdvanced || advancedCount > 0 ? (
        <div className="relative z-20 mt-3 grid animate-slide-up gap-3 border-t border-paper-200 pt-3 sm:grid-cols-[repeat(auto-fit,minmax(10rem,1fr))]">
          <div>
            <div className="mb-1 flex items-center gap-2 text-xs font-medium text-ink-500">
              <label htmlFor="rec-category-status">Category status</label>
              <InfoTip title="Category status" label="What does category status mean?">
                <p>Determined expenses have a category. Undetermined expenses need one before they count toward break-even.</p>
                <p>Edit the expense and choose a category to include it in your cost breakdown.</p>
              </InfoTip>
            </div>
            <SelectInput
              id="rec-category-status"
              value={filters.categoryStatus}
              disabled={filters.type === "sales"}
              onChange={(e) => {
                const categoryStatus = e.target.value as Filters["categoryStatus"];
                setFilters((f) => ({
                  ...f, categoryStatus,
                  ...(categoryStatus === "undetermined" ? { categoryId: "", costBehavior: "" } : {}),
                }));
              }}
              className="px-2"
            >
              <option value="">All</option>
              <option value="determined">Determined</option>
              <option value="undetermined">Undetermined</option>
            </SelectInput>
          </div>
          <div>
            <label htmlFor="rec-cat" className="mb-1 block text-xs font-medium text-ink-500">
              Category
            </label>
            <CategoryFilter
              id="rec-cat"
              value={filters.categoryId}
              onChange={(categoryId) => setFilters((f) => ({ ...f, categoryId }))}
              categories={categories}
              disabled={filters.type === "sales" || filters.categoryStatus === "undetermined"}
            />
          </div>
          <div>
            <label htmlFor="rec-cost-type" className="mb-1 block text-xs font-medium text-ink-500">
              Cost type
            </label>
            <SelectInput
              id="rec-cost-type"
              value={filters.costBehavior}
              onChange={(e) => {
                const value = e.target.value;
                setFilters((f) => ({ ...f, costBehavior: isExpenseCostBehavior(value) ? value : "" }));
              }}
              disabled={filters.type === "sales" || filters.categoryStatus === "undetermined"}
              className="px-2"
            >
              <option value="">All cost types</option>
              {COST_BEHAVIOR_OPTIONS.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
            </SelectInput>
          </div>
          <div>
            <label htmlFor="rec-src" className="mb-1 block text-xs font-medium text-ink-500">
              Source
            </label>
            <SelectInput
              id="rec-src"
              value={filters.source}
              onChange={(e) => {
                const source = e.target.value as Filters["source"];
                // Switching away from CSV Upload leaves a chosen import
                // pointing at nothing the Source select still shows —
                // filtersFromParams enforces the same rule on a URL that
                // arrives with a stale combination, so this keeps state and
                // URL agreeing about when importBatchId is allowed to mean
                // anything.
                setFilters((f) => ({ ...f, source, importBatchId: source === "CSV_UPLOAD" ? f.importBatchId : "" }));
              }}
              className="px-2"
            >
              <option value="">All sources</option>
              {(Object.keys(RECORD_SOURCE_LABELS) as RecordSource[]).map((s) => (
                <option key={s} value={s}>
                  {RECORD_SOURCE_LABELS[s]}
                </option>
              ))}
            </SelectInput>
          </div>
          {filters.source === "CSV_UPLOAD" ? (
            <div>
              <label htmlFor="rec-batch" className="mb-1 block text-xs font-medium text-ink-500">
                Which import
              </label>
              <SelectInput
                id="rec-batch"
                value={filters.importBatchId}
                onChange={(e) => {
                  // The last option pages in older imports instead of filtering.
                  if (e.target.value === OLDER_IMPORTS) importHistory.loadMore();
                  else setFilters((f) => ({ ...f, importBatchId: e.target.value }));
                }}
                className="px-2"
              >
                <option value="">All imports</option>
                {filters.importBatchId && !importBatches.some((batch) => String(batch.id) === filters.importBatchId) ? <option value={filters.importBatchId}>Import #{filters.importBatchId}</option> : null}
                {importBatches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.title} · {new Date(b.uploadDate).toLocaleDateString()}{b.status === "Undone" || b.status === "Partly undone" ? ` · ${b.status}` : ""}
                  </option>
                ))}
                {importHistory.nextCursor ? (
                  <option value={OLDER_IMPORTS} disabled={importHistory.loading || importHistory.loadingMore}>
                    {importHistory.loadingMore ? "Loading…" : "Older imports…"}
                  </option>
                ) : null}
              </SelectInput>
              {importHistory.error ? <div className="mt-2"><p role="alert" className="text-xs text-tone-danger">Couldn't load imports. {importHistory.error}</p><Button type="button" variant="secondary" size="sm" onClick={importHistory.reload}>Retry imports</Button></div> : null}
            </div>
          ) : null}
          <div>
            <label htmlFor="rec-from" className="mb-1 block text-xs font-medium text-ink-500">
              From
            </label>
            <TextInput
              id="rec-from"
              type="date"
              aria-invalid={!!rangeError}
              aria-describedby={rangeError ? "rec-date-error" : undefined}
              value={filters.dateFrom}
              onChange={(e) => setFilters((f) => ({ ...f, dateFrom: e.target.value }))}
              className="px-2"
            />
          </div>
          <div>
            <label htmlFor="rec-to" className="mb-1 block text-xs font-medium text-ink-500">
              To
            </label>
            <TextInput
              id="rec-to"
              type="date"
              aria-invalid={!!rangeError}
              aria-describedby={rangeError ? "rec-date-error" : undefined}
              value={filters.dateTo}
              onChange={(e) => setFilters((f) => ({ ...f, dateTo: e.target.value }))}
              className="px-2"
            />
          </div>
          {rangeError ? (
            <p id="rec-date-error" role="alert" className="col-span-full text-sm text-tone-danger">
              {rangeError} {hasRange ? "Showing the previous date range." : "Correct the dates or clear filters to see records."}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );

  return (
    <div>
      <PageHead
        eyebrow="Records management"
        title="Records"
        info={
          <InfoTip title="Available funds" label="What are available funds?">
            <p>Available funds are the money you set aside for your business.</p>
            <p>Your recovery target shows how much you need to sell this month to cover operating costs.</p>
          </InfoTip>
        }
        subtitle={selected ? selected.name : undefined}
        actions={
          <>
            {flaggedCount > 0 ? (
              <Link
                to="/records/flagged"
                className="tap gap-2 rounded-[10px] border border-paper-200 bg-paper px-3 text-sm font-semibold text-ink-700 transition hover:bg-paper-100"
              >
                Review flagged
                <Pill tone="warn">{flaggedCount}</Pill>
              </Link>
            ) : null}
            {/* Stands down while the empty state is showing: it offers this
                same action, larger and with the context to explain it. Two
                buttons for one action is not twice the invitation. */}
            {isPristine ? null : (
              <Button variant="primary" size="sm" onClick={() => setAddExpenseOpen(true)}>
                + Add expense
              </Button>
            )}
            {/* The less-used create paths. From lg up they follow the primary
                on one row behind a hairline; below lg they fold into one
                "More" button so the header stays a single row. Hidden while
                the page is empty: the empty state offers every route. */}
            {isPristine ? null : (
              <>
                <div className="hidden flex-wrap gap-2 lg:flex lg:border-l lg:border-paper-200 lg:pl-2">
                  {salesAndFunds}
                  <ButtonLink to="/records/receipts/new" variant="secondary" size="sm">
                    Scan receipt
                  </ButtonLink>
                  <ButtonLink to="/records/csv-imports/new" variant="secondary" size="sm">
                    Import CSV
                  </ButtonLink>
                </div>
                <div className="lg:hidden">
                  <MoreActions
                    trigger={<>More ▾</>}
                    label="More ways to add records"
                    triggerClassName="tap rounded-[10px] border border-paper-200 bg-paper px-3 text-sm font-medium text-ink-700 transition hover:bg-paper-100"
                    actions={[
                      { label: "Add sales", onSelect: () => setAddSalesOpen(true) },
                      { label: "Add funds", onSelect: () => setFundsDialogScope(fundsScope) },
                      { label: "Scan receipt", to: "/records/receipts/new" },
                      { label: "Import CSV", to: "/records/csv-imports/new" },
                    ]}
                  />
                </div>
              </>
            )}
            {isPristine || recordsUnavailable ? fileActions : null}
          </>
        }
      />

      {selected && fundsScope ? (
        <FundsRecords
          key={fundsScope}
          businessProfileId={selected.id}
          open={fundsDialogScope === fundsScope}
          onClose={() => setFundsDialogScope(null)}
        />
      ) : null}

      {refreshing ? (
        <p role="status" aria-live="polite" className="sr-only">
          Refreshing records…
        </p>
      ) : null}

      {error ? (
        <div
          role="alert"
          className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-tint-danger px-3.5 py-3 text-sm text-tone-danger ring-1 ring-edge-danger"
        >
          <div className="min-w-0">
            <p className="font-semibold">
              {errorKind === "refresh"
                ? "Records couldn’t refresh."
                : errorKind === "load-more"
                  ? "More records couldn’t load."
                  : "Records couldn’t load."}
            </p>
            <p className="mt-0.5 text-xs opacity-90">
              {errorKind === "refresh"
                ? "Showing recently loaded records. "
                : errorKind === "load-more"
                  ? "The records already shown are still available. "
                  : ""}
              {error}
            </p>
          </div>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={loading || refreshing || loadingMore}
            onClick={() => {
              if (errorKind === "load-more" && nextCursor) {
                void loadRecords(undefined, nextCursor);
              } else {
                void loadRecords(undefined, undefined, errorKind === "refresh");
              }
            }}
          >
            {errorKind === "refresh"
              ? "Retry refresh"
              : errorKind === "load-more"
                ? "Load more again"
                : "Try again"}
          </Button>
        </div>
      ) : null}

      {isPristine ? (
        /*
         * The full EmptyState, not the `compact` one, and rendered INSTEAD of
         * the table rather than inside it.
         *
         * `compact` is documented as "a line of text inside an existing panel
         * and has no room for art" — which is exactly what this was, so a
         * brand-new owner got small grey text floating in a mostly-empty card
         * with a filter bar over it. This is not a row of a table that happens
         * to be missing; it is the whole page, and it is the first thing a new
         * owner sees here. Rendering it outside the table also avoids nesting
         * the EmptyState's own card inside DataTable's.
         *
         * Pose: `emptydashboard` is the brand-new-account illustration
         * ("signals: start adding data, this fills in"), which is the state
         * this is. The scenario library maps "No expense records" to a
         * dedicated empty-folder pose, but that asset has not been produced —
         * see docs/mascot-scenario-library.md.
         */
        <EmptyState
          image="/mascot/01-onboarding/emptydashboard.webp"
          title={selected ? "No sales or expenses yet" : "Nothing to record yet"}
          action={
            /*
             * With no business, every one of these leads somewhere a record
             * cannot be saved — the same dead end one click further away. The
             * one action that actually unblocks them replaces all three.
             */
            selected ? (
              <>
                <Button variant="primary" onClick={() => setAddExpenseOpen(true)}>
                  Add your first expense
                </Button>
                {salesAndFunds}
                <ButtonLink to="/records/receipts/new" variant="secondary">
                  Scan a receipt
                </ButtonLink>
                <ButtonLink to="/records/csv-imports/new" variant="secondary">
                  Import CSV
                </ButtonLink>
              </>
            ) : (
              <ButtonLink to="/onboarding" variant="primary">
                Finish business setup
              </ButtonLink>
            )
          }
        >
          {selected ? "Add a sale or expense to start tracking your business." : "Set up your business to add records."}
        </EmptyState>
      ) : recordsUnavailable ? null : (
        <DataTable
          rows={records}
          columns={columns}
          getRowKey={(r) => `${r.type}-${r.id}`}
          loading={loading || (refreshing && records.length === 0)}
          caption={
            selected
              ? `Expense and sales records for ${selected.name}`
              : "Expense and sales records"
          }
          itemNoun="records"
          storageKey="records"
          defaultPageSize={25}
          sort={sort}
          onSortChange={handleSortChange}
          // Fetches the next batch once the owner pages to the end of what is
          // loaded. Not while a fresh query or a page is in flight (the cursor
          // may belong to results being replaced), nor after a failed page,
          // whose error banner carries the retry.
          onLastPage={
            nextCursor && !loading && !loadingMore && errorKind !== "load-more"
              ? () => void loadRecords(undefined, nextCursor)
              : undefined
          }
          toolbar={toolbar}
          rowClassName={(r) =>
            `group ${highlightRecordId && r.type === "expense" && r.id === highlightRecordId ? "bg-tint-accent" : ""}`
          }
          empty={
            !hasRange ? (
              <EmptyState compact title="Check the date filters" />
            ) : hasFilters ? (
              <EmptyState compact title="No records match these filters" icon="⌕" />
            ) : (
              <EmptyState
                compact
                title="No records yet"
                action={
                  selected ? (
                    <>
                      <Button variant="primary" onClick={() => setAddExpenseOpen(true)}>
                        Add your first expense
                      </Button>
                      <ButtonLink to="/records/receipts/new" variant="secondary">
                        Scan a receipt
                      </ButtonLink>
                    </>
                  ) : (
                    <ButtonLink to="/onboarding" variant="primary">
                      Finish business setup
                    </ButtonLink>
                  )
                }
              />
            )
          }
          mobileRow={(r) => {
            const category = expenseCategory(r);
            return (
              <div>
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="truncate font-medium text-ink-900">{r.description}</p>
                    <p className="mt-1 flex items-center gap-2 text-xs text-ink-500">
                      <Tag kind={r.type === "expense" ? "expense" : "sales"} />
                      <span>{formatCalendarDate(r.date)}</span>
                    </p>
                    {/* One truncated line, so a wrap can never start a line with a separator. */}
                    {r.type === "expense" || r.vendor ? (
                      <p className="mt-0.5 truncate text-xs text-ink-500" title={r.vendor || undefined}>
                        {[r.type === "expense" ? (category?.name ?? "—") : null, r.vendor].filter(Boolean).join(" · ")}
                      </p>
                    ) : null}
                    {category ? <p className={`mt-0.5 text-xs ${category.pending ? "font-semibold text-tone-accent" : "text-ink-500"}`}>{category.label}</p> : null}
                  </div>
                  {/* Amount and status stacked on the right: they are read
                      together ("how much, and is it settled"), and keeping the
                      pill out of its own row takes a line off every card. */}
                  <div className="flex shrink-0 flex-col items-end gap-1.5">
                    <p
                      className={`text-right font-semibold ${
                        r.type === "expense" ? "text-ink-900" : "text-tone-brand"
                      }`}
                    >
                      {/* Same reasoning as the table column, and more so here:
                          this is the phone layout, where there is no hover to
                          recover the exact figure from. */}
                      <Money value={r.type === "expense" ? -r.amount : r.amount} decimals signed />
                    </p>
                    <div className="flex items-center gap-1">
                      <RecordStatusControl
                        record={r}
                        profile={selected}
                        onCompare={() => setReviewDuplicate({ id: r.id, type: r.type })}
                        onConfirm={() => handleConfirmRecord(r)}
                        onEdit={() => handleEdit(r)}
                      />
                      <MoreActions
                        trigger={<span aria-hidden>⋯</span>}
                        label={`Actions for ${r.description}`}
                        triggerClassName="tap flex h-11 w-11 items-center justify-center rounded-lg text-lg text-ink-500 transition hover:bg-paper-100 hover:text-ink-800"
                        actions={[
                          { label: "Edit", onSelect: () => handleEdit(r) },
                          { label: "Duplicate", onSelect: () => handleDuplicate(r) },
                          { label: "History", onSelect: () => setHistoryRecord(r) },
                          { label: "Delete", onSelect: () => handleDelete(r), danger: true },
                        ]}
                      />
                    </div>
                  </div>
                </div>
                {hasRecordSource(r) ? (
                  <RecordSourceLink record={r} search={queryKey} />
                ) : null}
              </div>
            );
          }}
        />
      )}

      {loadingMore ? (
        <InlineLoading className="mt-4">Loading more records…</InlineLoading>
      ) : null}

      {/* Both add modals need a business for the record to belong to, so with
          none they simply do not exist — nothing on this page can open them
          either (see the empty state above). */}
      {selected ? (
        <>
          <RecordHistoryModal
            record={historyRecord}
            businessProfileId={selected.id}
            timeZone={selected.timezone}
            onClose={() => setHistoryRecord(null)}
          />
          <AddExpenseModal
            businessProfileId={selected.id}
            open={addExpenseOpen || editingExpenseId !== null || duplicateExpenseSeed !== null}
            recordId={editingExpenseId ?? undefined}
            duplicateFrom={duplicateExpenseSeed ?? undefined}
            onClose={() => {
              setAddExpenseOpen(false);
              setEditingExpenseId(null);
              setDuplicateExpenseSeed(null);
            }}
            onSaved={() => {
              loadRecords();
              loadFlaggedCount();
            }}
          />
          <AddSalesModal
            businessProfileId={selected.id}
            open={addSalesOpen || editingSalesId !== null || duplicateSalesSeed !== null}
            recordId={editingSalesId ?? undefined}
            duplicateFrom={duplicateSalesSeed ?? undefined}
            onClose={() => {
              setAddSalesOpen(false);
              setEditingSalesId(null);
              setDuplicateSalesSeed(null);
            }}
            onSaved={() => {
              loadRecords();
              loadFlaggedCount();
            }}
          />
        </>
      ) : null}
      <DuplicateReviewModal
        recordId={reviewDuplicate?.id ?? null}
        recordType={reviewDuplicate?.type ?? "expense"}
        open={reviewDuplicate !== null}
        onClose={() => setReviewDuplicate(null)}
        onResolved={() => {
          loadRecords();
          loadFlaggedCount();
        }}
      />
    </div>
  );
}
