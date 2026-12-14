import { useCallback, useEffect, useState, type ReactNode } from "react";
import { View } from "react-native";
import { ContentScrollView } from "../../components/ContentScrollView";
import { formatDateLabel } from "../../components/DateField";
import { useFabClearance } from "../../components/floatingTabBarLayout";
import { SkeletonList } from "../../components/Skeleton";
import { Button, Callout, Card, ErrorNote, Field, Screen, T } from "../../components/ui";
import { UndoImportPanel } from "../../components/UndoImportPanel";
import { useTheme } from "../../context/ThemeContext";
import { api, errorMessage } from "../../lib/api";
import { businessToday } from "../../lib/businessDate";
import { confirmationKey, setConfirmed, useConfirmedDuplicates, type ConfirmedDuplicates } from "../../lib/confirmedDuplicates";
import { formatMoney } from "../../lib/money";
import { RECORD_SOURCE_LABELS, type CsvImportReview, type ImportFootprint, type ImportReviewPair, type ImportReviewRecord, type ReceiptScanReview, type RecordSource, type SkippedRowReview } from "../../lib/types";
import type { RecordsScreenProps } from "../../navigation/types";
import { font, space, typeScale } from "../../theme/tokens";
import { useDuplicateDeletion } from "./importHistory/useDuplicateDeletion";

type Nav = RecordsScreenProps<"ImportReview">["navigation"];

/**
 * Why one History row needs review, and the way to resolve each reason.
 * Delete is offered only after the owner confirms a duplicate here.
 */
export function ImportReviewScreen({ route, navigation }: RecordsScreenProps<"ImportReview">) {
  const { businessProfileId, kind, id, title, summary, receipt } = route.params;
  const [csv, setCsv] = useState<CsvImportReview | null>(null);
  const [scanReview, setScanReview] = useState<ReceiptScanReview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const bottom = useFabClearance();
  const key = confirmationKey(businessProfileId, kind, id);
  const confirmed = useConfirmedDuplicates()[key] ?? { pairs: [] };
  const setMine = (next: ConfirmedDuplicates) => setConfirmed(key, next);

  const load = useCallback(async () => {
    setError(null);
    try {
      const url = kind === "csv" ? `/records/csv-imports/batches/${id}/review` : `/records/receipts/${id}/review`;
      const data = await api.get<CsvImportReview | ReceiptScanReview>(url, { businessProfileId });
      if (kind === "csv") setCsv(data as CsvImportReview);
      else setScanReview(data as ReceiptScanReview);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [kind, id, businessProfileId]);

  useEffect(() => { navigation.setOptions({ title }); }, [navigation, title]);
  useEffect(() => { void load(); }, [load]);

  const changed = (message: string) => {
    setNotice(message);
    void load();
  };
  const props: SectionProps = { businessProfileId, confirmed, setConfirmed: setMine, onChanged: changed, navigation };

  return (
    <Screen>
      <ContentScrollView contentContainerStyle={{ padding: space.lg, gap: space.lg, paddingBottom: bottom }}>
        {summary ? <T variant="heading">{summary}</T> : null}
        {notice ? <Callout tone="info">{notice}</Callout> : null}
        {error ? (
          <View style={{ gap: space.sm }}>
            <ErrorNote>{error}</ErrorNote>
            <Button title="Try again" variant="secondary" onPress={() => void load()} />
          </View>
        ) : kind === "csv" && csv ? (
          <CsvReview review={csv} {...props} />
        ) : kind === "receipt" && scanReview && receipt ? (
          <ReceiptReview review={scanReview} {...props}
            onOpenScan={() => navigation.navigate("ScanReceipt", { resumeScan: receipt })} />
        ) : (
          <View accessibilityLabel="Loading review" accessibilityState={{ busy: true }} accessible><SkeletonList count={2} /></View>
        )}
      </ContentScrollView>
    </Screen>
  );
}

type SectionProps = {
  businessProfileId: number;
  confirmed: ConfirmedDuplicates;
  setConfirmed: (next: ConfirmedDuplicates) => void;
  onChanged: (message: string) => void;
  navigation: Nav;
};

function CsvReview({ review, ...props }: SectionProps & { review: CsvImportReview }) {
  const empty = !review.duplicateImport && review.possibleDuplicates.length === 0 && review.largeExpenses.length === 0 && review.skippedRows.length === 0;
  return (
    <>
      {review.duplicateImport ? <DuplicateImport review={review} {...props} /> : null}
      {review.possibleDuplicates.length > 0 ? (
        <Section title="Possible duplicates" more={review.possibleDuplicateCount > review.possibleDuplicates.length}>
          <PairList pairs={review.possibleDuplicates} {...props} />
        </Section>
      ) : null}
      {review.largeExpenses.length > 0 ? (
        <Section title="Large expenses" more={review.largeExpenseCount > review.largeExpenses.length}>
          <LargeExpenses records={review.largeExpenses} {...props} />
        </Section>
      ) : null}
      {review.skippedRows.length > 0 ? (
        <Section title="Skipped rows" more={review.skippedRowsTruncated}>
          {review.skippedRows.map((row) => <SkippedRow key={row.row} batchId={review.batch.id} row={row} {...props} />)}
        </Section>
      ) : null}
      {empty ? (
        <Card style={{ gap: space.sm }}>
          <T>Nothing in this import is waiting for review.</T>
          <Button title="View its records" variant="secondary" onPress={() => props.navigation.popTo("RecordsList", { importBatchId: review.batch.id })} />
        </Card>
      ) : null}
    </>
  );
}

function ReceiptReview({ review, onOpenScan, ...props }: SectionProps & { review: ReceiptScanReview; onOpenScan: () => void }) {
  const { scan } = review;
  const { confirmed, setConfirmed: setMine } = props;
  const deletion = useDuplicateDeletion(props.businessProfileId, props.onChanged);
  const pending = scan.confirmationStatus === "Pending";
  const label = scan.extractedVendor ?? scan.extractedDescription ?? "this receipt";
  const today = businessToday(undefined);
  const flagged = review.records.filter(({ record }) => record.duplicateStatus === "Flagged");
  const large = review.records.map(({ record }) => record)
    .filter((record) => record.largeExpenseFlag && record.reviewStatus === "Needs Review" && record.duplicateStatus !== "Flagged");
  const scanConfirmed = confirmed.scan?.id === scan.id;

  return (
    <>
      {pending && review.candidates.length > 0 ? (
        <Section title="Possible duplicate">
          <T>This scan looks like {review.candidateCount === 1 ? "a receipt" : `${review.candidateCount} receipts`} you already have. Nothing from it is saved yet.</T>
          {review.candidates.map((candidate) => (
            <Comparison key={candidate.id} headings={["This scan", "Existing"]} rows={[
              ["Date", scan.extractedDate ? formatDateLabel(scan.extractedDate, today) : "Not read", formatDateLabel(candidate.date.slice(0, 10), today)],
              ["Vendor", scan.extractedVendor ?? "Not read", candidate.vendor ?? "None"],
              ["Amount", scan.extractedAmount === null ? "Not read" : formatMoney(scan.extractedAmount), formatMoney(candidate.total)],
              ["Source", "This scan (not saved)", candidate.target.kind === "receipt" ? "Earlier receipt scan" : "Saved expense"],
            ]} />
          ))}
          {scanConfirmed ? (
            <ConfirmedActions onUndo={() => setMine({ ...confirmed, scan: undefined })}>
              <Button title="Delete duplicate" variant="danger" disabled={deletion.busy}
                onPress={() => deletion.deleteScan({ id: scan.id, label }, () => setMine({ ...confirmed, scan: undefined }))} />
            </ConfirmedActions>
          ) : (
            <View style={{ gap: space.sm }}>
              <Button title="Keep both and review scan" variant="secondary" onPress={onOpenScan} />
              <Button title="Confirm duplicate" onPress={() => setMine({ ...confirmed, scan: { id: scan.id, label } })} />
            </View>
          )}
        </Section>
      ) : null}
      {pending && review.candidates.length === 0 && scan.processingStatus !== "Processing" ? (
        <Section title={scan.processingStatus === "Failed" ? "Scan failed" : "Ready to review"}>
          <T>{scan.processingStatus === "Failed"
            ? "FinSight couldn't read this receipt. Try reading it again, then check the fields."
            : "Open the receipt photo and the fields FinSight read, correct anything wrong, then confirm it."}</T>
          <Button title={scan.processingStatus === "Failed" ? "Try again" : "Review scan"} onPress={onOpenScan} />
        </Section>
      ) : null}
      {flagged.length > 0 ? <Section title="Possible duplicates"><PairList pairs={flagged} {...props} /></Section> : null}
      {large.length > 0 ? <Section title="Large expenses"><LargeExpenses records={large} {...props} /></Section> : null}
      {!pending && flagged.length === 0 && large.length === 0 ? <Card><T>Nothing from this receipt is waiting for review.</T></Card> : null}
      {deletion.sheet}
    </>
  );
}

function DuplicateImport({ review, businessProfileId, confirmed, setConfirmed: setMine, onChanged }: SectionProps & { review: CsvImportReview }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { earlier, current } = review.duplicateImport!;
  const isConfirmed = confirmed.earlierImport?.id === earlier.id;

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
      }, { cacheScope: { businessProfileId } });
      onChanged("Kept both imports.");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section title="Same file imported twice">
      <T>This file matches an import you made earlier. Compare what each one added.</T>
      <Comparison headings={["Earlier import", "This import"]} rows={footprintRows(earlier, current)} />
      {isConfirmed ? (
        <ConfirmedActions onUndo={() => setMine({ ...confirmed, earlierImport: undefined })}>
          <UndoImportPanel batchId={current.id} businessProfileId={businessProfileId} importTitle={current.title}
            label="Delete import" title="Delete this duplicate import?"
            note={`Only this import's records are deleted. The earlier import, ${earlier.title}, stays.`}
            onUndone={({ deleted }) => { setMine({ ...confirmed, earlierImport: undefined }); onChanged(`Removed ${deleted} records.`); }} />
        </ConfirmedActions>
      ) : (
        <View style={{ gap: space.sm }}>
          <Button title="Keep both" variant="secondary" disabled={busy} onPress={() => void keepBoth()} />
          <Button title="Confirm duplicate" disabled={busy} onPress={() => setMine({ ...confirmed, earlierImport: { id: earlier.id, title: earlier.title } })} />
        </View>
      )}
      {error ? <ErrorNote>{error}</ErrorNote> : null}
    </Section>
  );
}

function footprintRows(earlier: ImportFootprint, current: ImportFootprint): [string, string, string][] {
  const today = businessToday(undefined);
  const dates = (f: ImportFootprint) => f.firstDate && f.lastDate
    ? f.firstDate === f.lastDate ? formatDateLabel(f.firstDate, today) : `${formatDateLabel(f.firstDate, today)} to ${formatDateLabel(f.lastDate, today)}`
    : "No records";
  return [
    ["Imported", formatDateLabel(earlier.uploadDate, today), formatDateLabel(current.uploadDate, today)],
    ["Records", String(earlier.expenses + earlier.sales), String(current.expenses + current.sales)],
    ["Dates", dates(earlier), dates(current)],
    ["Expenses", formatMoney(earlier.expenseTotal), formatMoney(current.expenseTotal)],
    ["Sales", formatMoney(earlier.salesTotal), formatMoney(current.salesTotal)],
  ];
}

const pairKey = (record: ImportReviewRecord) => `${record.type}-${record.id}`;

function PairList({ pairs, businessProfileId, confirmed, setConfirmed: setMine, onChanged }: SectionProps & { pairs: ImportReviewPair[] }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const deletion = useDuplicateDeletion(businessProfileId, onChanged);
  const today = businessToday(undefined);
  const isConfirmed = (pair: ImportReviewPair) => confirmed.pairs.some((c) => pairKey(c.record) === pairKey(pair.record));
  const unconfirm = (pair: ImportReviewPair) => setMine({ ...confirmed, pairs: confirmed.pairs.filter((c) => pairKey(c.record) !== pairKey(pair.record)) });

  async function keepBoth(pair: ImportReviewPair) {
    setBusy(pairKey(pair.record));
    setError(null);
    try {
      await api.post("/records/duplicates/resolve", {
        businessProfileId,
        action: "keep",
        expenseIds: pair.record.type === "expense" ? [pair.record.id] : [],
        salesIds: pair.record.type === "sales" ? [pair.record.id] : [],
      }, { cacheScope: { businessProfileId } });
      onChanged(`Kept both "${pair.record.description}" records.`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  const source = (r: ImportReviewRecord) => RECORD_SOURCE_LABELS[r.source as RecordSource] ?? r.source;
  return (
    <>
      {pairs.map((pair) => {
        const { record, match } = pair;
        const none = "Deleted";
        return (
          <View key={pairKey(record)} style={{ gap: space.sm }}>
            <Comparison headings={["New entry", "Existing entry"]} rows={[
              ["Date", formatDateLabel(record.date, today), match ? formatDateLabel(match.date, today) : none],
              ["Description", record.description, match?.description ?? none],
              ...(record.vendor || match?.vendor ? [["Vendor", record.vendor ?? "None", match ? match.vendor ?? "None" : none] as [string, string, string]] : []),
              ["Amount", formatMoney(record.amount), match ? formatMoney(match.amount) : none],
              ["Source", source(record), match ? source(match) : none],
            ]} />
            {!match ? <T variant="caption">The record this matched has been deleted since.</T> : null}
            {isConfirmed(pair) ? (
              <ConfirmedActions onUndo={() => unconfirm(pair)}>
                <Button title="Delete duplicate" variant="danger" disabled={deletion.busy} onPress={() => deletion.deleteCopies([pair], () => unconfirm(pair))} />
              </ConfirmedActions>
            ) : (
              <View style={{ gap: space.sm }}>
                <Button title="Keep both" variant="secondary" disabled={busy === pairKey(record)} onPress={() => void keepBoth(pair)} />
                <Button title="Confirm duplicate" disabled={busy === pairKey(record)} onPress={() => setMine({ ...confirmed, pairs: [...confirmed.pairs, pair] })} />
              </View>
            )}
          </View>
        );
      })}
      {error ? <ErrorNote>{error}</ErrorNote> : null}
      {deletion.sheet}
    </>
  );
}

function LargeExpenses({ records, onChanged, navigation }: SectionProps & { records: ImportReviewRecord[] }) {
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const today = businessToday(undefined);

  async function markReviewed(record: ImportReviewRecord) {
    setBusy(record.id);
    setError(null);
    try {
      await api.patch(`/records/expenses/${record.id}`, { reviewStatus: "Reviewed" }, { cacheScope: { businessProfileId: record.businessProfileId } });
      onChanged(`Marked "${record.description}" reviewed.`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <T>These are larger than your usual expenses. Check each amount against its source, then correct it or mark it reviewed.</T>
      {records.map((record) => (
        <Card key={record.id} style={{ gap: space.sm }}>
          <T variant="heading">{record.description}</T>
          <T variant="caption">{`${formatDateLabel(record.date, today)} · ${formatMoney(record.amount)}`}</T>
          <Button title="Compare with source" variant="secondary"
            onPress={() => navigation.navigate("RecordSourceDetails", { businessProfileId: record.businessProfileId, recordType: "expense", recordId: record.id })} />
          <Button title="Mark reviewed" disabled={busy === record.id} loading={busy === record.id} onPress={() => void markReviewed(record)} />
        </Card>
      ))}
      {error ? <ErrorNote>{error}</ErrorNote> : null}
    </>
  );
}

function SkippedRow({ batchId, row, businessProfileId, onChanged, navigation }: SectionProps & { batchId: number; row: SkippedRowReview }) {
  const [values, setValues] = useState(row.cells);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    if (!values) return;
    setBusy(true);
    setError(null);
    try {
      const data = await api.post<{ duplicate: boolean }>(
        `/records/csv-imports/batches/${batchId}/skipped-rows/${row.row}/retry`,
        { businessProfileId, ...values },
        { cacheScope: { businessProfileId } },
      );
      onChanged(data.duplicate ? `Imported row ${row.row}. It looks like a duplicate, so it's flagged for review.` : `Imported row ${row.row}.`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const set = (field: keyof NonNullable<typeof values>) => (text: string) => setValues((v) => (v ? { ...v, [field]: text } : v));
  return (
    <Card style={{ gap: space.sm }}>
      <T variant="heading">{`Row ${row.row}`}</T>
      <T variant="caption">{row.reason}</T>
      {values ? (
        <>
          <Field label="Date" required value={values.date} onChangeText={set("date")} maxLength={40} hint="Use the same date format as the rest of the file." />
          <Field label="Description" required value={values.description} onChangeText={set("description")} maxLength={255} />
          <Field label="Amount" required value={values.amount} onChangeText={set("amount")} maxLength={40} keyboardType="decimal-pad" />
          <Field label="Vendor" value={values.vendor} onChangeText={set("vendor")} maxLength={150} />
          <Field label="Category" value={values.category} onChangeText={set("category")} maxLength={100} />
          {error ? <ErrorNote>{error}</ErrorNote> : null}
          <Button title="Import row" loading={busy} disabled={busy} onPress={() => void submit()} />
        </>
      ) : (
        <>
          <T>The original file is no longer stored, so this row can't be retried.</T>
          <Button title="Add it by hand" variant="secondary" onPress={() => navigation.navigate("AddExpense")} />
        </>
      )}
    </Card>
  );
}

function Comparison({ rows, headings }: { rows: [string, string, string][]; headings: [string, string] }) {
  const t = useTheme();
  const cell = (text: string, strong: boolean) => (
    <T style={{ flex: 1, fontSize: typeScale.bodySm, fontFamily: strong ? font.sansSemibold : font.sans, color: strong ? t.textPrimary : t.textSecondary }}>{text}</T>
  );
  return (
    <Card style={{ gap: space.sm }}>
      <View style={{ flexDirection: "row", gap: space.sm }}>
        <View style={{ width: 84 }} />
        {cell(headings[0], true)}
        {cell(headings[1], true)}
      </View>
      {rows.map(([label, mine, theirs]) => (
        <View key={label} style={{ flexDirection: "row", gap: space.sm }} accessible accessibilityLabel={`${label}: ${headings[0]} ${mine}. ${headings[1]} ${theirs}.`}>
          <T variant="label" style={{ width: 84 }}>{label}</T>
          {cell(mine, mine !== theirs)}
          {cell(theirs, mine !== theirs)}
        </View>
      ))}
    </Card>
  );
}

function ConfirmedActions({ children, onUndo }: { children: ReactNode; onUndo: () => void }) {
  return (
    <View style={{ gap: space.sm }}>
      <T variant="heading">Confirmed as a duplicate.</T>
      {children}
      <Button title="Undo" variant="ghost" onPress={onUndo} />
    </View>
  );
}

function Section({ title, children, more = false }: { title: string; children: ReactNode; more?: boolean }) {
  return (
    <View style={{ gap: space.md }}>
      <T variant="title" accessibilityRole="header">{title}</T>
      {children}
      {more ? <T variant="caption">Only the first ones are shown here.</T> : null}
    </View>
  );
}
