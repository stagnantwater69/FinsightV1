import { useCallback, useEffect, useRef, useState } from "react";
import { useFocusEffect } from "@react-navigation/native";
import { FlatList, Pressable, RefreshControl, View } from "react-native";
import { ActivityTimeline } from "./ActivityTimeline";
import { CONTENT_WIDTH } from "../../components/ContentScrollView";
import { formatDateLabel } from "../../components/DateField";
import { useFabClearance } from "../../components/floatingTabBarLayout";
import { NumberedPagination } from "../../components/NumberedPagination";
import { SkeletonList } from "../../components/Skeleton";
import { Button, Callout, Card, ErrorNote, ListCardRow, Screen, T } from "../../components/ui";
import { UndoImportPanel } from "../../components/UndoImportPanel";
import { confirmationKey, setConfirmed, useConfirmedDuplicates } from "../../lib/confirmedDuplicates";
import { useDuplicateDeletion } from "./importHistory/useDuplicateDeletion";
import { useBusinessProfiles } from "../../context/BusinessProfileContext";
import { useTheme } from "../../context/ThemeContext";
import { businessToday } from "../../lib/businessDate";
import { formatMoney } from "../../lib/money";
import { plural } from "../../lib/text";
import type { ImportBatchPage, ImportBatchSummary } from "../../lib/types";
import { useInsight } from "../../lib/useInsight";
import type { RecordsScreenProps } from "../../navigation/types";
import { font, space, TAP, typeScale } from "../../theme/tokens";
import type { ReceiptHistoryItem, ReceiptHistoryPage } from "./scanReceipt/types";

const tabs = [
  { value: "all", label: "All" },
  { value: "records", label: "Records" },
  { value: "receipts", label: "Receipts" },
  { value: "csv", label: "CSV imports" },
] as const;
const PAGE_SIZE = 10;

type HistoryTab = (typeof tabs)[number]["value"];
type HistoryRow = ReceiptHistoryItem | ImportBatchSummary;

function receiptStatus(item: ReceiptHistoryItem): string {
  if (item.confirmationStatus === "Confirmed") return item.review?.summary ? "Needs review" : "Confirmed";
  if (item.confirmationStatus === "Deletion Pending") return "Deletion pending";
  if (item.processingStatus === "Processing") return "Reading receipt";
  return item.processingStatus === "Failed" ? "Scan failed" : "Ready to review";
}

function importStatus(batch: ImportBatchSummary): string {
  if (batch.processingStatus === "PENDING") return "Queued";
  if (batch.processingStatus === "PROCESSING") return "Importing";
  if (batch.processingStatus === "FAILED") return "Failed";
  if (batch.review?.summary) return "Needs review";
  // Older pages without review details keep the stored status; a resolved import reads as done.
  if (batch.status === "Needs Review") return batch.review ? "Reviewed" : "Needs review";
  return batch.status;
}

/** The one next step for an import, named for what needs doing. */
function importAction(batch: ImportBatchSummary): string | null {
  const review = batch.review;
  if (!review?.summary) return null;
  const kinds = [review.duplicateImport || review.possibleDuplicates ? "dup" : null, review.largeExpenses ? "large" : null, review.skippedRows ? "skip" : null]
    .filter(Boolean);
  if (kinds.length > 1) return "Review issues";
  if (kinds[0] === "dup") return "Compare records";
  if (kinds[0] === "large") return review.largeExpenses === 1 ? "Review expense" : "Review expenses";
  return "Fix skipped rows";
}

/** The one next step for a scan, named for what it does. */
function receiptAction(item: ReceiptHistoryItem): string | null {
  const review = item.review;
  if (item.confirmationStatus === "Pending") {
    if (item.processingStatus === "Failed") return "Try again";
    if (item.processingStatus !== "Complete") return null;
    return review?.possibleDuplicates ? "Compare records" : "Review scan";
  }
  if (item.confirmationStatus !== "Confirmed" || !review?.summary) return null;
  if (review.possibleDuplicates && review.largeExpenses) return "Review issues";
  return review.possibleDuplicates ? "Compare records" : "Review expense";
}

function canUndoImport(batch: ImportBatchSummary): boolean {
  if (batch.status === "Undone") return false;
  return batch.processingStatus ? batch.processingStatus === "COMPLETE"
    : ["Completed", "Needs Review", "Partly undone"].includes(batch.status);
}

type HistoryProps = RecordsScreenProps<"History">;

export function HistoryScreen({ navigation, route }: HistoryProps) {
  const { selected } = useBusinessProfiles();
  const { businessProfileId, initialTab = "all" } = route.params;
  return (
    <Screen>
      {selected && selected.id === businessProfileId ? (
        <HistoryTabs key={businessProfileId + ":" + initialTab} businessProfileId={businessProfileId}
          timezone={selected.timezone} initialTab={initialTab} navigation={navigation} />
      ) : (
        <View style={{ padding: space.lg }}>
          <T>Open Activity history from the plus menu for your current business.</T>
        </View>
      )}
    </Screen>
  );
}

type HistoryContentProps = {
  businessProfileId: number;
  timezone: string | undefined;
  navigation: HistoryProps["navigation"];
};

function HistoryTabs({ initialTab, ...props }: HistoryContentProps & { initialTab: HistoryTab }) {
  const [tab, setTab] = useState<HistoryTab>(initialTab);
  const t = useTheme();
  return (
    <>
      <View
        // A grouping role: the tabs inside stay individually focusable.
        accessible={false} accessibilityRole="tablist" style={{ width: "100%", maxWidth: CONTENT_WIDTH, alignSelf: "center",
        flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", paddingHorizontal: space.lg,
        columnGap: space.sm, borderBottomWidth: 1, borderColor: t.border }}>
        {tabs.map(({ value, label }) => (
          <Pressable key={value} accessibilityRole="tab" accessibilityLabel={label}
            accessibilityState={{ selected: tab === value }} onPress={() => setTab(value)}
            style={({ pressed }) => ({
              minHeight: TAP, minWidth: TAP, justifyContent: "center", alignItems: "center", paddingVertical: space.sm,
              borderBottomWidth: 2, borderBottomColor: tab === value ? t.brandText : "transparent", opacity: pressed ? 0.7 : 1,
            })}>
            <T style={{ fontSize: typeScale.label, fontFamily: font.sansSemibold, color: tab === value ? t.brandText : t.textMuted }}>
              {label}
            </T>
          </Pressable>
        ))}
      </View>
      {tab === "all" || tab === "records" ? (
        <ActivityTimeline key={tab} tab={tab} businessProfileId={props.businessProfileId} timezone={props.timezone}
          onViewImports={() => setTab("csv")} />
      ) : (
        <ImportHistoryList key={tab} {...props} tab={tab} />
      )}
    </>
  );
}

function ImportHistoryList({ businessProfileId, timezone, navigation, tab }: HistoryContentProps & { tab: "receipts" | "csv" }) {
  const [page, setPage] = useState(0);
  const [lastCount, setLastCount] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const list = useRef<FlatList<HistoryRow>>(null);
  const bottom = useFabClearance();
  const t = useTheme();
  const today = businessToday(timezone);
  const showingReceipts = tab === "receipts";
  const offset = page * PAGE_SIZE;
  const receiptFront = useInsight<ReceiptHistoryPage>(
    "/records/receipts", { businessProfileId, status: "all", offset, take: PAGE_SIZE },
    [businessProfileId, page], { enabled: showingReceipts, staleTimeMs: 0 },
  );
  const csvFront = useInsight<ImportBatchPage>(
    "/records/csv-imports/batches", { businessProfileId, offset, pageSize: PAGE_SIZE },
    [businessProfileId, page], { enabled: tab === "csv" },
  );
  const front = showingReceipts ? receiptFront : csvFront;
  const returnedCount = front.data?.totalCount;
  const totalCount = returnedCount ?? lastCount;
  const totalPages = Math.max(1, Math.ceil((totalCount ?? 0) / PAGE_SIZE));
  const rows = (front.data?.items ?? []).filter((item) => !("businessProfileId" in item) || item.businessProfileId === businessProfileId);

  useEffect(() => {
    if (returnedCount === undefined) return;
    setLastCount(returnedCount);
    setPage((current) => Math.min(current, Math.max(0, Math.ceil(returnedCount / PAGE_SIZE) - 1)));
  }, [returnedCount, tab]);

  function changePage(target: number) {
    if (target === page) return;
    setPage(target);
    list.current?.scrollToOffset({ offset: 0, animated: true });
  }

  const scanDate = (timestamp: string) => formatDateLabel(businessToday(timezone, new Date(timestamp)), today);
  const confirmations = useConfirmedDuplicates();
  const reload = (message: string) => {
    setNotice(message);
    void front.load();
  };
  const deletion = useDuplicateDeletion(businessProfileId, reload);
  const loadFront = useRef(front.load);
  loadFront.current = front.load;
  const focusedOnce = useRef(false);
  // Back from a review: show what changed there. The first focus is the mount, which already loads.
  useFocusEffect(useCallback(() => {
    if (focusedOnce.current) void loadFront.current();
    focusedOnce.current = true;
  }, []));

  return (
    <>
      <FlatList<HistoryRow>
        ref={list}
        data={rows}
        keyExtractor={(item) => `${tab}:${item.id}`}
        style={{ width: "100%", maxWidth: CONTENT_WIDTH, alignSelf: "center" }}
        contentContainerStyle={{ padding: space.lg, paddingBottom: bottom, gap: space.md }}
        refreshControl={<RefreshControl refreshing={front.refreshing} onRefresh={() => void front.load()} tintColor={t.brandFill} />}
        ListHeaderComponent={notice || front.error ? (
          <View style={{ gap: space.sm }}>
            {notice ? <Callout tone="info">{notice}</Callout> : null}
            {front.error ? <>
              <ErrorNote>{front.error}</ErrorNote>
              <Button title="Try again" variant="secondary" onPress={() => void front.load()} />
            </> : null}
          </View>
        ) : undefined}
        ListEmptyComponent={front.loading ? (
          <View accessibilityLabel={showingReceipts ? "Loading receipts" : "Loading CSV imports"} accessibilityState={{ busy: true }} accessible>
            <SkeletonList count={3} />
          </View>
        ) : !front.error ? (
          <Card>
            <T variant="heading" accessibilityRole="header">{showingReceipts ? "No receipt scans yet" : "No CSV imports yet"}</T>
          </Card>
        ) : undefined}
        renderItem={({ item }) => {
          if ("confirmationStatus" in item) {
            const title = item.extractedVendor?.trim() || item.extractedDescription?.trim() || "Unknown vendor";
            const date = item.extractedDate ? formatDateLabel(item.extractedDate.slice(0, 10), today) : `Scanned ${scanDate(item.createdAt)}`;
            const recordId = item.confirmationStatus === "Confirmed" ? item.recordId : null;
            const status = receiptStatus(item);
            const details = `${date} · ${status}${item.confirmationStatus === "Confirmed" && !recordId ? " · Record unavailable" : ""}`;
            const amount = item.extractedAmount === null ? undefined : formatMoney(item.extractedAmount);
            const action = receiptAction(item);
            const key = confirmationKey(businessProfileId, "receipt", item.id);
            const confirmed = confirmations[key];
            const subtitle = item.review?.summary ? `${details}\n${item.review.summary}` : details;
            return (
              <View style={{ gap: space.xs }}>
                <ListCardRow
                  icon="receipt-outline"
                  title={title}
                  subtitle={subtitle}
                  subtitleLines={3}
                  amount={amount}
                  accessibilityLabel={[title, details, item.review?.summary, amount, recordId ? "View receipt record" : null].filter(Boolean).join(". ")}
                  onPress={recordId ? () => navigation.navigate("RecordSourceDetails", { businessProfileId, recordType: "expense", recordId }) : undefined}
                />
                {confirmed?.scan ? (
                  <Button title="Delete duplicate" variant="danger" accessibilityLabel={`Delete duplicate ${title}`} disabled={deletion.busy}
                    onPress={() => deletion.deleteScan(confirmed.scan!, () => setConfirmed(key, undefined))} />
                ) : confirmed && confirmed.pairs.length > 0 ? (
                  <Button title={confirmed.pairs.length === 1 ? "Delete duplicate" : "Delete duplicates"} variant="danger"
                    accessibilityLabel={`Delete duplicate ${title}`} disabled={deletion.busy}
                    onPress={() => deletion.deleteCopies(confirmed.pairs, () => setConfirmed(key, undefined))} />
                ) : null}
                {action === "Review scan" || action === "Try again" ? (
                  <Button title={action} accessibilityLabel={`${action} ${title}`} onPress={() => navigation.navigate("ScanReceipt", { resumeScan: item })} />
                ) : action ? (
                  <Button title={action} accessibilityLabel={`${action} ${title}`}
                    onPress={() => navigation.navigate("ImportReview", { businessProfileId, kind: "receipt", id: item.id, title, summary: item.review?.summary ?? null, receipt: item })} />
                ) : null}
              </View>
            );
          }

          const details = `${scanDate(item.uploadDate)} · ${importStatus(item)}`;
          const sourceRecord = item.sourceRecord;
          const action = importAction(item);
          const key = confirmationKey(businessProfileId, "csv", item.id);
          const confirmed = confirmations[key];
          const undone = ({ deleted, kept }: { deleted: number; kept: number }) => {
            setConfirmed(key, undefined);
            const removed = `Removed ${plural(deleted, "record")}.`;
            setNotice(kept ? `${removed} Kept ${plural(kept, "record")} you edited.` : removed);
            list.current?.scrollToOffset({ offset: 0, animated: true });
            void csvFront.load();
          };
          return (
            <View style={{ gap: space.xs }}>
              <ListCardRow
                icon="document-text-outline"
                title={item.title}
                subtitle={item.review?.summary ? `${details}\n${item.review.summary}` : details}
                subtitleLines={3}
                accessibilityLabel={`${item.title}. ${details}.${item.review?.summary ? ` ${item.review.summary}.` : ""} View records`}
                onPress={() => navigation.popTo("RecordsList", { importBatchId: item.id })}
              />
              {sourceRecord ? (
                <Button
                  title="View import source"
                  accessibilityLabel={`View import source for ${item.title}`}
                  variant="secondary"
                  onPress={() => navigation.navigate("RecordSourceDetails", { businessProfileId, recordType: sourceRecord.type, recordId: sourceRecord.id })}
                />
              ) : null}
              {action ? (
                <Button title={action} accessibilityLabel={`${action} ${item.title}`}
                  onPress={() => navigation.navigate("ImportReview", { businessProfileId, kind: "csv", id: item.id, title: item.title, summary: item.review?.summary ?? null })} />
              ) : null}
              {!confirmed?.earlierImport && confirmed && confirmed.pairs.length > 0 ? (
                <Button title={confirmed.pairs.length === 1 ? "Delete duplicate" : `Delete ${confirmed.pairs.length} duplicates`} variant="danger"
                  accessibilityLabel={`Delete duplicates ${item.title}`} disabled={deletion.busy}
                  onPress={() => deletion.deleteCopies(confirmed.pairs, () => setConfirmed(key, undefined))} />
              ) : null}
              {canUndoImport(item) && confirmed?.earlierImport ? (
                <UndoImportPanel batchId={item.id} businessProfileId={businessProfileId} importTitle={item.title}
                  label="Delete import" title="Delete this duplicate import?"
                  note={`Only this import's records are deleted. The earlier import, ${confirmed.earlierImport.title}, stays.`}
                  onUndone={undone} />
              ) : canUndoImport(item) ? (
                <UndoImportPanel batchId={item.id} businessProfileId={businessProfileId} importTitle={item.title} onUndone={undone} />
              ) : null}
            </View>
          );
        }}
        ListFooterComponent={totalCount !== null && totalCount >= PAGE_SIZE ? (
          <NumberedPagination
            page={Math.min(page, totalPages - 1)}
            totalPages={totalPages}
            reachablePages={totalPages}
            busy={front.loading || front.refreshing}
            available
            hasNext={page + 1 < totalPages}
            onPage={changePage}
            onNext={() => changePage(page + 1)}
          />
        ) : undefined}
      />
      {deletion.sheet}
    </>
  );
}
