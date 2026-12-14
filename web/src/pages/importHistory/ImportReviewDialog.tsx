import { useEffect, useState, type ReactNode } from "react";
import { generatePath, Link, useNavigate } from "react-router-dom";
import { Button, ButtonLink } from "../../components/Button";
import { FormError } from "../../components/Field";
import { Modal } from "../../components/Modal";
import { formatMoney } from "../../components/Money";
import { LoadingRows } from "../../components/Skeleton";
import { useToast } from "../../components/Toast";
import { useUndoImport } from "../../components/useUndoImport";
import { api } from "../../lib/api";
import { formatCalendarDate } from "../../lib/dates";
import { getErrorMessage } from "../../lib/errors";
import { csvBatchRecordsPath } from "../../lib/importHistory";
import { RECORD_SOURCE_PATH } from "../../lib/recordSource";
import { RECORD_SOURCE_LABELS, type CsvImportReview, type ImportFootprint, type ImportReviewPair, type ImportReviewRecord, type ReceiptScanReview, type RecordSource } from "../../lib/types";
import type { ReceiptHistoryItem } from "../scanReceipt/types";
import { SkippedRows } from "./SkippedRows";
import { useDuplicateDeletion, type ConfirmedDuplicates } from "./useDuplicateDeletion";

export type ReviewTarget =
  | { kind: "csv"; id: number; title: string; summary: string | null }
  | { kind: "receipt"; id: number; title: string; summary: string | null; item: ReceiptHistoryItem };

type Props = {
  target: ReviewTarget | null;
  businessProfileId: number;
  confirmed: ConfirmedDuplicates | undefined;
  onConfirmedChange: (update: (current: ConfirmedDuplicates) => ConfirmedDuplicates) => void;
  /** Something changed on the server: History reloads its current page. */
  onChanged: () => void;
  onClose: () => void;
};

/**
 * Why one History row needs review, and the way to resolve each reason.
 * Deleting a duplicate is offered only after the owner confirmed it here;
 * a duplicate flag on its own only offers the comparison.
 */
export function ImportReviewDialog({ target, businessProfileId, confirmed, onConfirmedChange, onChanged, onClose }: Props) {
  const [csv, setCsv] = useState<CsvImportReview | null>(null);
  const [receipt, setReceipt] = useState<ReceiptScanReview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const kind = target?.kind;
  const id = target?.id;

  useEffect(() => {
    if (kind === undefined || id === undefined) return;
    const controller = new AbortController();
    setError(null);
    const url = kind === "csv" ? `/records/csv-imports/batches/${id}/review` : `/records/receipts/${id}/review`;
    api.get<CsvImportReview | ReceiptScanReview>(url, { params: { businessProfileId }, signal: controller.signal })
      .then(({ data }) => {
        if (controller.signal.aborted) return;
        if (kind === "csv") setCsv(data as CsvImportReview);
        else setReceipt(data as ReceiptScanReview);
      })
      .catch((err) => { if (!controller.signal.aborted) setError(getErrorMessage(err)); });
    return () => controller.abort();
  }, [kind, id, businessProfileId, revision]);

  useEffect(() => {
    if (target) return;
    setCsv(null);
    setReceipt(null);
  }, [target]);

  function refresh() {
    setRevision((value) => value + 1);
    onChanged();
  }

  function resolveSkippedRow(row: number) {
    setCsv((current) => current && current.batch.id === id
      ? { ...current, skippedRows: current.skippedRows.filter((skipped) => skipped.row !== row) }
      : current);
    refresh();
  }

  const loaded = target?.kind === "csv" ? csv?.batch.id === target.id : receipt?.scan.id === target?.id;
  const current = confirmed ?? { pairs: [] };

  return (
    <Modal open={target !== null} onClose={onClose} title={target ? `Review ${target.title}` : "Review"} size="wide">
      {target ? (
        <div className="space-y-6">
          {target.summary ? (
            <p className="break-words rounded-r-lg border-l-2 border-edge-accent bg-tint-accent px-3 py-2 text-sm font-semibold text-tone-accent">{target.summary}</p>
          ) : null}
          {error ? <FormError>{error}</FormError> : !loaded ? <LoadingRows label="Loading review…" /> : target.kind === "csv" && csv ? (
            <CsvReview review={csv} businessProfileId={businessProfileId} confirmed={current}
              onConfirmedChange={onConfirmedChange} onChanged={refresh} onSkippedRowResolved={resolveSkippedRow} />
          ) : target.kind === "receipt" && receipt ? (
            <ReceiptReview review={receipt} item={target.item} businessProfileId={businessProfileId} confirmed={current}
              onConfirmedChange={onConfirmedChange} onChanged={refresh} onClose={onClose} />
          ) : null}
        </div>
      ) : null}
    </Modal>
  );
}

type SectionProps = {
  businessProfileId: number;
  confirmed: ConfirmedDuplicates;
  onConfirmedChange: Props["onConfirmedChange"];
  onChanged: () => void;
};

function CsvReview({ review, businessProfileId, confirmed, onConfirmedChange, onChanged, onSkippedRowResolved }: SectionProps & {
  review: CsvImportReview;
  onSkippedRowResolved: (row: number) => void;
}) {
  const hasSkippedRows = review.skippedRows.length > 0 || review.skippedRowsTruncated;
  const nothingListed = !review.duplicateImport && review.possibleDuplicates.length === 0
    && review.largeExpenses.length === 0 && !hasSkippedRows;
  return (
    <>
      {review.duplicateImport ? (
        <DuplicateImport review={review} businessProfileId={businessProfileId} confirmed={confirmed}
          onConfirmedChange={onConfirmedChange} onChanged={onChanged} />
      ) : null}
      {review.possibleDuplicates.length > 0 ? (
        <Section title="Compare entries" more={review.possibleDuplicateCount - review.possibleDuplicates.length}
          moreLink={csvBatchRecordsPath(review.batch.id)}>
          <PairList pairs={review.possibleDuplicates} businessProfileId={businessProfileId} confirmed={confirmed}
            onConfirmedChange={onConfirmedChange} onChanged={onChanged} />
        </Section>
      ) : null}
      {review.largeExpenses.length > 0 ? (
        <Section title="Large expenses" more={review.largeExpenseCount - review.largeExpenses.length}
          moreLink={csvBatchRecordsPath(review.batch.id)}>
          <LargeExpenses records={review.largeExpenses} sourceKind="csv_import" onChanged={onChanged} />
        </Section>
      ) : null}
      {hasSkippedRows ? (
        <Section title="Skipped rows">
          <SkippedRows batchId={review.batch.id} rows={review.skippedRows} truncated={review.skippedRowsTruncated}
            businessProfileId={businessProfileId} onResolved={onSkippedRowResolved} />
        </Section>
      ) : null}
      {nothingListed ? (
        <Fallback>
          Nothing in this import is waiting for review.{" "}
          <Link to={csvBatchRecordsPath(review.batch.id)} className="link">View its records</Link>
        </Fallback>
      ) : null}
    </>
  );
}

function ReceiptReview({ review, item, businessProfileId, confirmed, onConfirmedChange, onChanged, onClose }: SectionProps & {
  review: ReceiptScanReview;
  item: ReceiptHistoryItem;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const deletion = useDuplicateDeletion(businessProfileId, onChanged);
  const { scan } = review;
  const pending = scan.confirmationStatus === "Pending";
  const label = scan.extractedVendor ?? scan.extractedDescription ?? "this receipt";
  const flagged = review.records.filter(({ record }) => record.duplicateStatus === "Flagged");
  const large = review.records.map(({ record }) => record)
    .filter((record) => record.largeExpenseFlag && record.reviewStatus === "Needs Review" && record.duplicateStatus !== "Flagged");
  const scanConfirmed = confirmed.scan?.id === scan.id;
  const openScan = () => navigate("/records/receipts/new", { state: { resumeScan: item } });
  const unconfirm = () => onConfirmedChange((previous) => ({ ...previous, scan: undefined }));

  async function deleteScan() {
    if (await deletion.deleteScan({ id: scan.id, label })) {
      unconfirm();
      onClose();
    }
  }

  return (
    <>
      {pending && review.candidates.length > 0 ? (
        <Section title="Compare receipt scans">
          <p className="text-sm text-ink-700">This scan looks like {review.candidateCount === 1 ? "a receipt" : `${review.candidateCount} receipts`} you already have. Nothing from it is saved yet.</p>
          {review.candidates.map((candidate) => (
            <Comparison key={candidate.id} headings={["This scan", "Existing match"]} rows={[
              ["Amount", scan.extractedAmount === null ? "Not read" : formatMoney(scan.extractedAmount, { decimals: true }), formatMoney(candidate.total, { decimals: true })],
              ["Date", scan.extractedDate ? formatCalendarDate(scan.extractedDate) : "Not read", formatCalendarDate(candidate.date.slice(0, 10))],
              ["Vendor", scan.extractedVendor ?? "Not read", candidate.vendor ?? "None"],
              ["Source", "This scan (not saved)", candidate.target.kind === "receipt" ? "Earlier receipt scan" : "Saved expense"],
            ]} />
          ))}
          {scanConfirmed ? (
            <ConfirmedActions onUndo={unconfirm} disabled={deletion.busy}>
              <Button variant="danger" size="sm" disabled={deletion.busy} onClick={() => void deleteScan()}>
                Delete duplicate
              </Button>
            </ConfirmedActions>
          ) : (
            <DuplicateDecision keepLabel="Keep both and review scan" onKeep={openScan}
              onConfirm={() => {
                onConfirmedChange((previous) => ({ ...previous, scan: { id: scan.id, label } }));
                void deleteScan();
              }} />
          )}
          {deletion.error ? <FormError>{deletion.error}</FormError> : null}
        </Section>
      ) : null}
      {pending && review.candidates.length === 0 && scan.processingStatus !== "Processing" ? (
        <Section title={scan.processingStatus === "Failed" ? "Scan failed" : "Ready to review"}>
          <p className="text-sm text-ink-700">
            {scan.processingStatus === "Failed"
              ? "FinSight couldn't read this receipt. Try reading it again, then check the fields."
              : "Open the receipt photo and the fields FinSight read, correct anything wrong, then confirm it."}
          </p>
          <div><Button variant="brand" size="sm" onClick={openScan}>{scan.processingStatus === "Failed" ? "Try again" : "Review scan"}</Button></div>
        </Section>
      ) : null}
      {flagged.length > 0 ? (
        <Section title="Compare entries">
          <PairList pairs={flagged} businessProfileId={businessProfileId}
            confirmed={confirmed} onConfirmedChange={onConfirmedChange} onChanged={onChanged} />
        </Section>
      ) : null}
      {large.length > 0 ? (
        <Section title="Large expenses">
          <LargeExpenses records={large} sourceKind="receipt_scan" onChanged={onChanged} />
        </Section>
      ) : null}
      {!pending && flagged.length === 0 && large.length === 0 ? (
        <Fallback>Nothing from this receipt is waiting for review.</Fallback>
      ) : null}
    </>
  );
}

function DuplicateImport({ review, businessProfileId, confirmed, onConfirmedChange, onChanged }: SectionProps & { review: CsvImportReview }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { earlier, current } = review.duplicateImport!;
  const isConfirmed = confirmed.earlierImport?.id === earlier.id;
  const unconfirm = () => onConfirmedChange((previous) => ({ ...previous, earlierImport: undefined }));
  const deletion = useUndoImport({
    batchId: current.id,
    businessProfileId,
    importTitle: current.title,
    label: "Delete import",
    title: "Delete this duplicate import?",
    note: `The earlier import, ${earlier.title}, stays.`,
    onUndone: () => { unconfirm(); onChanged(); },
  });

  async function keepBoth() {
    setBusy(true);
    setError(null);
    try {
      const pairs = review.possibleDuplicates;
      await api.post("/records/duplicates/resolve", {
        businessProfileId,
        action: "keep",
        expenseIds: pairs.filter(({ record }) => record.type === "expense").map(({ record }) => record.id),
        salesIds: pairs.filter(({ record }) => record.type === "sales").map(({ record }) => record.id),
      }, { serverStateScope: { businessProfileId } });
      toast("Kept both imports");
      onChanged();
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section title="Same file imported twice">
      <p className="text-sm text-ink-700">This file matches an import you made earlier. Compare what each one added.</p>
      <Comparison headings={["This import", "Earlier import"]} rows={footprintRows(current, earlier)} footer={
        isConfirmed ? (
          <ConfirmedActions onUndo={unconfirm} disabled={deletion.busy}>
            <Button variant="danger" size="sm" disabled={deletion.busy} onClick={() => void deletion.undo()}>
              {deletion.busy ? "Working…" : "Delete import"}
            </Button>
          </ConfirmedActions>
        ) : (
          <DuplicateDecision disabled={busy} onKeep={() => void keepBoth()}
            onConfirm={() => {
              onConfirmedChange((previous) => ({ ...previous, earlierImport: { id: earlier.id, title: earlier.title } }));
              void deletion.undo();
            }} />
        )
      } />
      {error || deletion.error ? <FormError>{error ?? deletion.error}</FormError> : null}
    </Section>
  );
}

function footprintRows(current: ImportFootprint, earlier: ImportFootprint): ComparisonRow[] {
  const dates = (f: ImportFootprint) => f.firstDate && f.lastDate
    ? f.firstDate === f.lastDate ? formatCalendarDate(f.firstDate) : `${formatCalendarDate(f.firstDate)} to ${formatCalendarDate(f.lastDate)}`
    : "No records";
  const rows = (f: ImportFootprint) => `${f.expenses + f.sales}`;
  return [
    ["Imported on", formatCalendarDate(current.uploadDate), formatCalendarDate(earlier.uploadDate)],
    ["Records", rows(current), rows(earlier)],
    ["Transaction dates", dates(current), dates(earlier)],
    ["Expenses", formatMoney(current.expenseTotal, { decimals: true }), formatMoney(earlier.expenseTotal, { decimals: true })],
    ["Sales", formatMoney(current.salesTotal, { decimals: true }), formatMoney(earlier.salesTotal, { decimals: true })],
  ];
}

const pairKey = (record: ImportReviewRecord) => `${record.type}-${record.id}`;

function PairList({ pairs, businessProfileId, confirmed, onConfirmedChange, onChanged }: SectionProps & { pairs: ImportReviewPair[] }) {
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const deletion = useDuplicateDeletion(businessProfileId, onChanged);
  const isConfirmed = (pair: ImportReviewPair) => confirmed.pairs.some((c) => pairKey(c.record) === pairKey(pair.record));
  const unconfirm = (key: string) => onConfirmedChange((previous) => ({
    ...previous,
    pairs: previous.pairs.filter(({ record }) => pairKey(record) !== key),
  }));

  async function deletePair(pair: ImportReviewPair) {
    if (await deletion.deleteCopies([pair])) unconfirm(pairKey(pair.record));
  }

  async function keepBoth(pair: ImportReviewPair) {
    setBusy(pairKey(pair.record));
    setError(null);
    try {
      await api.post("/records/duplicates/resolve", {
        businessProfileId,
        action: "keep",
        expenseIds: pair.record.type === "expense" ? [pair.record.id] : [],
        salesIds: pair.record.type === "sales" ? [pair.record.id] : [],
      }, { serverStateScope: { businessProfileId } });
      toast(`Kept both "${pair.record.description}" records`);
      onChanged();
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <ul className="space-y-4">
        {pairs.map((pair) => {
          const key = pairKey(pair.record);
          return (
            <li key={key}>
              <Comparison headings={["This entry", "Existing entry"]} rows={pairRows(pair)} matchRemoved={!pair.match} footer={
                isConfirmed(pair) ? (
                  <ConfirmedActions onUndo={() => unconfirm(key)} disabled={deletion.busy}>
                    <Button variant="danger" size="sm" disabled={deletion.busy}
                      onClick={() => void deletePair(pair)}>
                      Delete duplicate
                    </Button>
                  </ConfirmedActions>
                ) : (
                  <DuplicateDecision keepLabel={pair.match ? "Keep both" : "Keep this entry"} disabled={busy === key || deletion.busy} onKeep={() => void keepBoth(pair)}
                    onConfirm={() => {
                      onConfirmedChange((previous) => ({ ...previous, pairs: [...previous.pairs, pair] }));
                      void deletePair(pair);
                    }} />
                )
              } />
            </li>
          );
        })}
      </ul>
      {error || deletion.error ? <FormError>{error ?? deletion.error}</FormError> : null}
    </>
  );
}

function pairRows({ record, match }: ImportReviewPair): ComparisonRow[] {
  const source = (r: ImportReviewRecord) => RECORD_SOURCE_LABELS[r.source as RecordSource] ?? r.source;
  const none = "Deleted";
  const vendor: ComparisonRow = ["Vendor", record.vendor ?? "None", match ? match.vendor ?? "None" : none];
  return [
    ["Description", record.description, match?.description ?? none],
    ["Amount", formatMoney(record.amount, { decimals: true }), match ? formatMoney(match.amount, { decimals: true }) : none],
    ["Date", formatCalendarDate(record.date), match ? formatCalendarDate(match.date) : none],
    ...(record.vendor || match?.vendor ? [vendor] : []),
    ["Source", source(record), match ? source(match) : none],
  ];
}

function LargeExpenses({ records, sourceKind, onChanged }: {
  records: ImportReviewRecord[];
  sourceKind: "csv_import" | "receipt_scan";
  onChanged: () => void;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function markReviewed(record: ImportReviewRecord) {
    setBusy(record.id);
    setError(null);
    try {
      await api.patch(`/records/expenses/${record.id}`, { reviewStatus: "Reviewed" }, { serverStateScope: { businessProfileId: record.businessProfileId } });
      toast(`Marked "${record.description}" reviewed`);
      onChanged();
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <p className="text-sm text-ink-700">These are larger than your usual expenses. Check each amount against its source, then correct it or mark it reviewed.</p>
      <ul className="divide-y divide-paper-200">
        {records.map((record) => (
          <li key={record.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3">
            <div className="min-w-0 flex-1 basis-48">
              <p className="break-words text-sm font-semibold text-ink-900">{record.description}</p>
              <p className="text-xs text-ink-600">{formatCalendarDate(record.date)} · <span className="figure">{formatMoney(record.amount, { decimals: true })}</span></p>
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <Link className="tap-inline link-action text-sm" state={{ recordSourceKind: sourceKind }}
                to={{ pathname: generatePath(RECORD_SOURCE_PATH, { businessId: String(record.businessProfileId), type: "expense", id: String(record.id) }),
                  search: sourceKind === "receipt_scan" ? "?source=RECEIPT_SCAN" : "?source=CSV_UPLOAD" }}>
                Compare with source<span className="sr-only"> for {record.description}</span>
              </Link>
              <ButtonLink to={`/records/expenses/${record.id}/edit`} variant="secondary" size="sm">Correct</ButtonLink>
              <Button variant="brand" size="sm" disabled={busy === record.id} onClick={() => void markReviewed(record)}>Mark reviewed</Button>
            </div>
          </li>
        ))}
      </ul>
      {error ? <FormError>{error}</FormError> : null}
    </>
  );
}

type ComparisonRow = [field: string, current: string, existing: string];

function Comparison({ rows, headings, matchRemoved = false, footer }: {
  rows: ComparisonRow[];
  headings: [string, string];
  matchRemoved?: boolean;
  footer?: ReactNode;
}) {
  const differences = rows.filter(([, current, existing]) => current !== existing).length;
  const summary = matchRemoved ? "The existing entry was deleted."
    : differences === 0 ? "All shown values match"
      : differences === 1 ? "1 field differs" : `${differences} fields differ`;

  return (
    <div className="overflow-hidden rounded-xl border border-paper-200">
      <table className="w-full table-fixed text-sm">
        <caption className="bg-paper-50 px-3 py-2.5 text-left text-sm font-semibold text-ink-800 sm:px-4">{summary}</caption>
        <thead className="border-y border-paper-200 bg-paper-100 text-xs text-ink-800">
          <tr>
            <th scope="col" className="w-[29%] sm:w-28"><span className="sr-only">Field</span></th>
            <th scope="col" className="border-l border-paper-200 px-2 py-3 text-left font-semibold sm:px-4">{headings[0]}</th>
            <th scope="col" className="border-l border-paper-200 px-2 py-3 text-left font-semibold sm:px-4">{headings[1]}</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-paper-200">
          {rows.map(([label, current, existing]) => {
            const different = !matchRemoved && current !== existing;
            const money = label === "Amount" || label === "Expenses" || label === "Sales";
            const cell = `break-words border-l border-paper-200 px-2 py-2.5 align-top sm:px-4 ${money ? "figure font-semibold" : ""} ${different ? "bg-tint-accent font-semibold text-ink-900" : "text-ink-800"}`;
            return (
              <tr key={label}>
                <th scope="row" className="break-words px-2 py-3 text-left align-top text-xs font-semibold text-ink-600 sm:px-4">
                  {label}
                  {different ? <span className="mt-1 block text-tone-accent">Differs</span> : null}
                </th>
                <td className={cell}>{current}</td>
                <td className={cell}>{existing}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {footer ? <div className="border-t border-paper-200 bg-paper-50 px-3 py-2 sm:px-4">{footer}</div> : null}
    </div>
  );
}

function DuplicateDecision({ onKeep, onConfirm, keepLabel = "Keep both", disabled }: {
  onKeep: () => void;
  onConfirm: () => void;
  keepLabel?: string;
  disabled?: boolean;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <p className="text-xs text-ink-600">Confirm to review what will be deleted.</p>
      <div className="ml-auto flex flex-wrap justify-end gap-2">
        <Button variant="secondary" size="sm" disabled={disabled} onClick={onKeep}>{keepLabel}</Button>
        <Button variant="brand" size="sm" disabled={disabled} onClick={onConfirm}>Confirm duplicate</Button>
      </div>
    </div>
  );
}

function ConfirmedActions({ children, onUndo, disabled }: { children: ReactNode; onUndo: () => void; disabled: boolean }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <p role="status" className="text-sm font-semibold text-ink-800">Duplicate confirmed</p>
      <div className="ml-auto flex flex-wrap justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={onUndo} disabled={disabled}>Undo confirmation</Button>
        {children}
      </div>
    </div>
  );
}

function Section({ title, children, more = 0, moreLink }: { title: string; children: ReactNode; more?: number; moreLink?: string }) {
  return (
    <section className="space-y-3">
      <h3 className="text-base font-semibold text-ink-900">{title}</h3>
      {children}
      {more > 0 ? (
        <p className="text-xs text-ink-600">
          Only the first ones are shown here.{moreLink ? <> <Link to={moreLink} className="link">See all of this import's records</Link></> : null}
        </p>
      ) : null}
    </section>
  );
}

function Fallback({ children }: { children: ReactNode }) {
  return <p className="text-sm text-ink-700">{children}</p>;
}
