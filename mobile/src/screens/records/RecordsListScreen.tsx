import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { UndoImportPanel } from "../../components/UndoImportPanel";
import { InfoTip } from "../../components/InfoTip";
import { AddFundsDialog, FundsList } from "./BusinessFunds";
import { formatMoney } from "../../lib/money";
import { openReviewTab } from "../../lib/flaggedRecordsNavigation";
import { CONTENT_WIDTH } from "../../components/ContentScrollView";
import { barAreaHeight } from "../../components/floatingTabBarLayout";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  AppState,
  Alert as RNAlert,
  Pressable,
  TextInput,
  useWindowDimensions,
  View,
  type ListRenderItem,
} from "react-native";
// Gesture handler's list, not React Native's: every row is a swipeable, and
// only this list lets the handler decide between a vertical scroll and a
// row's horizontal swipe. On the plain list both claim the same drag and the
// scroll stalls. Its RefreshControl keeps pull-to-refresh in that arbitration.
import { FlatList, RefreshControl } from "react-native-gesture-handler";
import { useFocusEffect } from "@react-navigation/native";
import { Button, Callout, CardWash, EmptyState, ErrorNote, FilterPills, Screen, T } from "../../components/ui";
import { cardSurface } from "../../theme/card";
import { RecordExportSheet } from "../../components/RecordExportSheet";
import { businessToday } from "../../lib/businessDate";
import { FutureDatedNotice } from "../../components/FutureDatedNotice";
import { useBusinessProfiles } from "../../context/BusinessProfileContext";
import { api, errorMessage } from "../../lib/api";
import { exportRecordsCsv } from "../../lib/recordExport";
import { ConnectionNotice, FreshnessStatus } from "../../components/ConnectionNotice";
import {
  describeActionFailure,
  describeLoadFailure,
  toLoadFailure,
  type LoadFailure,
} from "../../lib/connectionState";
import { useDebounced } from "../../lib/useDebounced";
import { takeFlash } from "../../lib/flash";
import { SkeletonList } from "../../components/Skeleton";
import { Reveal } from "../../components/Reveal";
import Ionicons from "@expo/vector-icons/Ionicons";
import * as haptics from "../../lib/haptics";
import { needsCategory, recordSourceParams, recordUpdatePath, type ExpenseCategoryStatus, type RecordWithCost as RecordItem } from "../../lib/recordUpdate";
import { TAP, font, radius, space, typeScale } from "../../theme/tokens";
import { useTheme } from "../../context/ThemeContext";
import { EXPENSE_COST_TYPE_LABELS, RECORD_SOURCE_LABELS, type ExpenseCostBehavior, type RecordSource } from "../../lib/types";
import { placeSavedRecord, takeSavedRecord, type SavedRecord } from "../../lib/savedRecordHandoff";
import { RecordCard, type RecordCardPosition } from "./RecordCard";
import { claimNextBatch } from "../../lib/loadMoreGuard";
import { NumberedPagination } from "../../components/NumberedPagination";
import { RecordFilterSheet } from "./RecordFilterSheet";
import { TAP_FLOOR } from "../../components/touchTarget";
import { SOURCE_TILES } from "./recordSources";
import { Mascot } from "../../components/MascotState";
import { plural } from "../../lib/text";
import { useInsight } from "../../lib/useInsight";
import { useImportBatchCollection } from "../../lib/useImportBatchCollection";
import type { FlaggedRecordCounts } from "../../lib/types";
import {
  createServerStateIdentity,
  fetchServerState,
  isServerStateAffected,
  peekServerState,
  subscribeToServerState,
} from "../../lib/serverStateCache";
import type { RecordsScreenProps } from "../../navigation/types";


/**
 * The record-type filter. Module scope so the array is not rebuilt on every
 * keystroke in the search box above it.
 *
 * Labels are written out rather than capitalised from the values at render
 * time: "all" reads better as "All" than as a transformed string, and the
 * value is what the API expects, so the two are allowed to differ.
 */
const RECORD_TYPES = [
  { label: "All", value: "all" },
  { label: "Expense", value: "expense" },
  { label: "Sales", value: "sales" },
  { label: "Funds", value: "funds" },
] as const;

interface RecordPage {
  items: RecordItem[];
  nextCursor: string | null;
}

type RecordSearchQuery = Record<string, string | number | boolean | undefined>;

const isCompleteDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value);

/** "Today · Sat, Oct 10" / "Fri, Oct 9": the heading over each day's records. */
function dayHeading(date: string): string {
  const iso = date.slice(0, 10);
  const label = new Date(`${iso}T00:00:00Z`).toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  return iso === today ? `Today · ${label}` : label;
}

/** One shared empty page, so "no records yet" keeps the same identity between renders. */
const NO_RECORDS: RecordItem[] = [];
const PAGE_SIZE = 10;

function categoryReviewLink(params: RecordsScreenProps<"RecordsList">["route"]["params"], businessId?: number) {
  if (!businessId || params?.businessProfileId !== businessId) return null;
  const { categoryStatus, dateFrom, dateTo } = params;
  if (params.costBehavior !== "UNCLASSIFIED" && categoryStatus !== "undetermined" && categoryStatus !== "determined") return null;
  if (dateFrom === undefined && dateTo === undefined) return params;
  return dateFrom && dateTo && isCompleteDate(dateFrom) && isCompleteDate(dateTo) && dateFrom <= dateTo ? params : null;
}

export function RecordsScreen({ navigation, route }: RecordsScreenProps<"RecordsList">) {
  const t = useTheme();
  const { fontScale } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const { brand, ink } = t;
  const { selected, categories } = useBusinessProfiles();
  // Only the headline number for the review banner; a failure just hides it.
  const flagged = useInsight<FlaggedRecordCounts>(
    "/records/flagged/count",
    { businessProfileId: selected?.id },
    [selected?.id],
    { enabled: Boolean(selected) },
  );
  const selectedBusinessProfileIdRef = useRef<number | null>(selected?.id ?? null);
  selectedBusinessProfileIdRef.current = selected?.id ?? null;
  const [records, setRecords] = useState<RecordItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  // The cursor already asked for at the end of the list; see claimNextBatch.
  const claimedCursor = useRef<string | null>(null);
  const [pageIndex, setPageIndex] = useState(0);
  // The cursor whose batch failed to load. Pauses the automatic fetch so a
  // dead connection is not retried in a loop; "Try again" clears it.
  const [failedCursor, setFailedCursor] = useState<string | null>(null);
  const firstSnapshot = useRef<{ identity: string; data: RecordPage } | null>(null);
  const consumedCursors = useRef(new Set<string>());
  const [keyword, setKeyword] = useState("");
  const reviewLink = categoryReviewLink(route?.params, selected?.id);
  const [type, setType] = useState<"all" | "expense" | "sales">(reviewLink ? "expense" : "all");
  const [fundsView, setFundsView] = useState<number | null>(null);
  const [addingFunds, setAddingFunds] = useState<number | null>(null);
  const [fundsRevision, setFundsRevision] = useState(0);
  const showingFunds = fundsView === selected?.id;
  const [categoryId, setCategoryId] = useState<number | null>(null);
  const [categoryStatus, setCategoryStatus] = useState<ExpenseCategoryStatus | null>(reviewLink?.categoryStatus ?? null);
  const [costBehavior, setCostBehavior] = useState<ExpenseCostBehavior | null>(reviewLink?.costBehavior ?? null);
  const [source, setSource] = useState<RecordSource | null>(null);
  /**
   * Which CSV import to narrow to, and the list to choose from.
   *
   * Only meaningful alongside source === "CSV_UPLOAD", the same rule the web
   * filter follows — and the reason the batches are fetched only once that
   * source is chosen rather than on every visit to Records. Without this a
   * phone could see that a record came from a spreadsheet but never which one,
   * which after a 30,000-row import is most of the question.
   */
  const [importBatchId, setImportBatchId] = useState<number | null>(null);
  const [dateFrom, setDateFrom] = useState(reviewLink?.dateFrom ?? "");
  const [dateTo, setDateTo] = useState(reviewLink?.dateTo ?? "");
  const [showFilters, setShowFilters] = useState(false);
  /** Which whole-period shortcut is in effect, if any. */
  const [rangeLabel, setRangeLabel] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [revalidating, setRevalidating] = useState(false);
  const [loadedIdentity, setLoadedIdentity] = useState<string | null>(null);
  /**
   * A failed DELETE or RESOLVE, as a finished sentence.
   *
   * Kept separate from `loadFailure` below because the two need opposite
   * reassurances: a failed load is about the figures on screen being old, and
   * a failed action is about the record NOT having changed. Collapsing them
   * would attach one of those sentences to the other's failure.
   */
  const [error, setError] = useState<string | null>(null);
  /** A failed search, kept as a descriptor. See lib/connectionState.ts. */
  const [loadFailure, setLoadFailure] = useState<LoadFailure | null>(null);
  const [loadFailureIdentity, setLoadFailureIdentity] = useState<string | null>(null);
  /** When the rows on screen arrived, and the clock the caption is read against. */
  const [loadedAt, setLoadedAt] = useState<number | null>(null);
  const [clock, setClock] = useState(() => Date.now());
  /**
   * The "that worked" line. Two sources feed it: an action completed here
   * (resolving a flag), and an action completed on a screen that then went
   * back to this one (see lib/flash). Both end up in the same Callout, so
   * there is one place a confirmation can appear and one rule for how long.
   */
  const [notice, setNotice] = useState<string | null>(null);
  // The notice whose 4s are up and is fading out; cleared when a new one arrives.
  const [leavingNotice, setLeavingNotice] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  /**
   * The search box is a raw TextInput rather than a `Field` — it has no label
   * and sits inside a card with the type switcher — so it does not inherit
   * `Field`'s focus border and has to carry its own. Same rule as `Field`:
   * colour changes, width does not, so the card below it never shifts.
   */
  const [keywordFocused, setKeywordFocused] = useState(false);
  const scrollRef = useRef<FlatList<RecordItem>>(null);
  const requestVersion = useRef(0);
  const focused = useRef(false);
  const loadedIdentityRef = useRef<string | null>(null);
  loadedIdentityRef.current = loadedIdentity;

  useEffect(() => () => {
    selectedBusinessProfileIdRef.current = null;
    requestVersion.current += 1;
  }, []);

  // Typing "groceries" used to fire nine requests, each racing the last.
  const debouncedKeyword = useDebounced(keyword);
  const searchTerm = keyword ? debouncedKeyword : "";
  const { front: importFront, collection: importCollection } = useImportBatchCollection(selected?.id, source === "CSV_UPLOAD");
  const importState = importCollection.read();
  const importBatches = importState.items;
  const importError = importFront.error ?? importState.error;

  const buildQuery = useCallback(
    (cursor?: string): RecordSearchQuery => ({
      businessProfileId: selected?.id,
      type,
      keyword: searchTerm || undefined,
      categoryId: categoryId ?? undefined,
      categoryStatus: type === "sales" ? undefined : categoryStatus ?? undefined,
      costBehavior: type === "sales" ? undefined : costBehavior ?? undefined,
      source: source ?? undefined,
      importBatchId: source === "CSV_UPLOAD" && importBatchId ? importBatchId : undefined,
      dateFrom: isCompleteDate(dateFrom) ? dateFrom : undefined,
      dateTo: isCompleteDate(dateTo) ? dateTo : undefined,
      limit: 100,
      cursor,
    }),
    [selected?.id, type, searchTerm, categoryId, categoryStatus, costBehavior, source, importBatchId, dateFrom, dateTo],
  );

  const currentQuery = useMemo(() => buildQuery(), [buildQuery]);

  /** The export sheet: what kind, which period. See RecordExportSheet. */
  const [exportOpen, setExportOpen] = useState(false);

  /** A CSV for `query`, handed to the share sheet. */
  const exportCsv = useCallback(async (query: Record<string, string | number | boolean | undefined>, name?: string) => {
    setExporting(true);
    setExportError(null);
    try {
      await exportRecordsCsv(query, name);
      setNotice("Your file is ready.");
    } catch (err) {
      setExportError(`Couldn't export. ${errorMessage(err)}`);
    } finally {
      setExporting(false);
    }
  }, []);
  const currentIdentity = useMemo(
    () => createServerStateIdentity("/records/search", currentQuery),
    [currentQuery],
  );
  const cachedCurrent = loadedIdentity === currentIdentity
    ? null
    : peekServerState<RecordPage>("/records/search", currentQuery);
  const currentPage = loadedIdentity === currentIdentity
    ? { items: records, nextCursor }
    : cachedCurrent?.data ?? null;
  const loadedRecords = currentPage?.items ?? NO_RECORDS;
  const loadedRecordsRef = useRef<RecordItem[]>(loadedRecords);
  loadedRecordsRef.current = loadedRecords;
  const visibleNextCursor = currentPage?.nextCursor ?? null;
  const visibleLoadedAt = loadedIdentity === currentIdentity ? loadedAt : cachedCurrent?.updatedAt ?? null;
  // A record just saved from an add form, shown in place until a page loaded
  // after the save arrives. Only on the unfiltered list (or its own type chip):
  // matching a search or filter here would be the server's job done twice.
  const [justSaved, setJustSaved] = useState<SavedRecord | null>(null);
  const showsSaved = justSaved !== null
    && justSaved.record.businessProfileId === selected?.id
    && (type === "all" || type === justSaved.record.type)
    && !searchTerm && !categoryStatus && categoryId == null && costBehavior == null && !source && !isCompleteDate(dateFrom) && !isCompleteDate(dateTo)
    && (visibleLoadedAt === null || visibleLoadedAt < justSaved.at);
  // Every loaded batch, in one continuous list; the next batch loads as the end comes into view.
  const listedRecords = (showsSaved && placeSavedRecord(loadedRecords, justSaved.record, visibleNextCursor !== null)) || loadedRecords;
  // Ten records a page, numbered; reaching the last loaded page fetches the next batch.
  const loadedPageCount = Math.max(1, Math.ceil(listedRecords.length / PAGE_SIZE));
  const visiblePageIndex = Math.min(pageIndex, loadedPageCount - 1);
  // Memoised: it is the list's data and extraData, so a fresh slice would
  // re-render every card on each keystroke, load flag and clock tick.
  const visibleRecords = useMemo(
    () => listedRecords.slice(visiblePageIndex * PAGE_SIZE, (visiblePageIndex + 1) * PAGE_SIZE),
    [listedRecords, visiblePageIndex],
  );
  const visibleRecordsRef = useRef<RecordItem[]>(visibleRecords);
  visibleRecordsRef.current = visibleRecords;
  const visibleLoadFailure = loadFailureIdentity === currentIdentity ? loadFailure : null;
  const switchingQuery = !currentPage && loadedIdentity !== currentIdentity;

  const load = useCallback(
    async (isRefresh = false, cursor?: string, append = false): Promise<boolean> => {
      if (!selected) return false;
      const request = ++requestVersion.current;
      const query = buildQuery(cursor);
      const identity = createServerStateIdentity("/records/search", buildQuery());
      const cached = peekServerState<RecordPage>("/records/search", query);
      const anchor = firstSnapshot.current;
      const hasVisiblePage = loadedIdentityRef.current === identity || cached !== null;
      const applyPage = (page: RecordPage, updatedAt: number) => {
        if (append) {
          if (firstSnapshot.current !== anchor) return;
          if (!cursor || page.nextCursor === cursor || (page.nextCursor !== null && consumedCursors.current.has(page.nextCursor))) throw new Error("More records could not be loaded. Refresh your records and try again.");
          consumedCursors.current.add(cursor);
          setRecords((previous) => {
            const seen = new Set(previous.map((item) => `${item.type}:${item.id}`));
            return [...previous, ...page.items.filter((item) => {
              const key = `${item.type}:${item.id}`;
              if (seen.has(key)) return false;
              seen.add(key);
              return true;
            })];
          });
          setNextCursor(page.nextCursor);
        } else if (isRefresh || firstSnapshot.current?.identity !== identity || firstSnapshot.current.data !== page) {
          const seen = new Set<string>();
          const items = page.items.filter((item) => {
            const key = `${item.type}:${item.id}`;
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
          });
          const changedQuery = firstSnapshot.current?.identity !== identity;
          firstSnapshot.current = { identity, data: page };
          consumedCursors.current = new Set();
          claimedCursor.current = null;
          setRecords(items);
          setNextCursor(page.nextCursor);
          // A new search or filter starts at the top of its results.
          if (changedQuery) {
            setPageIndex(0);
            scrollRef.current?.scrollToOffset({ offset: 0, animated: false });
          }
        }
        setLoadedIdentity(identity);
        setLoadedAt(updatedAt);
        setLoadFailure(null);
        setLoadFailureIdentity(null);
        setFailedCursor(null);
      };
      setError(null);
      setClock(Date.now());
      if (isRefresh) setRefreshing(true);
      else if (append) setLoadingMore(true);
      else if (hasVisiblePage) setRevalidating(true);
      else setLoading(true);
      try {
        if (!append && cached && (!isRefresh || loadedIdentityRef.current !== identity)) applyPage(cached.data, cached.updatedAt);
        if (!isRefresh && !append && cached && !cached.stale) {
          if (request !== requestVersion.current) return false;
          return true;
        }
        const result = await fetchServerState<RecordPage>({
          path: "/records/search", query,
          fetcher: () => api.get<RecordPage>("/records/search", query), force: isRefresh || append,
        });
        if (request !== requestVersion.current || (append && firstSnapshot.current !== anchor)) return false;
        applyPage(result.data, result.updatedAt);
        return true;
      } catch (err) {
        if (request !== requestVersion.current) return false;
        if (append) {
          setFailedCursor(cursor ?? null);
          setError(describeActionFailure(toLoadFailure(err), "Your loaded records are unchanged.", "read"));
        }
        else { setLoadFailure(toLoadFailure(err)); setLoadFailureIdentity(identity); }
        return false;
      } finally {
        if (request === requestVersion.current) {
          setLoading(false); setRefreshing(false); setRevalidating(false); setLoadingMore(false);
        }
      }
    },
    [selected, buildQuery],
  );

  useEffect(() => {
    setPageIndex((current) => Math.min(current, loadedPageCount - 1));
  }, [loadedPageCount]);

  // Reaching the last loaded page fetches the next batch, once per cursor. Not
  // while another read is in flight (the cursor may belong to results being
  // replaced), nor after a failed batch: that waits for "Try again".
  const readInFlight = loading || loadingMore || refreshing || revalidating || switchingQuery;
  const onLastLoadedPage = loadedRecords.length > 0 && visiblePageIndex === loadedPageCount - 1;
  useEffect(() => {
    if (!onLastLoadedPage || failedCursor === visibleNextCursor) return;
    if (claimNextBatch(claimedCursor, visibleNextCursor, readInFlight)) void load(false, visibleNextCursor, true);
  }, [onLastLoadedPage, failedCursor, visibleNextCursor, readInFlight, load]);

  const changePage = (targetPage: number) => {
    setPageIndex(Math.max(0, Math.min(targetPage, loadedPageCount - 1)));
    scrollRef.current?.scrollToOffset({ offset: 0, animated: true });
  };

  const activeFilters =
    (categoryId !== null ? 1 : 0) +
    (categoryStatus ? 1 : 0) +
    (costBehavior !== null ? 1 : 0) +
    (source !== null ? 1 : 0) +
    (importBatchId !== null ? 1 : 0) +
    (isCompleteDate(dateFrom) ? 1 : 0) +
    (isCompleteDate(dateTo) ? 1 : 0);

  /** The filters that are on, as removable chips. A date range is one chip, however many ends it has. */
  const filterChips: { key: string; label: string; remove: () => void }[] = [];
  const chosenCategory = categories.find((c) => c.id === categoryId);
  if (categoryStatus) filterChips.push({
    key: "category-status",
    label: categoryStatus === "undetermined" ? "Needs category" : "Has category",
    remove: () => setCategoryStatus(null),
  });
  if (chosenCategory) filterChips.push({ key: "category", label: chosenCategory.name, remove: () => setCategoryId(null) });
  if (costBehavior) {
    filterChips.push({ key: "cost-type", label: `Cost type: ${EXPENSE_COST_TYPE_LABELS[costBehavior]}`, remove: () => setCostBehavior(null) });
  }
  if (source) {
    filterChips.push({
      key: "source",
      label: SOURCE_TILES.find((tile) => tile.value === source)?.label ?? RECORD_SOURCE_LABELS[source],
      remove: () => {
        setSource(null);
        setImportBatchId(null);
      },
    });
  }
  const chosenBatch = importBatches.find((b) => b.id === importBatchId);
  if (importBatchId !== null) {
    filterChips.push({ key: "batch", label: chosenBatch?.title ?? "One import", remove: () => setImportBatchId(null) });
  }
  if (isCompleteDate(dateFrom) || isCompleteDate(dateTo)) {
    filterChips.push({
      key: "dates",
      label: rangeLabel ?? `${isCompleteDate(dateFrom) ? dateFrom : "…"} – ${isCompleteDate(dateTo) ? dateTo : "…"}`,
      remove: () => {
        setDateFrom("");
        setDateTo("");
        setRangeLabel(null);
      },
    });
  }

  // Read from state rather than the chips: the type pills make no chip, and a stale category id can be on with no chip.
  const filtersActive = type !== "all" || activeFilters > 0;

  function selectType(nextType: typeof type | "funds") {
    if (nextType === "funds") {
      setFundsView(selected?.id ?? null);
      return;
    }
    setFundsView(null);
    setType(nextType);
    if (nextType === "sales") {
      setCategoryStatus(null);
      setCategoryId(null);
      setCostBehavior(null);
    }
  }

  function selectCategoryStatus(status: ExpenseCategoryStatus | null) {
    setCategoryStatus(status);
    if (status === "undetermined") {
      setCategoryId(null);
      setCostBehavior(null);
    } else if (status === "determined" && chosenCategory && needsCategory(chosenCategory.name)) {
      setCategoryId(null);
    }
  }

  function clearFilters() {
    setCategoryStatus(null);
    setCategoryId(null);
    setCostBehavior(null);
    setSource(null);
    // Cleared with the rest. Left behind it would keep scoping the list to one
    // import while the sheet says no filters are active — and its own control
    // is hidden the moment the source goes, so there would be nothing on screen
    // to turn it off with.
    setImportBatchId(null);
    setDateFrom("");
    setDateTo("");
    setRangeLabel(null);
  }

  useFocusEffect(
    useCallback(() => {
      if (!selected) return;
      const handed = takeSavedRecord(selected.id);
      if (handed) {
        setFundsView(null);
        setJustSaved(handed);
      }
    }, [selected]),
  );

  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      void load();
      return () => {
        focused.current = false;
        requestVersion.current += 1;
      };
    }, [load]),
  );

  useEffect(() => {
    let previousState = AppState.currentState ?? "";
    const subscription = AppState.addEventListener("change", (nextState) => {
      const returningToForeground =
        /inactive|background/.test(previousState) && nextState === "active";
      previousState = nextState;
      if (!returningToForeground || !focused.current) return;

      const cached = peekServerState<RecordPage>("/records/search", currentQuery);
      if (!cached || cached.stale) void load();
    });
    return () => subscription.remove();
  }, [currentQuery, load]);

  useEffect(
    () =>
      subscribeToServerState((event) => {
        if (event.type === "clear") {
          requestVersion.current += 1;
          setRecords([]);
          setNextCursor(null);
          claimedCursor.current = null;
          setPageIndex(0);
          firstSnapshot.current = null;
          consumedCursors.current = new Set();
          setLoadedIdentity(null);
          setLoadedAt(null);
          setLoadFailure(null);
          setLoadFailureIdentity(null);
          setLoading(true);
          return;
        }
        if (
          focused.current &&
          isServerStateAffected("/records/search", currentQuery, event)
        ) {
          void load();
        }
      }),
    [currentQuery, load],
  );

  /*
   * Filters can come from History, Categories, or an Ask FinSight answer.
   *
   * Consumed ONCE and then cleared. React Navigation keeps params on the route
   * until something replaces them, so without the clear this screen would
   * silently re-apply the category filter every time the owner came back to
   * it, including after they had deliberately cleared it — a list quietly
   * hiding records with no visible cause.
   *
   * History and missing-category links open the matching list immediately.
   */
  useFocusEffect(
    useCallback(() => {
      const params = route?.params;
      if (params?.categoryStatus || params?.costBehavior || (params?.businessProfileId !== undefined && params.businessProfileId !== selected?.id)) {
        if (reviewLink) {
          clearFilters();
          setKeyword("");
          setFundsView(null);
          setType("expense");
          setCategoryStatus(reviewLink.categoryStatus ?? null);
          setCostBehavior(reviewLink.costBehavior ?? null);
          setDateFrom(reviewLink.dateFrom ?? "");
          setDateTo(reviewLink.dateTo ?? "");
          setShowFilters(false);
        }
        navigation.setParams({
          businessProfileId: undefined, categoryStatus: undefined, costBehavior: undefined, type: undefined, dateFrom: undefined,
          dateTo: undefined, keyword: undefined, categoryId: undefined, importBatchId: undefined,
        });
        navigation.getParent()?.setParams({ screen: undefined, params: undefined });
        return;
      }
      const incomingBatch = route?.params?.importBatchId;
      if (route?.params?.addFunds && selected?.id) {
        setAddingFunds(selected.id);
        navigation.setParams({ addFunds: undefined });
        navigation.getParent()?.setParams({ screen: undefined, params: undefined });
      }
      if (incomingBatch || route?.params?.categoryId || route?.params?.dateFrom) {
        setFundsView(null);
        setCategoryStatus(null);
      }
      if (typeof incomingBatch === "number" && Number.isSafeInteger(incomingBatch) && incomingBatch > 0) {
        setType("all");
        setKeyword("");
        setCategoryId(null);
        setCostBehavior(null);
        setDateFrom("");
        setDateTo("");
        setRangeLabel(null);
        setSource("CSV_UPLOAD");
        setImportBatchId(incomingBatch);
        setShowFilters(false);
        navigation.setParams?.({ importBatchId: undefined, businessProfileId: undefined });
        navigation.getParent?.()?.setParams?.({ screen: undefined, params: undefined });
      }
      // An Ask FinSight answer's "Open … records": a date span, maybe a category or word.
      const incomingFrom = route?.params?.dateFrom;
      const incomingTo = route?.params?.dateTo;
      if (typeof incomingFrom === "string" && typeof incomingTo === "string" && isCompleteDate(incomingFrom) && isCompleteDate(incomingTo)) {
        setDateFrom(incomingFrom);
        setDateTo(incomingTo);
        setRangeLabel(null);
        const word = route?.params?.keyword;
        if (typeof word === "string") setKeyword(word.slice(0, 60));
        if (route?.params?.type) setType(route.params.type);
        setCostBehavior(null);
        if (route?.params?.categoryId === undefined) setCategoryId(null);
        setShowFilters(true);
        navigation.setParams({ dateFrom: undefined, dateTo: undefined, keyword: undefined, type: undefined });
        navigation.getParent()?.setParams({ screen: undefined, params: undefined });
      }
      const incoming = route?.params?.categoryId;
      if (incoming === undefined) return;
      setCategoryId(incoming);
      setCostBehavior(null);
      if (route?.params?.type) setType(route.params.type);
      setShowFilters(true);
      navigation.setParams({ categoryId: undefined, type: undefined });
      /*
       * The TAB's params too, not just this screen's — they are different
       * routes and only this one has been consumed.
       *
       * Insights reaches this filter with
       * `navigate("Records", { screen: "RecordsList", params: { categoryId } })`,
       * which is the only form that crosses tabs, and that directive sticks
       * to the Records TAB route. bottom-tabs replays a tab's stored params
       * on every later press of it, so without this the owner's next tap on
       * Records — days later, from another tab — silently re-applies a
       * category filter they set once from a chart.
       */
      navigation.getParent()?.setParams({ screen: undefined, params: undefined });
    }, [route?.params, reviewLink, selected?.id, navigation]),
  );

  // Collected on focus rather than from a route param because the screens that
  // leave one all return here via goBack(), which carries nothing. Dropping the
  // notice on blur means a confirmation never outlives the visit it belongs to.
  useFocusEffect(
    useCallback(() => {
      const handed = takeFlash();
      if (handed) {
        setLeavingNotice(null);
        setNotice(handed);
      }
      return () => setNotice(null);
    }, []),
  );

  // The timer hangs off the notice itself, so it is cancelled by the same
  // clearing that blur and unmount already do — it cannot fire into a screen
  // that has gone away.
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setLeavingNotice(notice), 4000);
    return () => clearTimeout(timer);
  }, [notice]);

  /**
   * Deleting from a swipe still asks first.
   *
   * The gesture only reveals the button; this is the second gate. A record is
   * evidence for figures on every other screen, and a mis-swipe while
   * scrolling must not be able to destroy one.
   */
  const confirmDelete = useCallback((record: RecordItem) => {
    RNAlert.alert(
      "Delete this record?",
      `"${record.description}" will be removed. This cannot be undone.`,
      [
        { text: "Keep it", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: async () => {
            if (selectedBusinessProfileIdRef.current !== record.businessProfileId) return;
            // Optimistic: the row leaves immediately and comes back if the
            // server refuses, rather than the owner watching a spinner over a
            // row they have already decided about.
            const previous = loadedRecordsRef.current;
            setRecords((rows) => rows.filter((x) => !(x.type === record.type && x.id === record.id)));
            try {
              await api.delete(
                recordUpdatePath(record.type, record.id),
                undefined,
                { cacheScope: { businessProfileId: record.businessProfileId } },
              );
              haptics.committed();
            } catch (err) {
              if (selectedBusinessProfileIdRef.current !== record.businessProfileId) return;
              setRecords((rows) => {
                if (rows.some((item) => item.type === record.type && item.id === record.id)) return rows;
                const restored = [...rows];
                const position = previous.findIndex((item) => item.type === record.type && item.id === record.id);
                restored.splice(Math.max(0, Math.min(position, restored.length)), 0, record);
                return restored;
              });
              setError(describeActionFailure(toLoadFailure(err), "The record is still in your books."));
              haptics.failed();
            }
          },
        },
      ],
    );
  }, []);

  /** Clears a flag from the list, without a trip to the review screen. */
  const resolve = useCallback(async (record: RecordItem) => {
    if (selectedBusinessProfileIdRef.current !== record.businessProfileId) return;
    const previous = loadedRecordsRef.current.find((item) => item.type === record.type && item.id === record.id) ?? record;
    setRecords((rows) =>
      rows.map((x) =>
        x.type === record.type && x.id === record.id
          ? { ...x, reviewStatus: "Reviewed" as const, duplicateStatus: "Not a Duplicate" as const }
          : x,
      ),
    );
    try {
      await api.patch(recordUpdatePath(record.type, record.id), {
        duplicateStatus: "Not a Duplicate",
        reviewStatus: "Reviewed",
      }, { cacheScope: { businessProfileId: record.businessProfileId } });
      if (selectedBusinessProfileIdRef.current !== record.businessProfileId) return;
      haptics.succeeded();
      // This one stays on the list, so it needs no hand-off — the same Callout,
      // set directly.
      setNotice("Marked reviewed and not a duplicate.");
    } catch (err) {
      if (selectedBusinessProfileIdRef.current !== record.businessProfileId) return;
      setRecords((rows) => rows.map((item) => item.type === record.type && item.id === record.id ? previous : item));
      setError(describeActionFailure(toLoadFailure(err), "The record's flags are unchanged."));
      haptics.failed();
    }
  }, []);

  const categoriesById = useMemo(
    () => new Map(categories.map((category) => [category.id, category])),
    [categories],
  );
  const openRecord = useCallback((record: RecordItem) => navigation.navigate("EditRecord", { record }), [navigation]);
  const openSource = useCallback((params: NonNullable<ReturnType<typeof recordSourceParams>>) => {
    navigation.navigate("RecordSourceDetails", params);
  }, [navigation]);
  const justSavedKey = justSaved?.record;
  const renderRecord = useCallback<ListRenderItem<RecordItem>>(
    ({ item, index }) => {
      const dayKey = item.date.slice(0, 10);
      const startsDay = index === 0 || visibleRecordsRef.current[index - 1]?.date.slice(0, 10) !== dayKey;
      const endsDay = visibleRecordsRef.current[index + 1]?.date.slice(0, 10) !== dayKey;
      const category = item.categoryId === undefined ? undefined : categoriesById.get(item.categoryId);
      const unassigned = category && needsCategory(category.name);
      // One card per day, like a statement — see RecordCardPosition.
      const position: RecordCardPosition = startsDay ? (endsDay ? "solo" : "first") : endsDay ? "last" : "middle";
      return (
        <>
        {startsDay ? (
          <T
            accessibilityRole="header"
            style={{
              marginTop: index === 0 ? 0 : space.xl,
              marginBottom: space.sm,
              fontSize: typeScale.label,
              fontFamily: font.sansMedium,
              color: t.textMuted,
            }}
          >
            {dayHeading(item.date)}
          </T>
        ) : null}
        <RecordRow
          item={item}
          categoryName={unassigned ? "Needs category" : category?.name ?? "—"}
          costType={category && !unassigned ? EXPENSE_COST_TYPE_LABELS[item.costBehaviorSnapshot ?? category.costBehavior ?? "UNCLASSIFIED"] : undefined}
          onOpen={openRecord}
          onViewSource={openSource}
          onDelete={confirmDelete}
          onResolve={resolve}
          position={position}
          highlight={item.id === justSavedKey?.id && item.type === justSavedKey.type}
        />
        </>
      );
    },
    [categoriesById, confirmDelete, openRecord, openSource, resolve, t, justSavedKey],
  );

  if (!selected) {
    return (
      <Screen>
        <View style={{ padding: space.lg }}>
          <EmptyState title="Set up a business first" body="Records belong to a business profile." />
        </View>
      </Screen>
    );
  }

  /*
   * `hasData` is `records.length > 0`, NOT "a load has succeeded before".
   *
   * The two differ on a filter that legitimately matches nothing and then
   * fails to refresh, and the row count is the honest one: there is nothing on
   * screen to describe as stale, so the notice must be the one that explains a
   * blank list rather than the one that ages the figures on it.
   */
  const loadNotice = describeLoadFailure(visibleLoadFailure, {
    hasData: visibleRecords.length > 0,
    lastUpdatedAt: visibleLoadedAt,
    now: clock,
    subject: "your records",
  });

  return (
    <Screen safeTop>
      <FlatList<RecordItem>
        style={{ width: "100%", maxWidth: CONTENT_WIDTH, alignSelf: "center" }}
        ref={scrollRef}
        testID="records-list"
        data={showingFunds ? NO_RECORDS : visibleRecords}
        renderItem={renderRecord}
        // Each row reads its neighbours (day header above it, group edges
        // around it), so a delete or an edit to a neighbour must re-render it.
        extraData={visibleRecords}
        keyExtractor={(item) => `${item.type}-${item.id}`}
        initialNumToRender={10}
        maxToRenderPerBatch={8}
        windowSize={7}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentContainerStyle={{ padding: space.lg, paddingTop: space.md, paddingBottom: space.xxl * 2 + barAreaHeight(insets.bottom, fontScale) }}
        refreshControl={
          <RefreshControl
            refreshing={!showingFunds && refreshing}
            onRefresh={() => { if (showingFunds) setFundsRevision(value => value + 1); else void load(true); }}
            tintColor={brand[600]}
          />
        }
        ListHeaderComponent={
          <>
        <View style={{ flexDirection: "row", alignItems: "center", marginBottom: space.lg }}>
          <T accessibilityRole="header" variant="title" numberOfLines={2} style={{ fontFamily: font.display, fontSize: typeScale.subpageTitle, lineHeight: 29 }}>
            Records
          </T>
          <InfoTip title="Available funds" label="What are available funds?">
            <T>Available funds are the money you set aside for your business.</T>
            <T>Your recovery target shows how much you need to sell this month to cover operating costs.</T>
          </InfoTip>
        </View>

        {selected ? (
          <FutureDatedNotice
            businessProfileId={selected.id}
            onOpen={(record) => navigation.navigate("EditRecord", { record })}
            style={{ marginBottom: space.md }}
          />
        ) : null}

        {flagged.data && flagged.data.total > 0 ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${flagged.data.total} ${flagged.data.total === 1 ? "record needs" : "records need"} a quick check. Review`}
            onPress={() => openReviewTab(navigation)}
            style={({ pressed }) => ({
              flexDirection: "row",
              alignItems: "center",
              gap: space.md,
              marginBottom: space.md,
              paddingVertical: space.sm,
              paddingRight: space.md,
              paddingLeft: space.sm,
              ...cardSurface(t),
              opacity: pressed ? 0.85 : 1,
            })}
          >
            <CardWash />
            <Mascot state="possibleDuplicate" size={52} />
            <View style={{ flex: 1 }}>
              <T style={{ fontSize: typeScale.bodySm, fontFamily: font.sansSemibold, color: t.textPrimary }}>
                {`${flagged.data.total} ${flagged.data.total === 1 ? "record needs" : "records need"} a quick check`}
              </T>
              <T variant="caption">{[flagged.data.expenses > 0 ? plural(flagged.data.expenses, "expense") : null, flagged.data.sales > 0 ? plural(flagged.data.sales, "sale") : null].filter(Boolean).join(" · ")}</T>
            </View>
            <T style={{ fontSize: typeScale.label, fontFamily: font.sansSemibold, color: t.brandText }}>Review ›</T>
          </Pressable>
        ) : null}

        {notice ? (
          <Reveal style={{ marginBottom: space.md }} leaving={leavingNotice === notice} onLeft={() => setNotice(null)}>
            <Callout tone="info">{notice}</Callout>
          </Reveal>
        ) : null}

        <View style={{ marginBottom: space.md }}>
          <FilterPills options={RECORD_TYPES} value={showingFunds ? "funds" : type} onChange={selectType} />
        </View>
        {!showingFunds ? <>
        <View style={{ marginBottom: space.lg, gap: space.md }}>
          <View style={{ flexDirection: "row", gap: space.sm }}>
            <View
              style={{
                flex: 1,
                flexDirection: "row",
                alignItems: "center",
                gap: space.sm,
                minHeight: TAP + 4,
                borderWidth: 1,
                borderColor: keywordFocused ? brand[600] : t.cardEdge,
                borderRadius: radius.full,
                paddingHorizontal: space.lg,
                backgroundColor: t.surface,
              }}
            >
              <Ionicons name="search" size={18} color={t.textMuted} />
              <TextInput
                value={keyword}
                onChangeText={setKeyword}
                placeholder="Search records"
                placeholderTextColor={ink[400]}
                accessibilityLabel="Search descriptions"
                // The list filters as you type, so there is nothing for the return
                // key to submit — "search" just closes the keyboard over the
                // results the box has already produced.
                returnKeyType="search"
                onFocus={() => setKeywordFocused(true)}
                onBlur={() => setKeywordFocused(false)}
                style={{ flex: 1, minHeight: TAP_FLOOR, fontFamily: font.sans, fontSize: typeScale.body, color: ink[900] }}
              />
              {/* Clearing a search should not mean fourteen taps on backspace. */}
              {keyword ? (
                <Pressable
                  onPress={() => setKeyword("")}
                  accessibilityRole="button"
                  accessibilityLabel="Clear the search"
                  style={({ pressed }) => ({ minWidth: TAP_FLOOR, minHeight: TAP_FLOOR, alignItems: "center", justifyContent: "center", opacity: pressed ? 0.7 : 1 })}
                >
                  <Ionicons name="close-circle-outline" size={18} color={ink[300]} />
                </Pressable>
              ) : null}
            </View>
            {/*
              The filters live in a sheet behind this button rather than in a
              panel above the list: sixteen category chips opened inline used
              to fill the screen before a single record showed. Solid with a
              count while any filter is on, so a filtered list never passes
              for the whole one.
            */}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={filterChips.length > 0 ? `Filters, ${filterChips.length} on` : "Filters"}
              onPress={() => setShowFilters(true)}
              style={({ pressed }) => ({
                width: TAP + 4,
                minHeight: TAP + 4,
                alignItems: "center",
                justifyContent: "center",
                borderRadius: radius.full,
                backgroundColor: filterChips.length > 0 ? t.brandFill : t.selectFill,
                opacity: pressed ? 0.85 : 1,
              })}
            >
              <Ionicons name="filter" size={20} color={filterChips.length > 0 ? t.onBrandFill : t.onSelectFill} />
              {filterChips.length > 0 ? (
                <View style={{ position: "absolute", top: -6, right: -6, minWidth: 22, height: 22, paddingHorizontal: 5, borderRadius: 11, alignItems: "center", justifyContent: "center", backgroundColor: t.brandHeading, borderWidth: 2, borderColor: t.surfaceSunken }}>
                  {/* An explicit line box: the inherited 22pt one is taller than this badge, and Android clips to it. */}
                  <T style={{ fontSize: typeScale.micro, lineHeight: 14, fontFamily: font.sansSemibold, color: t.onBrandFill, includeFontPadding: false, textAlignVertical: "center" }}>{filterChips.length}</T>
                </View>
              ) : null}
            </Pressable>
          </View>

          {/* What is filtered, each one removable, only while something is. */}
          {filterChips.length > 0 ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space.xs }}>
              {filterChips.map((chip) => (
                <Pressable
                  key={chip.key}
                  accessibilityRole="button"
                  accessibilityLabel={`Remove filter: ${chip.label}`}
                  onPress={chip.remove}
                  // The press area meets the floor; the pill inside keeps its compact look.
                  style={{ minHeight: TAP_FLOOR, justifyContent: "center" }}
                >
                  {({ pressed }) => (
                    <View
                      style={{
                        minHeight: 34,
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 6,
                        paddingLeft: space.md,
                        paddingRight: space.sm,
                        borderRadius: radius.full,
                        borderWidth: 1,
                        borderColor: t.brandBorder,
                        backgroundColor: pressed ? t.brandBorder : t.brandSurface,
                      }}
                    >
                      <T style={{ fontSize: typeScale.label, fontFamily: font.sansSemibold, color: t.brandText }}>{chip.label}</T>
                      <Ionicons name="close" size={14} color={t.brandText} />
                    </View>
                  )}
                </Pressable>
              ))}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Clear all filters"
                onPress={clearFilters}
                style={({ pressed }) => ({ minHeight: TAP_FLOOR, justifyContent: "center", paddingHorizontal: space.xs, opacity: pressed ? 0.7 : 1 })}
              >
                <T style={{ fontSize: typeScale.label, fontFamily: font.sansSemibold, color: t.textSecondary }}>Clear all</T>
              </Pressable>
            </View>
          ) : null}

          {selected && source === "CSV_UPLOAD" && importBatchId !== null ? (
            <UndoImportPanel key={importBatchId} batchId={importBatchId} businessProfileId={selected.id} onUndone={() => { void load(true); }} />
          ) : null}

          {exportError ? <ErrorNote>{exportError}</ErrorNote> : null}
          {selected ? (
            <RecordExportSheet
              visible={exportOpen}
              onClose={() => setExportOpen(false)}
              businessProfileId={selected.id}
              businessName={selected.name}
              today={businessToday(selected.timezone)}
              filteredQuery={filtersActive || searchTerm ? { ...currentQuery, limit: undefined, cursor: undefined } : null}
              onExport={(query, name) => { setExportOpen(false); void exportCsv(query, name); }}
            />
          ) : null}
        </View>

        <RecordFilterSheet
          visible={showFilters}
          onClose={() => setShowFilters(false)}
          values={{ categoryId, categoryStatus, costBehavior, source, importBatchId, dateFrom, dateTo, rangeLabel }}
          categories={categoryStatus === "determined" ? categories.filter(c => !needsCategory(c.name)) : categories}
          importBatches={importBatches}
          importLoading={importFront.loading || importState.loading}
          importError={importError}
          hasMoreImports={Boolean(importState.cursor)}
          onMoreImports={() => void importCollection.loadNext()}
          onRetryImports={() => { if (importState.error && importState.cursor) void importCollection.loadNext(); else void importFront.load(); }}
          onCategory={setCategoryId}
          onCategoryStatus={type === "sales" ? undefined : selectCategoryStatus}
          onCostBehavior={type === "sales" ? undefined : setCostBehavior}
          onEditCategories={() => navigation.navigate("Categories")}
          onSource={(next) => {
            setSource(next);
            // Cleared with the source it belongs to — a batch left selected
            // under "Any" would scope the list by a filter no longer on screen.
            if (next !== "CSV_UPLOAD") setImportBatchId(null);
          }}
          onImportBatch={setImportBatchId}
          onDates={(from, to, label) => {
            setDateFrom(from);
            setDateTo(to);
            setRangeLabel(label);
          }}
          onClear={clearFilters}
          activeCount={activeFilters}
          exporting={exporting}
          onExport={visibleRecords.length > 0 || filterChips.length > 0 ? () => {
            setShowFilters(false);
            // shortcut: waits out the filter sheet's fade, because iOS drops a modal opened while another is closing; use the Modal's onDismiss if 300ms proves short on a device.
            setTimeout(() => setExportOpen(true), 300);
          } : undefined}
        />

        {error ? <ErrorNote>{error}</ErrorNote> : null}

        <ConnectionNotice
          notice={loadNotice}
          onRetry={() => load(true)}
          busy={refreshing || revalidating}
          style={{ marginBottom: space.md }}
        />

        {/* The list is laid out by each card's own margin rather than a gap on
            the container, so this carries its own. */}
        {visibleRecords.length > 0 ? (
          <FreshnessStatus
            // No "Updated …" line on Records; only "Refreshing…" while a reload runs.
            refreshing={refreshing || revalidating}
            style={{ marginBottom: space.sm }}
          />
        ) : null}
        </> : null}
          </>
        }
        ListEmptyComponent={
          showingFunds ? (
            <FundsList key={`${selected.id}:${fundsRevision}`} businessProfileId={selected.id} today={businessToday(selected.timezone)} />
          ) : loading || switchingQuery ? (
          <SkeletonList />
        ) : visibleLoadFailure ? (
          /*
            THE BUG THIS BRANCH FIXES. A search that failed left `records`
            empty, which fell through to the empty state below — so an owner
            whose wifi dropped was told "No sales or expenses yet"
            about books that were fine. Being told your records are gone is not
            a cosmetic error; it is the sentence that makes someone re-enter a
            month of expenses. The notice above already says what happened and
            offers the retry, so this branch draws nothing more.
          */
          undefined
        ) : (
          filtersActive ? (
            <EmptyState
              title="No records match these filters"
              body="Try fewer filters, or clear them to see every record."
              action={<Button title="Clear filters" variant="secondary" onPress={() => { clearFilters(); setKeyword(""); setType("all"); }} />}
            />
          ) : searchTerm ? (
            <EmptyState
              title="No records match that search"
              body="Try a different word, or clear the search box."
              action={<Button title="Clear search" variant="secondary" onPress={() => setKeyword("")} />}
            />
          ) : (
            <EmptyState
              title="No sales or expenses yet"
              body="Add a sale or expense to start tracking. You can find money set aside for your business under Funds."
              action={<Button title="Add your first expense" variant="primary" onPress={() => navigation.navigate("AddExpense")} />}
            />
          )
        )
        }
        ListFooterComponent={
          !showingFunds && visibleRecords.length > 0 ? (
            <View style={{ marginTop: space.md, gap: space.sm }}>
              <NumberedPagination page={visiblePageIndex} totalPages={loadedPageCount} reachablePages={loadedPageCount} busy={loadingMore || refreshing || revalidating} available={!switchingQuery} hasNext={visiblePageIndex + 1 < loadedPageCount} onPage={changePage} onNext={() => changePage(visiblePageIndex + 1)} />
              {visibleNextCursor && failedCursor === visibleNextCursor ? <Button title="Try again" accessibilityLabel="Try loading more records again" variant="secondary" loading={loadingMore} disabled={readInFlight} onPress={() => void load(false, visibleNextCursor, true)} style={{ marginTop: space.md }} /> : null}
            </View>
          ) : undefined
        }
      />
      {addingFunds === selected.id ? (
        <AddFundsDialog key={selected.id} profile={selected} onClose={() => setAddingFunds(null)}
          onSaved={deposit => {
            if (selectedBusinessProfileIdRef.current !== selected.id) return;
            setAddingFunds(null);
            setFundsView(selected.id);
            setFundsRevision(value => value + 1);
            setNotice(`${formatMoney(deposit.amount)} added to available funds.`);
            scrollRef.current?.scrollToOffset({ offset: 0, animated: false });
          }} />
      ) : null}
    </Screen>
  );
}

/**
 * One list row. Memoised with record-taking handlers, so a load-more or a
 * neighbour's edit doesn't re-render every card already on screen.
 */
const RecordRow = memo(function RecordRow({ item, categoryName, costType, onOpen, onViewSource, onDelete, onResolve, position, highlight }: {
  item: RecordItem;
  categoryName: string;
  costType?: string;
  onOpen: (record: RecordItem) => void;
  onViewSource: (params: NonNullable<ReturnType<typeof recordSourceParams>>) => void;
  onDelete: (record: RecordItem) => void;
  onResolve: (record: RecordItem) => void;
  position: RecordCardPosition;
  highlight: boolean;
}) {
  const sourceParams = recordSourceParams(item);
  return (
    <RecordCard
      r={item}
      categoryName={categoryName}
      costType={costType}
      onPress={() => onOpen(item)}
      onViewSource={sourceParams ? () => onViewSource(sourceParams) : undefined}
      onDelete={() => onDelete(item)}
      onResolve={() => onResolve(item)}
      position={position}
      highlight={highlight}
    />
  );
});
