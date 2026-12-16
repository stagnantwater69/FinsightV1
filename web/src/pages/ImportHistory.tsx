import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { generatePath, Link, useNavigate, useSearchParams } from "react-router-dom";
import { Button, ButtonLink } from "../components/Button";
import { EmptyState } from "../components/EmptyState";
import { SelectInput } from "../components/Field";
import { Money } from "../components/Money";
import { PAGE_SIZES, Pagination } from "../components/Pagination";
import { LoadingRows } from "../components/Skeleton";
import { RowIconButton } from "../components/RowActionsMenu";
import { Copy, FileText, ListChecks, Pencil, ReceiptText, RotateCcw, SearchCheck, Trash2 } from "lucide-react";
import { useUndoImport } from "../components/useUndoImport";
import { Card, PageHead, Pill, type PillTone } from "../components/ui";
import { useBusinessProfiles } from "../context/BusinessProfileContext";
import { formatCalendarDate, toLocalIsoDate } from "../lib/dates";
import { csvBatchRecordsPath } from "../lib/importHistory";
import { RECORD_SOURCE_PATH, type SourceKind } from "../lib/recordSource";
import type { ImportBatchSummary } from "../lib/types";
import { useImportHistoryPage } from "../lib/useImportHistoryPage";
import { recoveryRowTitle } from "./scanReceipt/recoveryHistory";
import { ActivityTimeline } from "./importHistory/ActivityTimeline";
import type { ReceiptHistoryItem } from "./scanReceipt/types";
import { ImportReviewDialog, type ReviewTarget } from "./importHistory/ImportReviewDialog";
import { useDuplicateDeletion, type ConfirmedDuplicates } from "./importHistory/useDuplicateDeletion";

const TABS = [
  { id: "all", label: "All" },
  { id: "records", label: "Records" },
  { id: "receipts", label: "Receipts" },
  { id: "csv", label: "CSV imports" },
] as const;
type HistoryTab = typeof TABS[number]["id"];
type HistoryScope = { businessProfileId: number; timeZone: string | undefined };
type RowStatus = { label: string; tone: PillTone };

const ACTIVITY_RANGES = [
  { hours: 0, label: "Any time" },
  { hours: 24, label: "Last 24 hours" },
  { hours: 24 * 7, label: "Last 7 days" },
  { hours: 24 * 30, label: "Last 30 days" },
];

export function ImportHistory() {
  const { selected, loading, error, refresh } = useBusinessProfiles();
  const [params, setParams] = useSearchParams();
  const tab: HistoryTab = TABS.find(({ id }) => id === params.get("tab"))?.id ?? "all";
  const buttons = useRef<Partial<Record<HistoryTab, HTMLButtonElement>>>({});
  const activityScope = selected && (tab === "all" || tab === "records") ? `${selected.id}:${tab}` : null;
  const [activityRange, setActivityRange] = useState({ scope: activityScope, hours: 0 });
  if (activityRange.scope !== activityScope) {
    setActivityRange({ scope: activityScope, hours: 0 });
  }

  function selectTab(next: HistoryTab) {
    if (tab !== next) setParams(next === "all" ? {} : { tab: next });
  }

  function handleTabKey(event: KeyboardEvent<HTMLButtonElement>, current: HistoryTab) {
    const index = TABS.findIndex(({ id }) => id === current);
    let next: HistoryTab;
    if (event.key === "Home") next = TABS[0].id;
    else if (event.key === "End") next = TABS[TABS.length - 1]!.id;
    else if (event.key === "ArrowRight") next = TABS[(index + 1) % TABS.length]!.id;
    else if (event.key === "ArrowLeft") next = TABS[(index - 1 + TABS.length) % TABS.length]!.id;
    else return;
    event.preventDefault();
    selectTab(next);
    buttons.current[next]?.focus();
  }

  return (
    <div>
      <PageHead title="Activity history" subtitle={selected?.name} actions={activityScope ? (
        <SelectInput
          aria-label="Activity time range"
          value={activityRange.hours}
          onChange={(event) => setActivityRange({ scope: activityScope, hours: Number(event.target.value) })}
          className="w-auto"
        >
          {ACTIVITY_RANGES.map(({ hours, label }) => <option key={hours} value={hours}>{label}</option>)}
        </SelectInput>
      ) : null} />
      <Card className="shadow-none">
        <div role="tablist" aria-label="Activity history" className="flex flex-wrap gap-4 border-b border-paper-200 px-4 sm:px-5">
          {TABS.map(({ id, label }) => (
            <button
              key={id}
              ref={(node) => { if (node) buttons.current[id] = node; }}
              type="button"
              id={`import-history-tab-${id}`}
              role="tab"
              tabIndex={tab === id ? 0 : -1}
              aria-selected={tab === id}
              aria-controls="import-history-panel"
              onClick={() => selectTab(id)}
              onKeyDown={(event) => handleTabKey(event, id)}
              className={`tap -mb-px border-b-2 px-1 text-sm font-semibold ${tab === id
                ? "border-tone-brand text-tone-brand"
                : "border-transparent text-ink-600 hover:text-ink-900"}`}
            >
              {label}
            </button>
          ))}
        </div>
        <section role="tabpanel" id="import-history-panel" aria-labelledby={`import-history-tab-${tab}`} tabIndex={0} className="rounded-b-2xl">
          {!selected ? (
            loading ? <LoadingRows label="Loading activity history…" /> : error ? (
              <div className="flex flex-wrap items-center justify-between gap-2 p-4">
                <p role="alert" className="text-sm text-tone-danger">Your businesses couldn’t load. {error}</p>
                <Button type="button" variant="secondary" size="sm" onClick={() => void refresh().catch(() => undefined)}>Try again</Button>
              </div>
            ) : (
              <EmptyState compact title="No business selected" action={
                <ButtonLink to="/onboarding" variant="secondary" size="sm">Finish business setup</ButtonLink>
              }>
                Choose a business to see its activity.
              </EmptyState>
            )
          ) : tab === "all" || tab === "records" ? (
            <ActivityTimeline key={`${selected.id}:${tab}`} businessProfileId={selected.id} timeZone={selected.timezone} tab={tab} rangeHours={activityRange.hours} />
          ) : tab === "receipts" ? (
            <ReceiptHistory key={selected.id} businessProfileId={selected.id} timeZone={selected.timezone} />
          ) : (
            <CsvHistory key={selected.id} businessProfileId={selected.id} timeZone={selected.timezone} />
          )}
        </section>
      </Card>
    </div>
  );
}

/** Confirmations last for this visit: the owner confirms, then deletes from the row or the dialog. */
function useConfirmedDuplicates() {
  const [confirmed, setConfirmed] = useState<Record<number, ConfirmedDuplicates>>({});
  const set = (id: number, update: (current: ConfirmedDuplicates) => ConfirmedDuplicates) => {
    setConfirmed((all) => ({ ...all, [id]: update(all[id] ?? { pairs: [] }) }));
  };
  const clear = (id: number) => setConfirmed((all) => {
    const { [id]: _removed, ...rest } = all;
    return rest;
  });
  return { confirmed, set, clear };
}

function ReceiptHistory({ businessProfileId, timeZone }: HistoryScope) {
  const history = useImportHistoryPage<ReceiptHistoryItem>(businessProfileId, "receipts");
  const [reviewing, setReviewing] = useState<ReviewTarget | null>(null);
  const confirmations = useConfirmedDuplicates();
  const deletion = useDuplicateDeletion(businessProfileId, () => history.reload());
  const navigate = useNavigate();

  return (
    <>
      <HistoryList
        empty="No receipt scans yet."
        loadingLabel="Loading receipt scans…"
        kind="receipts"
        history={history}
        onRetry={() => history.reload()}
      >
        {history.items.map((scan) => {
          const title = recoveryRowTitle(scan);
          const date = toLocalIsoDate(new Date(scan.createdAt), timeZone);
          const action = receiptAction(scan);
          const confirmed = confirmations.confirmed[scan.id];
          const open = () => setReviewing({ kind: "receipt", id: scan.id, title, summary: scan.review?.summary ?? null, item: scan });
          const opensScan = action === "Review scan" || action === "Try again";
          const runAction = opensScan ? () => navigate("/records/receipts/new", { state: { resumeScan: scan } }) : open;
          const source = scan.confirmationStatus === "Confirmed" && scan.recordId != null
            ? sourceTarget(businessProfileId, scan.recordId, "expense", "receipt_scan")
            : null;
          const confirmedScan = scan.confirmationStatus === "Pending" ? confirmed?.scan : undefined;
          const deleteConfirmed = confirmedScan
            ? () => void deletion.deleteScan(confirmedScan).then((done) => { if (done) confirmations.clear(scan.id); })
            : confirmed && confirmed.pairs.length > 0
              ? () => void deletion.deleteCopies(confirmed.pairs).then((done) => { if (done) confirmations.clear(scan.id); })
              : null;
          const deleteLabel = confirmed && confirmed.pairs.length > 1 ? "Delete duplicates" : "Delete duplicate";
          let deleteAction: ReactNode = null;
          if (deleteConfirmed) {
            deleteAction = <DeleteAction action={deleteLabel} title={title} disabled={deletion.busy} onClick={deleteConfirmed} />;
          } else if (scan.confirmationStatus === "Pending") {
            deleteAction = <DeleteAction action="Delete scan" title={title} disabled={deletion.busy}
              onClick={() => void deletion.deleteScan({ id: scan.id, label: title })} />;
          } else if (scan.confirmationStatus === "Confirmed") {
            deleteAction = <DeleteAction action="Delete receipt" title={title} disabled={deletion.busy}
              onClick={() => void deletion.deleteReceipt({ id: scan.id, label: title })} />;
          }

          return (
            <HistoryRow
              key={scan.id}
              title={title}
              status={receiptStatus(scan)}
              duplicateConfirmed={Boolean(deleteConfirmed)}
              date={<time dateTime={date}><span className="lg:hidden">Scanned on </span>{formatCalendarDate(date)}</time>}
              summary={scan.review?.summary}
              amount={scan.extractedAmount != null ? <Money value={scan.extractedAmount} /> : <span className="text-ink-500">No total</span>}
              reviewAction={action ? <ReviewAction action={action} title={title} onClick={runAction} /> : null}
              sourceAction={source ? <SourceLink to={source} label="View receipt source" title={title} /> : null}
              deleteAction={deleteAction}
            />
          );
        })}
      </HistoryList>
      {deletion.error ? <p role="alert" className="border-t border-paper-200 px-4 py-3 text-sm text-tone-danger">{deletion.error}</p> : null}
      <ImportReviewDialog
        target={reviewing}
        businessProfileId={businessProfileId}
        confirmed={reviewing ? confirmations.confirmed[reviewing.id] : undefined}
        onConfirmedChange={(next) => { if (reviewing) confirmations.set(reviewing.id, next); }}
        onChanged={() => history.reload()}
        onClose={() => setReviewing((current) => current === reviewing ? null : current)}
      />
    </>
  );
}

function receiptStatus(scan: ReceiptHistoryItem): RowStatus {
  if (scan.confirmationStatus === "Confirmed") return scan.review?.summary ? { label: "Needs review", tone: "warn" } : { label: "Confirmed", tone: "ok" };
  if (scan.confirmationStatus === "Deletion Pending") return { label: "Deleting", tone: "neutral" };
  if (scan.processingStatus === "Failed") return { label: "Failed", tone: "danger" };
  if (scan.processingStatus === "Complete") return { label: "Ready to review", tone: "warn" };
  return { label: "Reading", tone: "neutral" };
}

/** The one next step for a scan, named for what it does. */
function receiptAction(scan: ReceiptHistoryItem): string | null {
  const review = scan.review;
  if (scan.confirmationStatus === "Pending") {
    if (scan.processingStatus === "Failed") return "Try again";
    if (scan.processingStatus !== "Complete") return null;
    return review?.possibleDuplicates ? "Compare duplicates" : "Review scan";
  }
  if (scan.confirmationStatus !== "Confirmed" || !review?.summary) return null;
  if (review.possibleDuplicates && review.largeExpenses) return "Review issues";
  return review.possibleDuplicates ? "Compare duplicates" : "Review expense";
}

function CsvHistory({ businessProfileId, timeZone }: HistoryScope) {
  const history = useImportHistoryPage<ImportBatchSummary>(businessProfileId, "csv");
  const [reviewing, setReviewing] = useState<ReviewTarget | null>(null);
  const confirmations = useConfirmedDuplicates();
  const deletion = useDuplicateDeletion(businessProfileId, () => history.reload());
  const reviewedBatch = reviewing ? history.items.find((batch) => batch.id === reviewing.id) : undefined;

  return (
    <>
      <HistoryList
        empty="No CSV imports yet."
        loadingLabel="Loading CSV imports…"
        kind="csv"
        history={history}
        onRetry={() => history.reload()}
      >
        {history.items.map((batch) => (
          <CsvRow
            key={batch.id}
            batch={batch}
            businessProfileId={businessProfileId}
            timeZone={timeZone}
            confirmed={confirmations.confirmed[batch.id]}
            deletion={deletion}
            onReview={() => setReviewing({ kind: "csv", id: batch.id, title: batch.title, summary: batch.review?.summary ?? null })}
            onDeleted={() => confirmations.clear(batch.id)}
            onUndone={(result) => {
              confirmations.clear(batch.id);
              history.reload((items) => items.map((item) => item.id === batch.id ? {
                ...item,
                status: result.status,
                ...(result.status === "Undone" ? { review: null, sourceRecord: null } : {}),
              } : item));
            }}
          />
        ))}
      </HistoryList>
      {deletion.error ? <p role="alert" className="border-t border-paper-200 px-4 py-3 text-sm text-tone-danger">{deletion.error}</p> : null}
      <ImportReviewDialog
        target={reviewing && reviewedBatch ? { ...reviewing, summary: reviewedBatch.review?.summary ?? null } : reviewing}
        businessProfileId={businessProfileId}
        confirmed={reviewing ? confirmations.confirmed[reviewing.id] : undefined}
        onConfirmedChange={(next) => { if (reviewing) confirmations.set(reviewing.id, next); }}
        onChanged={() => history.reload()}
        onClose={() => setReviewing(null)}
      />
    </>
  );
}

function CsvRow({ batch, businessProfileId, timeZone, confirmed, deletion, onReview, onDeleted, onUndone }: {
  batch: ImportBatchSummary;
  businessProfileId: number;
  timeZone: string | undefined;
  confirmed: ConfirmedDuplicates | undefined;
  deletion: ReturnType<typeof useDuplicateDeletion>;
  onReview: () => void;
  onDeleted: () => void;
  onUndone: (result: { status: string }) => void;
}) {
  const date = toLocalIsoDate(new Date(batch.uploadDate), timeZone);
  const canDelete = batch.status !== "Undone" && (batch.processingStatus === "COMPLETE"
    || (batch.processingStatus === undefined && ["Completed", "Needs Review", "Partly undone"].includes(batch.status)));
  const action = csvAction(batch);
  const earlier = canDelete ? confirmed?.earlierImport : undefined;
  const undo = useUndoImport({
    batchId: batch.id,
    businessProfileId,
    importTitle: batch.title,
    onUndone,
    label: "Delete import",
    title: earlier ? "Delete this duplicate import?" : "Delete this import?",
    note: earlier ? `The earlier import, ${earlier.title}, stays.` : undefined,
    allowEmpty: true,
  });
  const pairs = canDelete && !earlier && confirmed ? confirmed.pairs : [];
  const source = batch.status !== "Undone" && batch.sourceRecord
    ? sourceTarget(businessProfileId, batch.sourceRecord.id, batch.sourceRecord.type, "csv_import")
    : null;
  const busy = undo.busy || deletion.busy;

  let deleteAction: ReactNode = null;
  if (pairs.length > 0) {
    deleteAction = (
      <DeleteAction action={pairs.length === 1 ? "Delete duplicate" : "Delete duplicates"} title={batch.title} disabled={busy}
        onClick={() => void deletion.deleteCopies(pairs).then((done) => { if (done) onDeleted(); })} />
    );
  } else if (canDelete) {
    deleteAction = <DeleteAction action="Delete import" title={batch.title} disabled={busy} onClick={() => void undo.undo()} />;
  }

  return (
    <HistoryRow
      title={<Link to={csvBatchRecordsPath(batch.id)} className="link-action focus-visible:decoration-current">{batch.title}</Link>}
      status={csvStatus(batch)}
      duplicateConfirmed={Boolean(earlier) || pairs.length > 0}
      date={<time dateTime={date}><span className="lg:hidden">Imported on </span>{formatCalendarDate(date)}</time>}
      summary={batch.review?.summary}
      error={undo.error}
      reviewAction={action ? <ReviewAction action={action} title={batch.title} onClick={onReview} /> : null}
      sourceAction={source ? <SourceLink to={source} label="View import source" title={batch.title} /> : null}
      deleteAction={deleteAction}
    />
  );
}

function csvStatus(batch: ImportBatchSummary): RowStatus {
  if (batch.processingStatus === "PENDING") return { label: "Queued", tone: "neutral" };
  if (batch.processingStatus === "PROCESSING") return { label: "Importing", tone: "neutral" };
  if (batch.processingStatus === "FAILED") return { label: "Failed", tone: "danger" };
  if (batch.review?.summary) return { label: "Needs review", tone: "warn" };
  // Older pages without review details keep the stored status; a resolved import reads as done.
  if (batch.status === "Needs Review") return batch.review ? { label: "Reviewed", tone: "ok" } : { label: "Needs review", tone: "warn" };
  return { label: batch.status, tone: batch.status === "Completed" ? "ok" : "neutral" };
}

/** The one next step for an import, named for what needs doing. */
function csvAction(batch: ImportBatchSummary): string | null {
  const review = batch.review;
  if (!review?.summary) return null;
  const kinds = [review.duplicateImport || review.possibleDuplicates ? "dup" : null, review.largeExpenses ? "large" : null, review.skippedRows ? "skip" : null]
    .filter(Boolean);
  if (kinds.length > 1) return "Review issues";
  if (kinds[0] === "dup") return "Compare duplicates";
  if (kinds[0] === "large") return review.largeExpenses === 1 ? "Review expense" : "Review expenses";
  return "Review rows";
}

function HistoryRow({ title, status, date, summary, amount, duplicateConfirmed, reviewAction, sourceAction, deleteAction, error }: {
  title: ReactNode;
  status: RowStatus;
  date: ReactNode;
  summary?: string | null;
  amount?: ReactNode;
  duplicateConfirmed: boolean;
  reviewAction: ReactNode;
  sourceAction: ReactNode;
  deleteAction: ReactNode;
  error?: string | null;
}) {
  const hasActions = Boolean(reviewAction || sourceAction || deleteAction);
  return (
    <tr role="row" className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 px-4 py-3 lg:table-row">
      <th role="rowheader" scope="row" className="col-span-2 min-w-0 text-left font-normal lg:w-full lg:px-5 lg:py-3">
        <p className="break-words text-sm font-semibold text-ink-900">{title}</p>
        {summary ? <p className="mt-0.5 break-words text-xs text-ink-600">{summary}</p> : null}
        {error ? <p role="alert" className="mt-1 text-xs text-tone-danger">{error}</p> : null}
      </th>
      <td role="cell" className={`text-sm text-ink-600 lg:whitespace-nowrap lg:px-4 lg:py-3 ${amount === undefined ? "col-span-2" : ""}`}>{date}</td>
      {amount !== undefined ? (
        <td role="cell" className="figure text-right text-sm text-ink-800 lg:whitespace-nowrap lg:px-4 lg:py-3">
          <span className="sr-only lg:hidden">Receipt total </span>{amount}
        </td>
      ) : null}
      <td role="cell" className={`min-w-0 lg:px-4 lg:py-3 ${hasActions ? "" : "col-span-2"}`}>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 lg:max-w-40">
          <Pill tone={status.tone}>{status.label}</Pill>
          {duplicateConfirmed ? <span className="text-xs text-ink-700">Duplicate confirmed</span> : null}
        </div>
      </td>
      <td role="cell" className={`lg:table-cell lg:px-3 ${hasActions ? "block" : "hidden"}`}>
        <div className="ml-auto flex w-fit">
          {reviewAction ? <div className="w-11 shrink-0">{reviewAction}</div> : null}
          <div className="w-11 shrink-0">{sourceAction}</div>
          <div className="w-11 shrink-0">{deleteAction}</div>
        </div>
      </td>
    </tr>
  );
}

type SourceTarget = { to: { pathname: string; search: string }; state: { recordSourceKind: SourceKind } };

function sourceTarget(businessProfileId: number, recordId: number, recordType: "expense" | "sales", kind: SourceKind): SourceTarget {
  return {
    to: {
      pathname: generatePath(RECORD_SOURCE_PATH, { businessId: String(businessProfileId), type: recordType, id: String(recordId) }),
      search: kind === "receipt_scan" ? "?source=RECEIPT_SCAN" : "?source=CSV_UPLOAD",
    },
    state: { recordSourceKind: kind },
  };
}

function SourceLink({ to, label, title }: { to: SourceTarget; label: string; title: string }) {
  const Icon = to.state.recordSourceKind === "receipt_scan" ? ReceiptText : FileText;
  return <RowIconButton tone="quiet" icon={<Icon aria-hidden size={18} />} tip={label} label={`${label} for ${title}`} to={to.to} state={to.state} />;
}

const ACTION_ICONS: Record<string, typeof FileText> = {
  "Review scan": Pencil,
  "Try again": RotateCcw,
  "Compare duplicates": Copy,
  "Review issues": ListChecks,
  "Review expense": SearchCheck,
  "Review expenses": SearchCheck,
  "Review rows": Pencil,
};

function ReviewAction({ action, title, onClick }: { action: string; title: string; onClick: () => void }) {
  const Icon = ACTION_ICONS[action] ?? ListChecks;
  return <RowIconButton tone="quiet" icon={<Icon aria-hidden size={18} />} tip={action} label={`${action}, ${title}`} onClick={onClick} />;
}

function DeleteAction({ action, title, disabled, onClick }: { action: string; title: string; disabled: boolean; onClick: () => void }) {
  return <RowIconButton tone="quiet" icon={<Trash2 aria-hidden size={18} />} tip={action} label={`${action}, ${title}`} disabled={disabled} onClick={onClick} />;
}

type HistoryControls = Pick<ReturnType<typeof useImportHistoryPage>, "loading" | "error" | "page" | "pageSize" | "totalCount" | "setPage" | "changePageSize">;

function HistoryList({ children, empty, loadingLabel, kind, history, onRetry }: {
  children: ReactNode[];
  empty: string;
  loadingLabel: string;
  kind: "receipts" | "csv";
  history: HistoryControls;
  onRetry: () => void;
}) {
  const { loading, error, page, pageSize, totalCount, setPage, changePageSize } = history;
  const receipts = kind === "receipts";
  const itemNoun = receipts ? "receipt scans" : "CSV imports";
  const columns = receipts ? ["Receipt", "Scanned on", "Total", "Status", "Actions"] : ["File", "Imported on", "Status", "Actions"];
  return (
    <>
      {children.length > 0 ? (
        <table role="table" aria-label={receipts ? "Receipt history" : "CSV import history"} className="block w-full border-separate border-spacing-0 text-left lg:table">
          <thead role="rowgroup" className="sr-only lg:not-sr-only lg:table-header-group">
            <tr role="row">
              {columns.map((column) => (
                <th key={column} role="columnheader" scope="col" className={`border-b border-paper-200 bg-paper-50 px-4 py-3 text-[13px] font-semibold text-ink-700 first:pl-5 ${column === "Total" ? "text-right" : ""}`}>
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody role="rowgroup" className="block divide-y divide-paper-200 lg:table-row-group lg:[&>tr:hover]:bg-paper-50 lg:divide-y-0 lg:[&>tr+tr>*]:border-t lg:[&>tr+tr>*]:border-paper-200">
            {children}
          </tbody>
        </table>
      ) : null}
      {loading ? <LoadingRows label={loadingLabel} /> : null}
      {error ? (
        <div className="flex flex-wrap items-center justify-between gap-2 p-4">
          <p role="alert" className="text-sm text-tone-danger">{error}</p>
          <Button type="button" variant="secondary" size="sm" onClick={onRetry}>Try again</Button>
        </div>
      ) : !loading && children.length === 0 ? (
        <p className="p-5 text-sm text-ink-600">{empty}</p>
      ) : null}
      {totalCount >= PAGE_SIZES[0] ? (
        <Pagination page={page} pageSize={pageSize} totalItems={totalCount}
          onPageChange={setPage} onPageSizeChange={changePageSize} itemNoun={itemNoun} idPrefix="import-history" />
      ) : null}
    </>
  );
}
