import { createHash, randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { promisify } from "node:util";
import { gunzip, gzip } from "node:zlib";
import { AccountStatus, CsvImportProcessingStatus, Prisma, UsageFeature } from "@prisma/client";
import { prisma } from "../config/prisma";
import { logger } from "../config/logger";
import { ApiError } from "../middleware/error.middleware";
import { businessTodayKey, isAfterToday } from "../lib/transactionDate";
import { utcAddDays, utcDateKey, utcToday } from "../lib/dates";
import { requireOwnedBusinessProfile } from "../lib/ownership";
import {
  csvFileReference,
  uploadCsvFileAtReference,
  downloadCsvFile,
  deleteCsvFile,
} from "./storage.service";
import { bulkCreateExpenseRecords, duplicateKeyOf } from "./expenseRecord.service";
import { logCsvImported, logRecordCreated } from "./activity.service";
import { bulkCreateSalesRecords } from "./salesRecord.service";
import { createNotification, NOTIFICATION_TYPES } from "./notification.service";
import { evaluateBudgetAlerts } from "./budgetAlerts.service";
import { reservationKeyHash, reserveUsage, settleUsage } from "./usage.service";
import { enqueueExpenseAnalyses, enqueueProfileRefresh } from "./anomalyDetection/job.service";
import {
  enqueueCsvSourcePurgesIfOrphaned,
  enqueueDetachedCsvSourcePurge,
  enqueueCsvSourcePurgeForTerminalBatch,
} from "./csvSourcePurge.service";
import {
  ambiguousDateExample,
  detectDateFormat,
  parseCsvDate,
  type CsvDateFormat,
} from "../lib/csvDates";
import {
  classifyTypeValue,
  columnsWithSignedAmounts,
  DETECTION_SAMPLE_ROWS,
  detectTypeColumn,
  parseSignedAmount,
  type RowRecordType,
} from "../lib/recordTypeDetection";
import { categoryFromHistory, loadConfirmedCategoryHistory } from "../lib/categoryHistory";
import { defaultCostBehavior } from "../lib/expenseCostBehavior";
import { categoryFromRules, loadCategoryRules } from "../lib/categoryRules";
import { columnsNeedConfirmation, detectColumns } from "../lib/csvColumnDetection";
import {
  createImportCategoriser,
  type ImportCategoriser,
  type ImportCategoryDecision,
} from "../lib/importCategoriser";
import { expenseDuplicateKeysOf } from "../lib/expenseDuplicateIdentity";
import { parseCsv, type ParsedCsv } from "../lib/csvParse";
import { detectDateFormatFromRecords, validateMapping } from "../lib/csvPreviewChecks";
import { lockExpenseDuplicateWriteGate, lockSalesDuplicateWriteGate } from "../lib/recordLock";
import { resolveAvailableFundsClassification } from "./availableFundsBaseline.service";
import type {
  ColumnMapping,
  ConfirmInput,
  ConfirmResult,
  CsvOperationTimings,
  ImportRecordType,
  MixedStrategy,
  PreviewOptions,
  PreviewResult,
  PreviousCsvImport,
  RowCorrections,
  SkippedRow,
  StagedConfirmInput,
  StagedPreviewResult,
  TimedCsvResult,
} from "./csvImport/types";

export * from "./csvImport/types";
export { listImportBatches, listImportBatchesPage, getImportBatchStatus, type ImportBatchSummary } from "./csvImport/batchHistory";

/*
 * THERE IS NO ROW LIMIT. The file size is the limit: CSV_MAX_FILE_BYTES (5 MB),
 * checked by multer on upload and again in parseCsv for files read back from
 * Storage.
 *
 * There used to be a row cap (5,000, then 30,000, then 100,000), and owners
 * kept meeting it with ordinary files — a burger stall's three years of
 * per-sale history is 64,158 rows in 4.8 MB. Rows are what an import costs, but
 * 5 MB already bounds them: the shortest row an import can use
 * (`2026-01-01,a,1`) is 15 bytes, so the worst case is ~350,000 rows. Measured
 * against that file: ~1.4s to parse and ~64 MB of memory, and files above
 * SYNC_ROW_LIMIT run on the durable worker in CHUNK_SIZE checkpoints with a
 * renewed lease, so a large file costs worker time, not a request.
 *
 * What still guards the server is structure, not row count: MAX_CSV_TOTAL_CELLS
 * and MAX_CSV_ESTIMATED_PARSED_BYTES (lib/csvParse.ts) refuse a file of mostly-empty cells — a
 * 5 MB file of bare commas is over five million of them — while leaving room
 * for every file with real values in it.
 */

/**
 * The largest import still run inside the HTTP request.
 *
 * At the measured ~160µs a row, 2,000 rows is well under a second of insert
 * work — a wait a spinner covers honestly. Anything larger returns 202 with a
 * batch to poll, because a request that takes tens of seconds is a request a
 * gateway, a phone network or an impatient owner will kill halfway, and a
 * killed import is exactly the half-committed state this state machine exists
 * to make impossible.
 */
export const SYNC_ROW_LIMIT = 2_000;

/**
 * Rows committed per worker transaction. Small enough that one chunk's
 * transaction is short-lived (~0.2s measured), large enough that even the
 * largest 5 MB file is a few hundred checkpoints, not hundreds of thousands of
 * round trips.
 */
const CHUNK_SIZE = 1_000;

/** Recorded in mappingMeta so a stored batch says which parser produced it. */
export const CSV_PARSER_VERSION = "csv-import-v2";

const STAGED_UPLOAD_TTL_MS = 24 * 60 * 60_000;
export const STAGING_UPLOAD_LEASE_MS = 2 * 60_000;
const STAGE_CHUNK_ROWS = 1_000;
const STAGE_CHUNK_ENCODING = "header-matrix-json-gzip-v1";
const STAGE_TOTAL_MAX_INFLATED_BYTES = 32 * 1024 * 1024;
const STAGE_CHUNK_MAX_INFLATED_BYTES = STAGE_TOTAL_MAX_INFLATED_BYTES;
export const CSV_AMBIGUOUS_UPLOAD_TOMBSTONE_GRACE_MS = 5 * 60_000;
export const CSV_STAGE_OUTSTANDING_LIMIT = 5;
export const CSV_STAGE_OUTSTANDING_BYTES_LIMIT = 25 * 1024 * 1024;
export const CSV_STAGE_CREATION_HOURLY_LIMIT = 60;
const CSV_STAGE_CREATION_WINDOW_MS = 60 * 60_000;
const gzipAsync = promisify(gzip);
const gunzipAsync = promisify(gunzip);

/** Per-row skip reasons persisted on the batch. Capped so a wholly-broken
 * 5 MB file cannot turn resultSummary into a megabyte of JSON. */
const SKIPPED_SUMMARY_CAP = 500;

// Cell caps mirror the VARCHAR widths in schema.prisma. Checked at validation
// so an over-long cell becomes a named, fixable skip — before this, it was a
// raw Postgres 22001 thrown MID-INSERT, after earlier rows had already
// committed.
const CELL_LIMITS = { description: 255, vendor: 150, category: 100 } as const;

// Decimal(12,2): ten integer digits, two fraction digits. An amount that
// doesn't round-trip through two decimals would be silently reshaped by the
// column; both cases are rejected as the row's own problem instead.
const MAX_AMOUNT_EXCLUSIVE = 1e10;

const CSV_WORKER_ID = `csv:${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;
const SYNC_WORKER_ID = `csv-sync:${hostname()}:${process.pid}`;
const STAGE_WORKER_ID = `csv-stage:${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;
const CSV_LEASE_MS = 2 * 60_000;
const CSV_MAX_ATTEMPTS = 5;

function stageCreationRateKey(userId: number): string {
  return `csv-stage-create:u${userId}:${randomUUID()}`;
}

async function countCsvOutstanding(tx: Prisma.TransactionClient, userId: number) {
  const outstanding = await tx.cSVImportBatch.aggregate({
    where: {
      processingStatus: {
        in: [
          CsvImportProcessingStatus.STAGING,
          CsvImportProcessingStatus.STAGED,
          CsvImportProcessingStatus.PENDING,
          CsvImportProcessingStatus.PROCESSING,
        ],
      },
      businessProfile: { userId },
    },
    _count: { _all: true },
    _sum: { fileSizeBytes: true },
  });
  return { count: outstanding._count._all, bytes: outstanding._sum.fileSizeBytes ?? 0 };
}

/**
 * Makes room for one more upload of `additionalBytes`, then enforces the cap.
 *
 * An unconfirmed review stage is invisible in the app and usually abandoned:
 * the client's discard never runs when the app is killed or reloaded. So the
 * owner's oldest such stages are dropped to make room instead of blocking them
 * for a day. Confirmed imports and uploads still in flight are never evicted
 * and still count. The caller holds the user row lock, so creations serialise.
 */
async function assertCsvOutstandingCapacity(
  tx: Prisma.TransactionClient,
  userId: number,
  additionalBytes: number,
): Promise<void> {
  let outstanding = await countCsvOutstanding(tx, userId);
  const overCount = () => outstanding.count >= CSV_STAGE_OUTSTANDING_LIMIT;
  const overBytes = () => outstanding.bytes + additionalBytes > CSV_STAGE_OUTSTANDING_BYTES_LIMIT;
  if (overCount() || overBytes()) {
    // FOR UPDATE re-checks the status, so a stage confirmed meanwhile is skipped.
    const staged = await tx.$queryRaw<{ id: number; bytes: number | null }[]>(Prisma.sql`
      SELECT b."ImportBatch_ID" AS id, b."ImportBatch_FileSizeBytes" AS bytes
      FROM "CSVImportBatch" b
      JOIN "BusinessProfile" p ON p."BusinessProfile_ID" = b."BusinessProfile_ID"
      WHERE p."User_ID" = ${userId}
        AND b."ImportBatch_ProcessingStatus" = ${CsvImportProcessingStatus.STAGED}::"CsvImportProcessingStatus"
      ORDER BY b."ImportBatch_CreatedAt" ASC, b."ImportBatch_ID" ASC
      FOR UPDATE OF b
    `);
    const evict: number[] = [];
    for (const stage of staged) {
      if (!overCount() && !overBytes()) break;
      evict.push(stage.id);
      outstanding = { count: outstanding.count - 1, bytes: outstanding.bytes - (stage.bytes ?? 0) };
    }
    if (evict.length > 0) {
      await enqueueCsvSourcePurgesIfOrphaned(tx, evict);
      logger.info({ userId, evicted: evict.length }, "evicted oldest unconfirmed CSV stages to make room");
      outstanding = await countCsvOutstanding(tx, userId);
    }
  }
  if (overCount()) {
    throw new ApiError(
      429,
      `You have ${CSV_STAGE_OUTSTANDING_LIMIT} CSV imports still processing. Wait for one to finish and try again.`,
      { code: "CSV_STAGE_OUTSTANDING_LIMIT" },
    );
  }
  if (overBytes()) {
    throw new ApiError(
      413,
      "Your CSV imports still processing have reached the temporary storage limit. Wait for one to finish and try again.",
      { code: "CSV_STAGE_STORAGE_LIMIT" },
    );
  }
}

/** Carries WHICH stage failed up to the retry bookkeeping, so failureStage is
 * a diagnosis ("download", "parse") rather than a catch-all. */
class ImportStageError extends Error {
  constructor(
    public readonly stage: string,
    message: string,
  ) {
    super(message);
    this.name = "ImportStageError";
  }
}

/** Raised when a checkpoint or heartbeat finds the batch is no longer leased
 * by this attempt. The attempt must stop touching the row: another worker owns
 * it, and even a failure written from here would overwrite that worker's
 * state. Same discipline as ReceiptLeaseLostError in receiptScan/worker.ts. */
class CsvLeaseLostError extends Error {
  constructor(batchId: number) {
    super(`CSV import batch ${batchId} lease was reclaimed`);
    this.name = "CsvLeaseLostError";
  }
}

function stableCsvFailureCode(stage: string, error: unknown): string {
  if (error instanceof ApiError && error.code) return error.code;
  if (error instanceof Prisma.PrismaClientKnownRequestError) return error.code;
  if (error instanceof ImportStageError) return `CSV_${error.stage.toUpperCase()}_FAILED`;
  const kind = error instanceof Error ? error.name : "UnknownError";
  return `CSV_${stage.toUpperCase()}_FAILED_${kind}`.replace(/[^A-Z0-9_]/g, "_").slice(0, 100);
}

function safeCsvFailureSummary(stage: string, error: unknown): string {
  return `CSV import failed during ${stage} (${stableCsvFailureCode(stage, error)})`.slice(0, 500);
}

interface ImportLease {
  workerId: string;
  attemptCount: number;
}

/**
 * Prove this attempt still owns the batch and push the heartbeat forward.
 *
 * Called between the worker's long phases (download, parse, validate), none of
 * which writes anything: a 10 MB file off degraded Storage can outlast
 * CSV_LEASE_MS before the first chunk checkpoint, and a healthy long download
 * then reads as an abandoned lease to the next worker tick.
 */
/**
 * The predicate every write by this attempt carries.
 *
 * `a2fff99` fixed the path that mattered — a reclaimed lease no longer
 * replays chunks from row 0 — but the TERMINAL transitions still wrote by id
 * alone. An attempt that has lost the row can still reach them (the loss is
 * only detected on the next guarded write), and each of them rewrites status,
 * workerId and nextAttemptAt: complete would mark the new owner's in-flight
 * attempt COMPLETE and send the owner a summary notification built from stale
 * counts; defer would reset it to PENDING mid-chunk. Unreachable today is not
 * the same as guarded.
 */
function ownedByAttempt(batchId: number, lease: ImportLease) {
  return {
    id: batchId,
    processingStatus: CsvImportProcessingStatus.PROCESSING,
    workerId: lease.workerId,
    attemptCount: lease.attemptCount,
  };
}

async function heartbeatImportBatch(batchId: number, lease: ImportLease): Promise<void> {
  const beat = await prisma.cSVImportBatch.updateMany({
    where: {
      id: batchId,
      processingStatus: CsvImportProcessingStatus.PROCESSING,
      workerId: lease.workerId,
      attemptCount: lease.attemptCount,
    },
    data: { heartbeatAt: new Date() },
  });
  if (beat.count !== 1) throw new CsvLeaseLostError(batchId);
}

// ============================================================
// Parsing
// ============================================================

// The preview is a full-height table on the mapping screen now, not the
// seven-row window it was built for, so 20 rows left most of it empty on a
// laptop. 50 is still a trivial payload (a few tens of KB) and covers a full
// screen of scrolling on any display.
const PREVIEW_ROW_LIMIT = 50;

/** The skip reason for a row the owner removed on the review screen. */
export const REMOVED_IN_REVIEW = "Removed in review";

/** Rows beyond the preview sample returned for review; bounded so a broken file stays a small response. */
const REVIEW_ROW_LIMIT = 200;

/** Rows of existing records read per duplicate-candidate query. */
const DUPLICATE_CANDIDATE_PAGE = 1_000;
/** Dates or amounts per query, which bounds its parameter count. */
const DUPLICATE_FILTER_CHUNK = 500;

function chunked<T>(values: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let offset = 0; offset < values.length; offset += size) chunks.push(values.slice(offset, offset + size));
  return chunks;
}

/*
 * WHICH EXISTING RECORDS CAN MATCH AN UPLOADED ROW. Every duplicate key, for
 * expenses and sales alike, starts with the date and the amount, so a record
 * that differs in either can never match. Filtering on dates alone loaded
 * every record of a busy day to compare against a handful of rows; adding the
 * amounts keeps exactly the records a key could match.
 *
 * Each amount is rounded the way its key rounds it (centavos for expenses,
 * toFixed(2) for sales), so the filter cannot miss a record the key would
 * have found. Dates and amounts are chunked to bound parameters; the filters
 * for one date chunk cover every amount uploaded on those dates.
 */
function duplicateCandidateFilters(
  businessProfileId: number,
  kind: "expense" | "sales",
  outcomes: RowOutcome[],
): { businessProfileId: number; date: { in: Date[] }; amount: { in: Prisma.Decimal[] } }[] {
  const amountsByDate = new Map<string, Set<string>>();
  for (const outcome of outcomes) {
    if (outcome.kind !== kind) continue;
    const amount = kind === "expense"
      ? new Prisma.Decimal(outcome.data.amount).mul(100).round().div(100).toFixed(2)
      : Number(outcome.data.amount).toFixed(2);
    const amounts = amountsByDate.get(outcome.data.date) ?? new Set<string>();
    amounts.add(amount);
    amountsByDate.set(outcome.data.date, amounts);
  }
  const filters = [];
  for (const dates of chunked([...amountsByDate.keys()], DUPLICATE_FILTER_CHUNK)) {
    const amounts = [...new Set(dates.flatMap((date) => [...amountsByDate.get(date)!]))];
    for (const amountChunk of chunked(amounts, DUPLICATE_FILTER_CHUNK)) {
      filters.push({
        businessProfileId,
        date: { in: dates.map((date) => new Date(date)) },
        amount: { in: amountChunk.map((amount) => new Prisma.Decimal(amount)) },
      });
    }
  }
  return filters;
}

/**
 * Valid rows dated more than two years before the business's today. Owners do
 * backfill history, so this only feeds a warning; a file of mostly old dates
 * is also what a class list or a personal export looks like.
 */
function countOldRows(outcomes: RowOutcome[], latestDate: string): number {
  const cutoff = `${Number(latestDate.slice(0, 4)) - 2}${latestDate.slice(4)}`;
  return outcomes.filter((outcome) => outcome.kind !== "skip" && outcome.data.date < cutoff).length;
}

function summarisePreviewDuplicates(outcomes: RowOutcome[], existingKeys: Set<string> = new Set()) {
  const seen = new Set(existingKeys);
  const duplicateRows: number[] = [];
  let possibleDuplicateRows = 0;
  for (const outcome of outcomes) {
    if (outcome.kind === "skip") continue;
    const keys = outcome.kind === "expense"
      ? expenseDuplicateKeysOf({
          date: outcome.data.date,
          amount: outcome.data.amount,
          description: outcome.data.description,
          vendor: outcome.data.vendor,
        }).map((key) => `expense:${key}`)
      : [`sales:${duplicateKeyOf(new Date(outcome.data.date), outcome.data.amount, outcome.data.description)}`];
    // A row the owner cleared still counts as the original for any later row.
    if (!outcome.data.notDuplicate && keys.some((key) => seen.has(key))) {
      possibleDuplicateRows += 1;
      if (duplicateRows.length < 100) duplicateRows.push(outcome.row);
    }
    for (const key of keys) seen.add(key);
  }
  return { possibleDuplicateRows, duplicateRows, duplicateRowsTruncated: possibleDuplicateRows > duplicateRows.length };
}

/** The business's today, for rejecting rows dated after it. */
/**
 * A preview with no business attached (tests, an old batch's preview) cannot
 * know whose today applies, so it allows the latest calendar day anywhere:
 * UTC plus one. Every import that writes records passes the business's own day.
 */
function latestDateWithoutBusiness(): string {
  return utcDateKey(utcAddDays(utcToday(), 1));
}

function prepareParsedCsvPreview(
  parsed: ParsedCsv,
  options?: PreviewOptions,
  /** Only on upload: a file called "sales-sept.csv" is a hint about its rows. */
  fileName?: string,
  /** The business's today; see `latestDateWithoutBusiness` for the fallback. */
  latestDate: string = latestDateWithoutBusiness(),
): { result: PreviewResult; outcomes: RowOutcome[]; records: Record<string, string>[] } {
  const { records, headers } = parsed;
  if (options && records.length > 0) validateMapping(headers, options);
  // Detection reads further than the preview shows: 50 rows is what fits on a
  // screen, but a type column can easily be uniform for the first 50 rows of a
  // file that is sorted by kind.
  const sample = records.slice(0, DETECTION_SAMPLE_ROWS);
  const dateDetection = options
    ? detectDateFormat(records.map((record, index) => options.corrections?.[String(index + 2)]?.date ?? record[options.columnMapping.date] ?? "").filter(Boolean))
    : detectDateFormatFromRecords(records);
  const typeColumn = detectTypeColumn(sample);
  const dateFormat = options?.dateFormat ?? dateDetection.format;
  let validation: PreviewResult["validation"];
  let outcomes: RowOutcome[] = [];
  if (options && (options.dateFormat || !dateDetection.ambiguous)) {
    outcomes = validateRows(records, options.columnMapping, options.recordType, options.corrections, options.mixedStrategy, dateFormat, latestDate);
    const skipped = outcomes.filter((row): row is Extract<RowOutcome, { kind: "skip" }> => row.kind === "skip");
    validation = {
      validRows: outcomes.length - skipped.length,
      invalidRows: skipped.length,
      skipped: skipped.slice(0, 100).map(({ row, reason }) => ({ row, reason })),
      skippedTruncated: skipped.length > 100,
      oldRows: countOldRows(outcomes, latestDate),
      ...summarisePreviewDuplicates(outcomes),
    };
  }
  const detection = detectColumns(headers, sample, { typeColumn, fileName });
  const result: PreviewResult = {
    headers,
    previewRows: records.slice(0, PREVIEW_ROW_LIMIT),
    totalRows: records.length,
    availableFundsBaseline: null,
    detectedTypeColumn: typeColumn,
    columnsWithNegatives: columnsWithSignedAmounts(sample),
    detectedDateFormat: dateFormat,
    dateFormatAmbiguous: options?.dateFormat ? false : dateDetection.ambiguous,
    suggestedMapping: { ...detection.mapping, ...(typeColumn ? { recordType: typeColumn } : {}) },
    columnsNeedConfirmation: columnsNeedConfirmation(options?.columnMapping ?? detection.mapping),
    columnDetection: { unmapped: detection.unmapped, suggestedRecordType: detection.suggestedRecordType },
    ...(validation ? { validation } : {}),
  };
  return { result, outcomes, records };
}

function prepareCsvPreview(
  buffer: Buffer,
  options?: PreviewOptions,
): { result: PreviewResult; outcomes: RowOutcome[]; records: Record<string, string>[]; parsed: ParsedCsv } {
  const parsed = parseCsv(buffer);
  return { ...prepareParsedCsvPreview(parsed, options), parsed };
}

export function previewCsv(buffer: Buffer, options?: PreviewOptions): PreviewResult {
  return prepareCsvPreview(buffer, options).result;
}

async function previewParsedCsvForProfile(
  businessProfileId: number,
  parsed: ParsedCsv,
  options?: PreviewOptions,
): Promise<PreviewResult> {
  const profile = await prisma.businessProfile.findUniqueOrThrow({
    where: { id: businessProfileId },
    select: {
      timezone: true,
      availableFundsBaselineAt: true,
      availableFundsBaselineDate: true,
    },
  });
  const { result, outcomes, records } = prepareParsedCsvPreview(
    parsed,
    options,
    undefined,
    businessTodayKey(profile.timezone),
  );
  if (options && outcomes.length > 0) {
    const baselineDate = utcDateKey(profile.availableFundsBaselineDate);
    const matchingRowCount = outcomes.filter(
      (outcome) => outcome.kind !== "skip" && outcome.data.date === baselineDate,
    ).length;
    if (matchingRowCount > 0) {
      result.availableFundsBaseline = {
        baselineAt: profile.availableFundsBaselineAt.toISOString(),
        baselineDate,
        matchingRowCount,
      };
    }
  }
  let learned: Learned | undefined;
  if (options && options.recordType !== "sales") {
    const [history, rules] = await Promise.all([loadConfirmedCategoryHistory(businessProfileId), loadCategoryRules(businessProfileId)]);
    learned = { history, rules };
    const categorySuggestions: NonNullable<PreviewResult["categorySuggestions"]> = [];
    let suggestionCount = 0;
    for (let index = 0; index < records.length; index += 1) {
      const row = records[index]!;
      const correction = options.corrections?.[String(index + 2)];
      const category = correction?.category ?? (options.columnMapping.category ? row[options.columnMapping.category] : "");
      if (category?.trim()) continue;
      if (options.recordType === "mixed") {
        const amount = parseSignedAmount(correction?.amount ?? row[options.columnMapping.amount]);
        const kind = options.mixedStrategy === "sign"
          ? (amount !== null && amount < 0 ? "expense" : "sales")
          : classifyTypeValue(options.columnMapping.recordType ? row[options.columnMapping.recordType] : undefined);
        if (kind !== "expense") continue;
      }
      const description = correction?.description ?? row[options.columnMapping.description] ?? "";
      const vendor = options.columnMapping.vendor ? row[options.columnMapping.vendor] : undefined;
      const rule = categoryFromRules(rules, description, vendor);
      const match = rule ? { ...rule, source: "rule" as const } : categoryFromHistory(history, description, vendor);
      if (match) {
        suggestionCount += 1;
        if (categorySuggestions.length < 100) categorySuggestions.push({ row: index + 2, ...match });
      }
    }
    result.categorySuggestions = categorySuggestions;
    result.categorySuggestionsTruncated = suggestionCount > categorySuggestions.length;
  }
  if (!result.validation || outcomes.length === 0) return result;

  const existingKeys = new Set<string>();
  for (const kind of ["expense", "sales"] as const) {
    for (const where of duplicateCandidateFilters(businessProfileId, kind, outcomes)) {
      // Paged by id so a dense ledger is never held in memory at once.
      for (let after = 0; ;) {
        const page = { where: { ...where, id: { gt: after } }, orderBy: { id: "asc" as const }, take: DUPLICATE_CANDIDATE_PAGE };
        if (kind === "expense") {
          const candidates = await prisma.expenseRecord.findMany({
            ...page,
            select: { id: true, date: true, amount: true, description: true, vendor: true },
          });
          for (const candidate of candidates) {
            for (const key of expenseDuplicateKeysOf(candidate)) existingKeys.add(`expense:${key}`);
          }
          if (candidates.length < DUPLICATE_CANDIDATE_PAGE) break;
          after = candidates[candidates.length - 1]!.id;
        } else {
          const candidates = await prisma.salesReferenceRecord.findMany({
            ...page,
            select: { id: true, date: true, amount: true, description: true },
          });
          for (const candidate of candidates) {
            existingKeys.add(`sales:${duplicateKeyOf(candidate.date, candidate.amount, candidate.description)}`);
          }
          if (candidates.length < DUPLICATE_CANDIDATE_PAGE) break;
          after = candidates[candidates.length - 1]!.id;
        }
      }
    }
  }
  Object.assign(result.validation, summarisePreviewDuplicates(outcomes, existingKeys));
  if (options && options.recordType !== "sales") {
    Object.assign(
      result,
      await categoriseForReview(businessProfileId, records, outcomes, options, result.validation?.duplicateRows ?? [], learned),
    );
  }
  if (options) Object.assign(result, rowsForReview(records, outcomes, result));
  return result;
}

/**
 * The category every expense row will get, as the review screen shows it.
 *
 * Decided over the WHOLE file in file order, exactly as runImportChunks will,
 * so the counts are the import's and a new category proposed here is the one
 * the import creates. Per-row detail is returned only for rows on screen.
 */
async function categoriseForReview(
  businessProfileId: number,
  records: Record<string, string>[],
  outcomes: RowOutcome[],
  options: PreviewOptions,
  duplicateRows: number[],
  learned?: Learned,
): Promise<Pick<PreviewResult, "categorySummary" | "rowCategories">> {
  const { categoriser } = await loadImportCategoriser(businessProfileId, learned);
  const summary = { fromFile: 0, suggested: 0, uncategorised: 0 };
  const newCategories = new Map<string, number>();
  const decisions = new Map<number, ImportCategoryDecision>();
  for (const outcome of outcomes) {
    if (outcome.kind !== "expense") continue;
    const decision = categoriser.decide(outcome.data.category, outcome.data.description, outcome.data.vendor);
    decisions.set(outcome.row, decision);
    if (decision.name === categoriser.uncategorisedName) summary.uncategorised += 1;
    else if (decision.source === "file") summary.fromFile += 1;
    else summary.suggested += 1;
    if (decision.isNew) newCategories.set(decision.name, (newCategories.get(decision.name) ?? 0) + 1);
  }

  // Rows that are not importable yet still get the category they WOULD get,
  // so fixing a date does not also mean choosing a category.
  const rowCategories: NonNullable<PreviewResult["rowCategories"]> = [];
  const describe = (row: number) => {
    if (decisions.has(row)) return decisions.get(row)!;
    const record = records[row - 2];
    if (!record) return null;
    const fix = options.corrections?.[String(row)];
    const kind = options.recordType === "mixed" ? rowKind(record, options, fix?.amount) : "expense";
    if (kind !== "expense") return null;
    const pick = (field: keyof ColumnMapping) => (options.columnMapping[field] ? record[options.columnMapping[field]!] : undefined);
    return categoriser.decide(fix?.category ?? pick("category"), fix?.description ?? pick("description") ?? "", fix?.vendor ?? pick("vendor"));
  };
  const onScreen = new Set<number>();
  for (let row = 2; row < Math.min(records.length, PREVIEW_ROW_LIMIT) + 2; row += 1) onScreen.add(row);
  for (const row of reviewRowNumbers(outcomes, decisions, categoriser.uncategorisedName)) onScreen.add(row);
  for (const row of duplicateRows) onScreen.add(row);
  for (const row of [...onScreen].sort((a, b) => a - b)) {
    const decision = describe(row);
    if (decision) rowCategories.push({ row, ...decision });
  }

  return {
    rowCategories,
    categorySummary: {
      ...summary,
      newCategories: [...newCategories].map(([name, rows]) => ({ name, rows })).sort((a, b) => b.rows - a.rows),
    },
  };
}

/** Which kind a mixed-file row is, by the same readers validateRows uses. */
function rowKind(record: Record<string, string>, options: PreviewOptions, amountFix?: string): RowRecordType | null {
  if (options.mixedStrategy === "sign") {
    const amount = parseSignedAmount(amountFix ?? record[options.columnMapping.amount]);
    return amount === null ? null : amount < 0 ? "expense" : "sales";
  }
  return classifyTypeValue(options.columnMapping.recordType ? record[options.columnMapping.recordType] : undefined);
}

/** Rows past the preview sample that need a look: skipped, left uncategorised. First REVIEW_ROW_LIMIT, in file order. */
function reviewRowNumbers(
  outcomes: RowOutcome[],
  decisions: Map<number, ImportCategoryDecision>,
  uncategorisedName: string,
): number[] {
  const rows: number[] = [];
  for (const outcome of outcomes) {
    if (outcome.row < PREVIEW_ROW_LIMIT + 2) continue;
    const needsLook =
      (outcome.kind === "skip" && outcome.reason !== REMOVED_IN_REVIEW) ||
      decisions.get(outcome.row)?.name === uncategorisedName;
    if (needsLook) rows.push(outcome.row);
    if (rows.length >= REVIEW_ROW_LIMIT) break;
  }
  return rows;
}

/**
 * The raw cells of rows past the preview sample that need review — skipped,
 * possibly duplicated, or uncategorised — so the owner can fix them in place.
 */
function rowsForReview(
  records: Record<string, string>[],
  outcomes: RowOutcome[],
  result: PreviewResult,
): Pick<PreviewResult, "reviewRows" | "reviewRowsTruncated"> {
  const wanted = new Set<number>();
  for (const outcome of outcomes) {
    if (outcome.row < PREVIEW_ROW_LIMIT + 2) continue;
    if (outcome.kind === "skip" && outcome.reason !== REMOVED_IN_REVIEW) wanted.add(outcome.row);
  }
  for (const row of result.validation?.duplicateRows ?? []) if (row >= PREVIEW_ROW_LIMIT + 2) wanted.add(row);
  const uncategorised = new Set(
    (result.rowCategories ?? []).filter((entry) => entry.source === "none").map((entry) => entry.row),
  );
  for (const row of uncategorised) if (row >= PREVIEW_ROW_LIMIT + 2) wanted.add(row);
  const rows = [...wanted].sort((a, b) => a - b);
  return {
    reviewRows: rows.slice(0, REVIEW_ROW_LIMIT).map((row) => ({ row, values: records[row - 2]! })),
    reviewRowsTruncated: rows.length > REVIEW_ROW_LIMIT,
  };
}

/** Optional ownership-scoped preflight against records already saved. */
export async function previewCsvForProfile(
  userId: number,
  businessProfileId: number,
  buffer: Buffer,
  options?: PreviewOptions,
): Promise<PreviewResult> {
  await requireOwnedBusinessProfile(userId, businessProfileId);
  return previewParsedCsvForProfile(businessProfileId, parseCsv(buffer), options);
}

// ============================================================
// Single-upload staging
// ============================================================

interface StageMetadata {
  encoding: typeof STAGE_CHUNK_ENCODING;
  parserVersion: string;
  fileHash: string;
  delimiter: string;
  headers: string[];
}

type StagedBatchWithChunks = Prisma.CSVImportBatchGetPayload<{
  include: { stageChunks: true };
}>;

function jsonObject(value: Prisma.JsonValue | null): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function stageMetadataOf(batch: Pick<StagedBatchWithChunks, "mappingMeta" | "fileHash">): StageMetadata {
  const stage = jsonObject(batch.mappingMeta).stage;
  if (!stage || typeof stage !== "object" || Array.isArray(stage)) {
    throw new ApiError(409, "Staged CSV data is unavailable. Choose the file again.", {
      code: "CSV_STAGE_UNAVAILABLE",
    });
  }
  const raw = stage as Record<string, unknown>;
  const headers = raw.headers;
  if (
    raw.encoding !== STAGE_CHUNK_ENCODING ||
    raw.parserVersion !== CSV_PARSER_VERSION ||
    typeof raw.fileHash !== "string" ||
    raw.fileHash !== batch.fileHash ||
    typeof raw.delimiter !== "string" ||
    !Array.isArray(headers) ||
    headers.length === 0 ||
    !headers.every((header) => typeof header === "string")
  ) {
    throw new ApiError(409, "Staged CSV data is unavailable. Choose the file again.", {
      code: "CSV_STAGE_UNAVAILABLE",
    });
  }
  return {
    encoding: STAGE_CHUNK_ENCODING,
    parserVersion: CSV_PARSER_VERSION,
    fileHash: raw.fileHash,
    delimiter: raw.delimiter,
    headers: headers as string[],
  };
}

async function encodeStageChunks(records: Record<string, string>[], headers: string[]) {
  const chunks: { chunkIndex: number; rowCount: number; payload: Buffer; payloadHash: string }[] = [];
  let totalInflatedBytes = 0;
  for (let offset = 0; offset < records.length; offset += STAGE_CHUNK_ROWS) {
    const matrix = records.slice(offset, offset + STAGE_CHUNK_ROWS).map((record) =>
      headers.map((header) => record[header] ?? ""),
    );
    const rawPayload = Buffer.from(JSON.stringify(matrix), "utf8");
    totalInflatedBytes += rawPayload.byteLength;
    if (
      rawPayload.byteLength > STAGE_CHUNK_MAX_INFLATED_BYTES ||
      totalInflatedBytes > STAGE_TOTAL_MAX_INFLATED_BYTES
    ) {
      throw new ApiError(413, "This CSV is too complex to prepare safely. Split it into smaller files and try again.", {
        code: "CSV_STAGE_TOO_LARGE",
      });
    }
    const payload = await gzipAsync(rawPayload);
    chunks.push({
      chunkIndex: chunks.length,
      rowCount: matrix.length,
      payload,
      payloadHash: createHash("sha256").update(payload).digest("hex"),
    });
  }
  return chunks;
}

async function decodeStageChunks(batch: StagedBatchWithChunks): Promise<{
  parsed: ParsedCsv;
  decompressMs: number;
}> {
  const metadata = stageMetadataOf(batch);
  const totalRows = batch.totalRows;
  const chunks = [...batch.stageChunks].sort((left, right) => left.chunkIndex - right.chunkIndex);
  const expectedChunks = totalRows === null ? -1 : Math.ceil(totalRows / STAGE_CHUNK_ROWS);
  if (totalRows === null || totalRows <= 0 || chunks.length !== expectedChunks) {
    throw new ApiError(409, "Staged CSV data is unavailable. Choose the file again.", {
      code: "CSV_STAGE_UNAVAILABLE",
    });
  }

  const startedAt = performance.now();
  const records: Record<string, string>[] = [];
  let totalInflatedBytes = 0;
  try {
    for (let index = 0; index < chunks.length; index += 1) {
      const chunk = chunks[index]!;
      if (
        chunk.chunkIndex !== index ||
        createHash("sha256").update(chunk.payload).digest("hex") !== chunk.payloadHash
      ) {
        throw new Error("stage chunk integrity mismatch");
      }
      const inflated = await gunzipAsync(chunk.payload, { maxOutputLength: STAGE_CHUNK_MAX_INFLATED_BYTES });
      totalInflatedBytes += inflated.byteLength;
      if (totalInflatedBytes > STAGE_TOTAL_MAX_INFLATED_BYTES) {
        throw new Error("stage chunk payload exceeds its bound");
      }
      const matrix: unknown = JSON.parse(inflated.toString("utf8"));
      if (!Array.isArray(matrix) || matrix.length !== chunk.rowCount) {
        throw new Error("stage chunk row count mismatch");
      }
      for (const rawRow of matrix) {
        if (
          !Array.isArray(rawRow) ||
          rawRow.length !== metadata.headers.length ||
          !rawRow.every((cell) => typeof cell === "string")
        ) {
          throw new Error("stage chunk row shape mismatch");
        }
        const record = Object.fromEntries(
          metadata.headers.map((header, column) => [header, rawRow[column] as string]),
        ) as Record<string, string>;
        records.push(record);
      }
    }
  } catch {
    throw new ApiError(409, "Staged CSV data is unavailable. Choose the file again.", {
      code: "CSV_STAGE_UNAVAILABLE",
    });
  }
  if (records.length !== totalRows) {
    throw new ApiError(409, "Staged CSV data is unavailable. Choose the file again.", {
      code: "CSV_STAGE_UNAVAILABLE",
    });
  }
  return {
    parsed: { records, headers: metadata.headers, delimiter: metadata.delimiter },
    decompressMs: performance.now() - startedAt,
  };
}

function scopedStageKey(businessProfileId: number, requestedKey: string): string {
  return createHash("sha256")
    .update(`csv-stage-idempotency-v1\0${businessProfileId}\0${requestedKey}`)
    .digest("hex");
}

async function compensateCsvUploadAttempt(
  businessProfileId: number,
  batchId: number,
  fileReference: string,
): Promise<void> {
  try {
    await enqueueDetachedCsvSourcePurge(businessProfileId, batchId, fileReference, {
      notBefore: new Date(Date.now() + CSV_AMBIGUOUS_UPLOAD_TOMBSTONE_GRACE_MS),
    });
  } catch (error) {
    logger.error(
      { batchId, cleanupStage: "enqueue-tombstone", failureKind: error instanceof Error ? error.name : "unknown" },
      "CSV upload compensation could not persist its delayed purge",
    );
  }

  const deleted = await deleteCsvFile(fileReference).catch((error) => {
    logger.error(
      { batchId, cleanupStage: "immediate-delete", failureKind: error instanceof Error ? error.name : "unknown" },
      "CSV upload compensation immediate delete failed",
    );
    return false;
  });
  if (!deleted) {
    logger.warn({ batchId, cleanupStage: "immediate-delete" }, "CSV upload compensation left cleanup to its purge tombstone");
  }
}

async function stageResponse(
  batch: Pick<StagedBatchWithChunks, "stageId" | "stageExpiresAt" | "businessProfileId" | "fileHash">,
  result: PreviewResult,
): Promise<StagedPreviewResult> {
  if (!batch.stageId || !batch.stageExpiresAt) {
    throw new ApiError(409, "Staged CSV data is unavailable. Choose the file again.", {
      code: "CSV_STAGE_UNAVAILABLE",
    });
  }
  return {
    ...result,
    stagedUploadId: batch.stageId,
    stageExpiresAt: batch.stageExpiresAt.toISOString(),
    previousImport: await previousImportOf(batch.businessProfileId, batch.fileHash),
  };
}

/**
 * The latest finished import of byte-identical content into this business, so
 * the owner hears "you already imported this file" before the rows go in, not
 * after. A warning only: re-importing on purpose stays possible.
 */
async function previousImportOf(businessProfileId: number, fileHash: string | null): Promise<PreviousCsvImport | null> {
  if (!fileHash) return null;
  const earlier = await prisma.cSVImportBatch.findFirst({
    where: { businessProfileId, fileHash, processingStatus: CsvImportProcessingStatus.COMPLETE },
    orderBy: { id: "desc" },
    select: { id: true, title: true, totalRows: true, completedAt: true, createdAt: true },
  });
  return earlier
    ? {
        batchId: earlier.id,
        title: earlier.title,
        importedAt: (earlier.completedAt ?? earlier.createdAt).toISOString(),
        rows: earlier.totalRows,
      }
    : null;
}

async function ownedBatchByStageId(
  userId: number,
  businessProfileId: number,
  stageId: string,
): Promise<StagedBatchWithChunks> {
  const batch = await prisma.cSVImportBatch.findFirst({
    where: { stageId, businessProfileId, businessProfile: { userId } },
    include: { stageChunks: { orderBy: { chunkIndex: "asc" } } },
  });
  if (!batch) {
    throw new ApiError(404, "Staged CSV upload not found", { code: "CSV_STAGE_NOT_FOUND" });
  }
  return batch;
}

type PurgeStageOutcome = "missing" | "not-stage" | "not-expired" | "upload-active" | "purged";

async function purgeStagedBatch(
  batchId: number,
  options: {
    userId?: number;
    expiredBefore?: Date;
    staleStagingBefore?: Date;
    allowFreshStaging?: boolean;
  } = {},
): Promise<PurgeStageOutcome> {
  return prisma.$transaction(async (tx) => {
    const ownerFilter = options.userId === undefined
      ? Prisma.empty
      : Prisma.sql`AND p."User_ID" = ${options.userId}`;
    const rows = await tx.$queryRaw<{
      id: number;
      processingStatus: CsvImportProcessingStatus;
      stageExpiresAt: Date | null;
      createdAt: Date;
      heartbeatAt: Date | null;
    }[]>(Prisma.sql`
      SELECT
        b."ImportBatch_ID" AS id,
        b."ImportBatch_ProcessingStatus" AS "processingStatus",
        b."ImportBatch_StageExpiresAt" AS "stageExpiresAt",
        b."ImportBatch_CreatedAt" AS "createdAt",
        b."ImportBatch_HeartbeatAt" AS "heartbeatAt"
      FROM "CSVImportBatch" b
      JOIN "BusinessProfile" p ON p."BusinessProfile_ID" = b."BusinessProfile_ID"
      WHERE b."ImportBatch_ID" = ${batchId}
      ${ownerFilter}
      FOR UPDATE OF b
    `);
    const batch = rows[0];
    if (!batch) return "missing";
    if (
      batch.processingStatus !== CsvImportProcessingStatus.STAGING &&
      batch.processingStatus !== CsvImportProcessingStatus.STAGED
    ) return "not-stage";
    if (
      batch.processingStatus === CsvImportProcessingStatus.STAGING &&
      options.allowFreshStaging !== true &&
      batch.heartbeatAt !== null &&
      batch.heartbeatAt.getTime() > Date.now() - STAGING_UPLOAD_LEASE_MS
    ) return "upload-active";
    if (options.expiredBefore) {
      const expired = batch.stageExpiresAt !== null
        && batch.stageExpiresAt.getTime() <= options.expiredBefore.getTime();
      const staleUpload = batch.processingStatus === CsvImportProcessingStatus.STAGING
        && options.staleStagingBefore !== undefined
        && (batch.heartbeatAt === null || batch.heartbeatAt.getTime() <= options.staleStagingBefore.getTime());
      if (!expired && !staleUpload) return "not-expired";
    }

    const purgeOptions = batch.processingStatus === CsvImportProcessingStatus.STAGING
      ? { notBefore: new Date(Date.now() + CSV_AMBIGUOUS_UPLOAD_TOMBSTONE_GRACE_MS) }
      : {};
    await enqueueCsvSourcePurgesIfOrphaned(tx, [batch.id], purgeOptions);
    return "purged";
  });
}

async function assertStageUsable(batch: StagedBatchWithChunks): Promise<void> {
  if (batch.stageExpiresAt && batch.stageExpiresAt.getTime() <= Date.now()) {
    await purgeStagedBatch(batch.id, { expiredBefore: new Date(), allowFreshStaging: true });
    throw new ApiError(410, "This staged CSV upload has expired. Choose the file again.", {
      code: "CSV_STAGE_EXPIRED",
    });
  }
  if (batch.processingStatus === CsvImportProcessingStatus.STAGING) {
    const staleBefore = Date.now() - STAGING_UPLOAD_LEASE_MS;
    if (!batch.heartbeatAt || batch.heartbeatAt.getTime() <= staleBefore) {
      await purgeStagedBatch(batch.id, {
        staleStagingBefore: new Date(staleBefore),
      });
      throw new ApiError(410, "This staged CSV upload did not finish. Choose the file again.", {
        code: "CSV_STAGE_STALE",
      });
    }
    throw new ApiError(409, "This CSV upload is still being prepared. Try again shortly.", {
      code: "CSV_STAGE_UPLOADING",
    });
  }
  if (batch.processingStatus !== CsvImportProcessingStatus.STAGED) {
    throw new ApiError(409, "This staged CSV upload has already been confirmed.", {
      code: "CSV_STAGE_ALREADY_CONFIRMED",
    });
  }
}

export async function stageCsvUpload(
  userId: number,
  input: {
    businessProfileId: number;
    buffer: Buffer;
    originalname: string;
    idempotencyKey: string;
  },
): Promise<TimedCsvResult<StagedPreviewResult>> {
  const totalStartedAt = performance.now();
  await requireOwnedBusinessProfile(userId, input.businessProfileId);
  const fileHash = createHash("sha256").update(input.buffer).digest("hex");
  const idempotencyKey = scopedStageKey(input.businessProfileId, input.idempotencyKey);

  const replayStartedAt = performance.now();
  const existing = await prisma.cSVImportBatch.findFirst({
    where: { businessProfileId: input.businessProfileId, idempotencyKey },
    include: { stageChunks: { orderBy: { chunkIndex: "asc" } } },
  });
  if (existing) {
    if (existing.fileHash !== fileHash || existing.fileSizeBytes !== input.buffer.byteLength) {
      throw new ApiError(409, "This upload key was already used for a different CSV file.", {
        code: "CSV_STAGE_KEY_CONFLICT",
      });
    }
    await assertStageUsable(existing);
    const decoded = await decodeStageChunks(existing);
    const result = await stageResponse(existing, prepareParsedCsvPreview(decoded.parsed, undefined, input.originalname).result);
    const timings = {
      totalMs: performance.now() - totalStartedAt,
      chunkLoadMs: performance.now() - replayStartedAt - decoded.decompressMs,
      decompressMs: decoded.decompressMs,
    };
    logger.info(
      { batchId: existing.id, rows: existing.totalRows, bytes: existing.fileSizeBytes, replayed: true, ...roundedTimings(timings) },
      "CSV upload stage ready",
    );
    return { result, timings };
  }

    const parseStartedAt = performance.now();
    const parsed = parseCsv(input.buffer);
    if (parsed.records.length === 0) {
      throw new ApiError(
        400,
        "This file has no data rows to import — only a header (or nothing at all). Check that the export included the rows.",
      );
    }
    const preview = prepareParsedCsvPreview(parsed, undefined, input.originalname).result;
    const parseMs = performance.now() - parseStartedAt;

    const encodeStartedAt = performance.now();
    const chunks = await encodeStageChunks(parsed.records, parsed.headers);
    const chunkEncodeMs = performance.now() - encodeStartedAt;
    const stageId = randomUUID();
    const fileReference = csvFileReference(input.businessProfileId, stageId, input.originalname);
    const now = new Date();
    const stageExpiresAt = new Date(now.getTime() + STAGED_UPLOAD_TTL_MS);
    const stageMetadata: StageMetadata = {
      encoding: STAGE_CHUNK_ENCODING,
      parserVersion: CSV_PARSER_VERSION,
      fileHash,
      delimiter: parsed.delimiter,
      headers: parsed.headers,
    };

    const persistStartedAt = performance.now();
    let reservation: { batch: StagedBatchWithChunks; replayed: boolean };
    try {
      reservation = await prisma.$transaction(async (tx) => {
        const active = await tx.$queryRaw<{ id: number }[]>(Prisma.sql`
          SELECT u."User_ID" AS id
          FROM "User" u
          JOIN "BusinessProfile" p ON p."User_ID" = u."User_ID"
          WHERE u."User_ID" = ${userId}
            AND p."BusinessProfile_ID" = ${input.businessProfileId}
            AND u."User_Status" = ${AccountStatus.ACTIVE}::"AccountStatus"
          FOR UPDATE OF u
        `);
        if (active.length !== 1) {
          throw new ApiError(403, "This account can no longer upload files.", { code: "ACCOUNT_NOT_ACTIVE" });
        }

        const concurrentReplay = await tx.cSVImportBatch.findFirst({
          where: { businessProfileId: input.businessProfileId, idempotencyKey },
          include: { stageChunks: { orderBy: { chunkIndex: "asc" } } },
        });
        if (concurrentReplay) return { batch: concurrentReplay, replayed: true };

        await assertCsvOutstandingCapacity(tx, userId, input.buffer.byteLength);

        const creationCutoff = new Date(now.getTime() - CSV_STAGE_CREATION_WINDOW_MS);
        const recentCreations = await tx.apiRateLimit.findMany({
          where: {
            key: { startsWith: `csv-stage-create:u${userId}:` },
            windowStart: { gt: creationCutoff },
            expiresAt: { gt: now },
          },
          orderBy: { expiresAt: "asc" },
          take: CSV_STAGE_CREATION_HOURLY_LIMIT,
          select: { expiresAt: true },
        });
        if (recentCreations.length >= CSV_STAGE_CREATION_HOURLY_LIMIT) {
          const retryAfterSeconds = Math.max(
            1,
            Math.ceil((recentCreations[0]!.expiresAt.getTime() - now.getTime()) / 1_000),
          );
          throw new ApiError(429, "Too many new CSV uploads were started recently. Try again later.", {
            code: "CSV_STAGE_HOURLY_LIMIT",
            responseDetails: { retryAfterSeconds },
          });
        }

        await tx.apiRateLimit.create({
          data: {
            key: stageCreationRateKey(userId),
            windowStart: now,
            count: 1,
            expiresAt: new Date(now.getTime() + CSV_STAGE_CREATION_WINDOW_MS),
          },
        });
        const created = await tx.cSVImportBatch.create({
          data: {
            businessProfileId: input.businessProfileId,
            title: "CSV import",
            uploadDate: now,
            status: "Needs Review",
            processingStatus: CsvImportProcessingStatus.STAGING,
            idempotencyKey,
            fileHash,
            fileSizeBytes: input.buffer.byteLength,
            fileReference,
            totalRows: parsed.records.length,
            stageId,
            stageExpiresAt,
            heartbeatAt: now,
            workerId: STAGE_WORKER_ID,
            mappingMeta: {
              parserVersion: CSV_PARSER_VERSION,
              stage: stageMetadata,
            } as unknown as Prisma.InputJsonObject,
            stageChunks: {
              createMany: {
                data: chunks.map((chunk) => ({
                  chunkIndex: chunk.chunkIndex,
                  rowCount: chunk.rowCount,
                  payload: Uint8Array.from(chunk.payload),
                  payloadHash: chunk.payloadHash,
                })),
              },
            },
          },
          include: { stageChunks: { orderBy: { chunkIndex: "asc" } } },
        });
        return { batch: created, replayed: false };
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        const winner = await prisma.cSVImportBatch.findFirst({
          where: { businessProfileId: input.businessProfileId, idempotencyKey },
          include: { stageChunks: { orderBy: { chunkIndex: "asc" } } },
        });
        if (winner) {
          if (winner.fileHash !== fileHash || winner.fileSizeBytes !== input.buffer.byteLength) {
            throw new ApiError(409, "This upload key was already used for a different CSV file.", {
              code: "CSV_STAGE_KEY_CONFLICT",
            });
          }
          await assertStageUsable(winner);
          const decoded = await decodeStageChunks(winner);
          return {
            result: await stageResponse(winner, prepareParsedCsvPreview(decoded.parsed, undefined, input.originalname).result),
            timings: {
              totalMs: performance.now() - totalStartedAt,
              parseMs,
              chunkLoadMs: performance.now() - persistStartedAt - decoded.decompressMs,
              decompressMs: decoded.decompressMs,
            },
          };
        }
      }
      throw error;
    }

    const batch = reservation.batch;
    if (reservation.replayed) {
      if (batch.fileHash !== fileHash || batch.fileSizeBytes !== input.buffer.byteLength) {
        throw new ApiError(409, "This upload key was already used for a different CSV file.", {
          code: "CSV_STAGE_KEY_CONFLICT",
        });
      }
      await assertStageUsable(batch);
      const decoded = await decodeStageChunks(batch);
      return {
        result: await stageResponse(batch, prepareParsedCsvPreview(decoded.parsed, undefined, input.originalname).result),
        timings: {
          totalMs: performance.now() - totalStartedAt,
          parseMs,
          chunkLoadMs: performance.now() - persistStartedAt - decoded.decompressMs,
          decompressMs: decoded.decompressMs,
        },
      };
    }
    const chunkPersistMs = performance.now() - persistStartedAt;

    const storageStartedAt = performance.now();
    let stageLeaseLost = false;
    const heartbeatTimer = setInterval(() => {
      void prisma.cSVImportBatch.updateMany({
        where: {
          id: batch.id,
          stageId,
          processingStatus: CsvImportProcessingStatus.STAGING,
          workerId: STAGE_WORKER_ID,
        },
        data: { heartbeatAt: new Date() },
      }).then((updated) => {
        if (updated.count !== 1) stageLeaseLost = true;
      }).catch(() => undefined);
    }, Math.floor(STAGING_UPLOAD_LEASE_MS / 3));
    heartbeatTimer.unref();
    try {
      await uploadCsvFileAtReference(input.businessProfileId, fileReference, input.buffer);
      if (stageLeaseLost) {
        throw new ApiError(409, "This staged CSV upload is no longer available.", {
          code: "CSV_STAGE_NOT_FOUND",
        });
      }
      const stagedAt = new Date();
      const staged = await prisma.$transaction(async (tx) => {
        const active = await tx.$queryRaw<{ id: number }[]>(Prisma.sql`
          SELECT u."User_ID" AS id
          FROM "User" u
          JOIN "BusinessProfile" p ON p."User_ID" = u."User_ID"
          WHERE u."User_ID" = ${userId}
            AND p."BusinessProfile_ID" = ${input.businessProfileId}
            AND u."User_Status" = ${AccountStatus.ACTIVE}::"AccountStatus"
          FOR UPDATE OF u
        `);
        if (active.length !== 1) return { count: 0 };
        return tx.cSVImportBatch.updateMany({
          where: {
            id: batch.id,
            stageId,
            processingStatus: CsvImportProcessingStatus.STAGING,
            workerId: STAGE_WORKER_ID,
          },
          data: {
            processingStatus: CsvImportProcessingStatus.STAGED,
            stagedAt,
            heartbeatAt: null,
            workerId: null,
          },
        });
      });
      if (staged.count !== 1) {
        throw new ApiError(409, "This staged CSV upload is no longer available.", {
          code: "CSV_STAGE_NOT_FOUND",
        });
      }
      batch.processingStatus = CsvImportProcessingStatus.STAGED;
      batch.stagedAt = stagedAt;
    } catch (error) {
      await purgeStagedBatch(batch.id, { allowFreshStaging: true }).catch((cleanupError) => {
        logger.error({ batchId: batch.id, failureKind: cleanupError instanceof Error ? cleanupError.name : "unknown" }, "CSV stage cleanup failed");
      });
      await compensateCsvUploadAttempt(input.businessProfileId, batch.id, fileReference);
      throw error;
    } finally {
      clearInterval(heartbeatTimer);
    }
    const storageMs = performance.now() - storageStartedAt;
    const timings = {
      totalMs: performance.now() - totalStartedAt,
      parseMs,
      chunkEncodeMs,
      chunkPersistMs,
      storageMs,
    };
    logger.info(
      { batchId: batch.id, rows: parsed.records.length, bytes: input.buffer.byteLength, replayed: false, ...roundedTimings(timings) },
      "CSV upload stage ready",
    );
    return { result: await stageResponse(batch, preview), timings };
}

export async function previewStagedCsv(
  userId: number,
  businessProfileId: number,
  stageId: string,
  options: PreviewOptions,
): Promise<TimedCsvResult<StagedPreviewResult>> {
  const totalStartedAt = performance.now();
  const loadStartedAt = performance.now();
  const batch = await ownedBatchByStageId(userId, businessProfileId, stageId);
  await assertStageUsable(batch);
  const queryMs = performance.now() - loadStartedAt;
  const decoded = await decodeStageChunks(batch);
  const validationStartedAt = performance.now();
  const preview = await previewParsedCsvForProfile(batch.businessProfileId, decoded.parsed, options);
  const validationMs = performance.now() - validationStartedAt;
  const timings = {
    totalMs: performance.now() - totalStartedAt,
    chunkLoadMs: queryMs,
    decompressMs: decoded.decompressMs,
    validationMs,
  };
  logger.info(
    { batchId: batch.id, rows: batch.totalRows, ...roundedTimings(timings) },
    "CSV staged preview validated",
  );
  return { result: await stageResponse(batch, preview), timings };
}

export async function deleteStagedCsvUpload(userId: number, stageId: string): Promise<void> {
  const batch = await prisma.cSVImportBatch.findFirst({
    where: { stageId, businessProfile: { userId } },
    select: { id: true },
  });
  if (!batch) return;
  const outcome = await purgeStagedBatch(batch.id, { userId });
  if (outcome === "missing") return;
  if (outcome === "upload-active") {
    throw new ApiError(409, "This CSV upload is still being prepared. Try again shortly.", {
      code: "CSV_STAGE_UPLOADING",
    });
  }
  if (outcome !== "purged") {
    throw new ApiError(409, "This staged CSV upload has already been confirmed.", {
      code: "CSV_STAGE_ALREADY_CONFIRMED",
    });
  }
}

function roundedTimings(timings: CsvOperationTimings): Record<string, number> {
  return Object.fromEntries(
    Object.entries(timings).map(([key, value]) => [key, Math.round(value ?? 0)]),
  );
}

/**
 * Re-reads a past import's own file as a table, for the "preview" toggle on a
 * CSV-sourced record's origin panel.
 *
 * Ownership is checked via the batch's business profile rather than by
 * accepting a businessProfileId argument — the caller only has a batchId (it
 * came from a record the owner already has open), and trusting a caller-
 * supplied businessProfileId instead would let one owner's batchId be probed
 * against another's profile id.
 *
 * Returns null — never throws — when the batch doesn't exist, isn't the
 * caller's, or the file itself can no longer be fetched (already swept by
 * sourceCleanup, or a storage hiccup). Every one of those is "no preview to
 * show", identical to how the panel already treats a missing fileUrl; a 404 or
 * 500 here would take down a page that has a record perfectly capable of
 * rendering without this.
 */
export interface BatchPreviewResult extends PreviewResult {
  /** 1-based data row number of previewRows[0]; past 1 when the window was moved to the record's row. */
  firstRowNumber?: number;
  /** The rows that read as the asked-for record, 1-based. Empty when none could be found. */
  matchedRowNumbers?: number[];
  /** The same, for the record it may duplicate, when that came from this file too. */
  otherRowNumbers?: number[];
}

/**
 * The file rows a record came from. Records keep no row number, so a row
 * matches on what the import copied from it: the description and the amount,
 * narrowed by an ISO date cell when that still leaves more than one. Every
 * survivor is returned, so a row that appears twice in the file shows twice.
 */
export function locateRecordRows(
  records: Record<string, string>[],
  record: { date: string; description: string; amount: number },
): number[] {
  const text = (value: string) => value.trim().replace(/\s+/g, " ").toLowerCase();
  const money = (value: string) => {
    // Sign and accounting brackets are dropped: an expense may be written as -240 or (240).
    const cleaned = value.replace(/php|₱|,|\s|[()]/gi, "");
    const n = Number(cleaned);
    return cleaned !== "" && Number.isFinite(n) ? Math.abs(n) : null;
  };
  const description = text(record.description);
  const matches: number[] = [];
  records.forEach((row, index) => {
    const cells = Object.values(row);
    if (!cells.some((cell) => text(cell ?? "") === description)) return;
    if (!cells.some((cell) => { const n = money(cell ?? ""); return n !== null && Math.abs(n - record.amount) < 0.005; })) return;
    matches.push(index + 1);
  });
  if (matches.length < 2) return matches;
  const sameDay = matches.filter((n) => Object.values(records[n - 1]!).some((cell) => (cell ?? "").trim() === record.date));
  return sameDay.length > 0 ? sameDay : matches;
}

export async function previewImportBatch(
  userId: number,
  batchId: number,
  /** An expense from this batch whose row should be found and brought into view. */
  expenseId?: number,
  /** The expense it may duplicate; its rows are marked only if they fall in the same window. */
  otherExpenseId?: number,
): Promise<BatchPreviewResult | null> {
  const batch = await prisma.cSVImportBatch.findFirst({
    where: {
      id: batchId,
      businessProfile: { userId },
      processingStatus: { notIn: [CsvImportProcessingStatus.STAGING, CsvImportProcessingStatus.STAGED] },
    },
    select: { fileReference: true },
  });
  if (!batch?.fileReference) return null;

  const buffer = await downloadCsvFile(batch.fileReference);
  if (!buffer) return null;

  let prepared: ReturnType<typeof prepareCsvPreview>;
  try {
    prepared = prepareCsvPreview(buffer);
  } catch {
    // A file that no longer parses (corrupted in storage, truncated) is the
    // same "nothing to show" outcome as a missing one, not a 500.
    return null;
  }
  if (expenseId === undefined) return prepared.result;

  // Scoped to this batch, which the query above already proved is the caller's.
  const rowsOf = async (id: number | undefined) => {
    if (id === undefined) return null;
    const expense = await prisma.expenseRecord.findFirst({
      where: { id, importBatchId: batchId },
      select: { date: true, description: true, amount: true },
    });
    return expense
      ? locateRecordRows(prepared.records, {
          date: utcDateKey(expense.date),
          description: expense.description,
          amount: Number(expense.amount),
        })
      : null;
  };
  const matched = await rowsOf(expenseId);
  if (!matched) return prepared.result;
  const other = await rowsOf(otherExpenseId);
  const first = matched[0];
  // Keep the file's top in view unless the row is past it; then open a little above the row.
  const start = first !== undefined && first > PREVIEW_ROW_LIMIT ? Math.max(1, first - 10) : 1;
  const end = start + PREVIEW_ROW_LIMIT - 1;
  return {
    ...prepared.result,
    previewRows: prepared.records.slice(start - 1, end),
    firstRowNumber: start,
    matchedRowNumbers: matched.filter((n) => n >= start && n <= end),
    ...(other ? { otherRowNumbers: other.filter((n) => n >= start && n <= end && !matched.includes(n)) } : {}),
  };
}

// ============================================================
// Validation
// ============================================================

interface ValidRow {
  date: string;
  description: string;
  amount: number;
  category?: string;
  vendor?: string;
  /** The owner said on the review screen that this row is not a duplicate. */
  notDuplicate?: boolean;
}

/**
 * Every data row's fate, in file order.
 *
 * Ordered outcomes rather than three separate arrays because the durable
 * worker resumes by ROW ORDINAL: "the first 3,000 data rows are committed"
 * only means something if validation is deterministic and order-preserving,
 * which a pure function over the parsed rows guarantees.
 */
type RowOutcome =
  | { kind: "skip"; row: number; reason: string }
  | { kind: "expense"; row: number; data: ValidRow }
  | { kind: "sales"; row: number; data: ValidRow };

interface CsvAvailableFundsClassification {
  baselineAt: string;
  baselineDate: string;
  defaultIncluded: boolean;
}

function resolveCsvAvailableFundsClassification(
  profile: {
    availableFundsBaselineAt: Date;
    availableFundsBaselineDate: Date;
  },
  outcomes: RowOutcome[],
  input: Pick<ConfirmInput, "includedInAvailableFundsBaseline" | "availableFundsBaselineAt" | "corrections">,
): CsvAvailableFundsClassification | null {
  const baselineDate = utcDateKey(profile.availableFundsBaselineDate);
  const matchingRows = new Set(
    outcomes.flatMap((outcome) =>
      outcome.kind !== "skip" && outcome.data.date === baselineDate ? [outcome.row] : []),
  );

  for (const [rawRow, correction] of Object.entries(input.corrections ?? {})) {
    if (
      correction.includedInAvailableFundsBaseline !== undefined
      && !matchingRows.has(Number(rawRow))
    ) {
      throw new ApiError(
        400,
        "A balance classification override must identify an importable transaction on the balance date",
        { code: "AVAILABLE_FUNDS_BASELINE_CLASSIFICATION_NOT_APPLICABLE" },
      );
    }
  }

  const hasClassification = input.includedInAvailableFundsBaseline !== undefined
    || input.availableFundsBaselineAt !== undefined;
  if (!hasClassification) return null;

  const resolved = resolveAvailableFundsClassification(
    profile,
    profile.availableFundsBaselineDate,
    input,
  );
  if (matchingRows.size === 0) {
    throw new ApiError(
      400,
      "Available funds baseline classification only applies when the import has transactions on the balance date",
      { code: "AVAILABLE_FUNDS_BASELINE_CLASSIFICATION_NOT_APPLICABLE" },
    );
  }
  return {
    baselineAt: resolved.availableFundsDeltaBaselineAt!.toISOString(),
    baselineDate,
    defaultIncluded: resolved.includedInAvailableFundsBaseline!,
  };
}

async function lockCsvRecordGates(
  tx: Prisma.TransactionClient,
  businessProfileId: number,
  outcomes: RowOutcome[],
): Promise<void> {
  if (outcomes.some((outcome) => outcome.kind === "expense")) {
    await lockExpenseDuplicateWriteGate(tx, businessProfileId);
  }
  if (outcomes.some((outcome) => outcome.kind === "sales")) {
    await lockSalesDuplicateWriteGate(tx, businessProfileId);
  }
}

/**
 * Splits the parsed file into rows that can be imported and rows that can't.
 *
 * Pure — no queries, no ordering dependency on the database. Pulling it out of
 * the old insert loop is what lets the inserts be batched at all, and it keeps
 * the skip reasons (and the order they are checked in) in one readable place.
 */
function validateRows(
  records: Record<string, string>[],
  mapping: ColumnMapping,
  recordType: ImportRecordType,
  corrections: RowCorrections = {},
  mixedStrategy: MixedStrategy | undefined,
  dateFormat: CsvDateFormat,
  /** The business's today (YYYY-MM-DD). A row dated after it is skipped. */
  latestDate: string,
): RowOutcome[] {
  const outcomes: RowOutcome[] = [];

  for (let i = 0; i < records.length; i++) {
    const row = records[i]!;
    const rowNumber = i + 2; // header is row 1, data is 1-indexed after it
    const fix = corrections[String(rowNumber)];
    const skip = (reason: string) => outcomes.push({ kind: "skip", row: rowNumber, reason });

    // Removed on the review screen. Still an outcome, in file order, so the
    // worker's resume-by-ordinal contract holds and the summary can name it.
    if (fix?.exclude) {
      skip(REMOVED_IN_REVIEW);
      continue;
    }

    // A correction stands in for the cell the file held, and is then checked
    // by exactly the same rules below — there is no path here that accepts a
    // corrected value the original format would have rejected.
    const rawDate = (fix?.date ?? row[mapping.date])?.trim();
    const rawDescription = (fix?.description ?? row[mapping.description])?.trim();
    const rawAmount = (fix?.amount ?? row[mapping.amount])?.trim();

    if (!rawDescription) {
      skip("Missing description");
      continue;
    }
    // Rejected, never truncated: a silently shortened description is a record
    // the owner can no longer match to their spreadsheet. Before this check
    // the row reached Postgres and threw a bare 22001 after earlier rows had
    // already committed.
    if (rawDescription.length > CELL_LIMITS.description) {
      skip(`Description is longer than ${CELL_LIMITS.description} characters`);
      continue;
    }

    /*
     * Parsed by the explicit calendar parser, never `new Date(rawDate)` — the
     * string constructor reads slash-dates month-first in SERVER-LOCAL time,
     * which on a UTC+8 host landed every such record one day early AND
     * swapped day with month whenever the day was ≤ 12. See lib/csvDates.ts.
     */
    const isoDate = rawDate ? parseCsvDate(rawDate, dateFormat) : null;
    if (!rawDate || !isoDate) {
      skip(`Invalid date: "${rawDate ?? ""}"`);
      continue;
    }
    if (isAfterToday(isoDate, latestDate)) {
      skip(`Future date: "${rawDate}"`);
      continue;
    }

    /*
     * Signed amounts are only meaningful under the "sign" strategy, so the
     * sign is read first and then discarded: a negative in a file that is NOT
     * using the convention stays the invalid amount it has always been, rather
     * than quietly becoming a positive one.
     */
    const signedAmount = parseSignedAmount(rawAmount);
    const usesSign = recordType === "mixed" && mixedStrategy === "sign";
    const amountNum = usesSign && signedAmount !== null ? Math.abs(signedAmount) : signedAmount;

    if (amountNum === null || !Number.isFinite(amountNum) || amountNum <= 0) {
      skip(`Invalid amount: "${rawAmount ?? ""}"`);
      continue;
    }
    // Decimal(12,2) guards: a figure the column would reshape is the row's
    // problem, named per row — not a mid-insert Postgres overflow.
    if (Math.abs(amountNum) >= MAX_AMOUNT_EXCLUSIVE) {
      skip(`Amount too large: "${rawAmount}"`);
      continue;
    }
    if (Number(amountNum.toFixed(2)) !== amountNum) {
      skip(`Invalid amount: "${rawAmount}" has more than two decimal places`);
      continue;
    }

    // Which of the two this row is. For a single-type import that is simply
    // what the owner chose; for a mixed one it comes from the file.
    let rowType: RowRecordType;
    if (recordType !== "mixed") {
      rowType = recordType;
    } else if (mixedStrategy === "sign") {
      // signedAmount is non-null here: amountNum derives from it.
      rowType = signedAmount! < 0 ? "expense" : "sales";
    } else {
      const rawType = mapping.recordType ? row[mapping.recordType] : undefined;
      const classified = classifyTypeValue(rawType);
      if (!classified) {
        skip(
          rawType?.trim()
            ? `Could not tell if "${rawType.trim()}" means a sale or an expense`
            : "Missing sale/expense value",
        );
        continue;
      }
      rowType = classified;
    }

    if (rowType === "expense") {
      const rawCategory = (fix?.category ?? (mapping.category ? row[mapping.category] : undefined))?.trim();
      /*
       * An empty category no longer skips the row. It is left undefined here
       * and decided when the rows are written (lib/importCategoriser): the
       * owner's history, then the business-first categoriser, then
       * Uncategorised, which the result screen counts. Skipping every expense
       * of a file that simply has no category column rejected the files owners
       * actually have.
       */
      if (rawCategory && rawCategory.length > CELL_LIMITS.category) {
        skip(`Category name is longer than ${CELL_LIMITS.category} characters`);
        continue;
      }
      // Checked last and never fatal when EMPTY — an empty vendor cell is
      // simply no vendor. An over-long one is still a rejection, not a silent
      // truncation.
      const rawVendor = (fix?.vendor ?? (mapping.vendor ? row[mapping.vendor] : undefined))?.trim();
      if (rawVendor && rawVendor.length > CELL_LIMITS.vendor) {
        skip(`Vendor is longer than ${CELL_LIMITS.vendor} characters`);
        continue;
      }
      outcomes.push({
        kind: "expense",
        row: rowNumber,
        data: {
          date: isoDate,
          description: rawDescription,
          amount: amountNum,
          category: rawCategory || undefined,
          vendor: rawVendor || undefined,
          ...(fix?.notDuplicate ? { notDuplicate: true } : {}),
        },
      });
    } else {
      outcomes.push({
        kind: "sales",
        row: rowNumber,
        data: { date: isoDate, description: rawDescription, amount: amountNum, ...(fix?.notDuplicate ? { notDuplicate: true } : {}) },
      });
    }
  }

  return outcomes;
}

/**
 * Resolves every category name the file mentions to an id, creating the ones
 * that don't exist yet — in two queries rather than one per unseen name.
 *
 * Names are deduplicated case-insensitively, which is what stops a file
 * containing both "Inventory" and "inventory" from silently creating two
 * categories that the owner then has to merge by hand.
 *
 * RACE-SAFE, in two layers. Two concurrent imports can both miss the same new
 * name in findMany; `skipDuplicates` (backed by the
 * @@unique([businessProfileId, name]) constraint) turns the loser's insert
 * into a no-op instead of a duplicate row, the P2002 catch covers a client
 * that surfaces the conflict as an error anyway, and the re-fetch afterwards
 * picks up WHOEVER won — so the returned map is complete either way.
 *
 * Exported for the concurrency test; production callers are this module only.
 */
async function resolveCategoriesWithCache(
  businessProfileId: number,
  names: string[],
  categoryIds?: Map<string, number>,
) {
  const byName = categoryIds ?? new Map<string, number>(
    (await prisma.expenseCategory.findMany({ where: { businessProfileId } }))
      .map((category) => [category.name.toLowerCase(), category.id] as const),
  );

  const missing = new Map<string, string>();
  for (const name of names) {
    const key = name.toLowerCase();
    if (!byName.has(key) && !missing.has(key)) missing.set(key, name);
  }

  if (missing.size > 0) {
    const profile = await prisma.businessProfile.findUnique({ where: { id: businessProfileId }, select: { type: true } });
    try {
      await prisma.expenseCategory.createMany({
        data: [...missing.values()].map((name) => ({
          businessProfileId, name, costBehavior: defaultCostBehavior(name, profile?.type),
        })),
        skipDuplicates: true,
      });
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) {
        throw error;
      }
    }
    const refreshed = await prisma.expenseCategory.findMany({ where: { businessProfileId } });
    for (const c of refreshed) {
      if (!byName.has(c.name.toLowerCase())) byName.set(c.name.toLowerCase(), c.id);
    }
    for (const key of missing.keys()) {
      if (!byName.has(key)) {
        // Unreachable unless the constraint or re-fetch misbehaves; better a
        // named 500 than a null categoryId reaching createMany.
        throw new ApiError(500, `Could not resolve category "${missing.get(key)}"`);
      }
    }
  }

  return byName;
}

export function resolveCategories(businessProfileId: number, names: string[]) {
  return resolveCategoriesWithCache(businessProfileId, names);
}

// ============================================================
// Batch bookkeeping
// ============================================================

/** The slice of resultSummary that accumulates across chunks and survives a
 * retry — everything the response reports that is not an Int column. */
interface ProgressSummary {
  importedExpenses: number;
  importedSales: number;
  largeExpenseFlagged: number;
  uncategorised: number;
  skipped: SkippedRow[];
  skippedTruncated: boolean;
  /** Skipped rows the owner corrected and imported later from History. */
  retriedRows: number[];
}

function emptyProgress(): ProgressSummary {
  return { importedExpenses: 0, importedSales: 0, largeExpenseFlagged: 0, uncategorised: 0, skipped: [], skippedTruncated: false, retriedRows: [] };
}

function readProgress(json: Prisma.JsonValue | null): ProgressSummary {
  const base = emptyProgress();
  if (!json || typeof json !== "object" || Array.isArray(json)) return base;
  const raw = json as Record<string, unknown>;
  return {
    importedExpenses: typeof raw.importedExpenses === "number" ? raw.importedExpenses : 0,
    importedSales: typeof raw.importedSales === "number" ? raw.importedSales : 0,
    largeExpenseFlagged: typeof raw.largeExpenseFlagged === "number" ? raw.largeExpenseFlagged : 0,
    uncategorised: typeof raw.uncategorised === "number" ? raw.uncategorised : 0,
    skipped: Array.isArray(raw.skipped) ? (raw.skipped as SkippedRow[]) : [],
    skippedTruncated: raw.skippedTruncated === true,
    retriedRows: Array.isArray(raw.retriedRows) ? raw.retriedRows.filter((row): row is number => Number.isInteger(row)) : [],
  };
}

interface StoredMappingMeta {
  columnMapping: ColumnMapping;
  recordType: ImportRecordType;
  mixedStrategy?: MixedStrategy;
  dateFormat: CsvDateFormat;
  corrections?: RowCorrections;
  /** The business's today when the import was confirmed; absent on older batches. */
  latestDate?: string;
  availableFundsClassification?: CsvAvailableFundsClassification;
}

/** Rehydrates what the worker needs from the batch's own row. Written by this
 * module at confirm time; the checks defend against a hand-edited row, not a
 * hostile one. */
function readMappingMeta(json: Prisma.JsonValue | null): StoredMappingMeta {
  const meta = (json && typeof json === "object" && !Array.isArray(json) ? json : {}) as Record<string, unknown>;
  const columnMapping = meta.columnMapping as ColumnMapping | undefined;
  if (!columnMapping?.date || !columnMapping.description || !columnMapping.amount) {
    throw new ImportStageError("validate", "Import metadata is missing its column mapping");
  }
  return {
    columnMapping,
    recordType: (meta.recordType as ImportRecordType | undefined) ?? "expense",
    mixedStrategy: (meta.mixedStrategy as MixedStrategy | null | undefined) ?? undefined,
    dateFormat: (meta.dateFormat as CsvDateFormat | undefined) ?? "iso",
    corrections: (meta.corrections as RowCorrections | null | undefined) ?? undefined,
    latestDate: typeof meta.latestDate === "string" ? meta.latestDate : undefined,
    availableFundsClassification:
      meta.availableFundsClassification
      && typeof meta.availableFundsClassification === "object"
      && !Array.isArray(meta.availableFundsClassification)
        ? meta.availableFundsClassification as unknown as CsvAvailableFundsClassification
        : undefined,
  };
}

type ImportProfile = {
  id: number;
  expectedMonthlyExpenses: Prisma.Decimal | null;
  largeExpenseThresholdPercent: Prisma.Decimal;
};

/**
 * The categoriser for one import, from this business's categories, its
 * rules, its confirmed history and its type. Call only after ownership is established.
 */
type Learned = { history: Awaited<ReturnType<typeof loadConfirmedCategoryHistory>>; rules: Awaited<ReturnType<typeof loadCategoryRules>> };

/** `learned` reuses history and rules the caller already read in this request. */
async function loadImportCategoriser(
  businessProfileId: number,
  learned?: Learned,
): Promise<{ categoriser: ImportCategoriser; categories: { id: number; name: string }[] }> {
  const [categories, history, profile, rules] = await Promise.all([
    prisma.expenseCategory.findMany({ where: { businessProfileId }, select: { id: true, name: true }, orderBy: { id: "asc" } }),
    learned?.history ?? loadConfirmedCategoryHistory(businessProfileId),
    prisma.businessProfile.findUnique({ where: { id: businessProfileId }, select: { type: true } }),
    learned?.rules ?? loadCategoryRules(businessProfileId),
  ]);
  return {
    categoriser: createImportCategoriser({ categories, history, businessType: profile?.type ?? null, rules }),
    categories,
  };
}

/**
 * Inserts the validated rows in bounded, transactional chunks with a
 * persisted checkpoint after each — the mechanism both the sync path and the
 * durable worker share.
 *
 * RESUME CONTRACT. `processedRows` counts data-row ORDINALS whose fate
 * (inserted or skipped) has COMMITTED, and it commits in the same transaction
 * as the inserts it describes. A retry therefore starts exactly after the
 * last committed chunk: it can neither re-insert rows that landed (the
 * checkpoint says they did) nor lose rows that didn't (the rollback took the
 * checkpoint with them). This only holds because validateRows is pure and
 * order-preserving over the same stored file and stored mappingMeta.
 */
async function runImportChunks(args: {
  batchId: number;
  userId: number;
  profile: ImportProfile;
  outcomes: RowOutcome[];
  startAtRow: number;
  lease: ImportLease;
  seed: { imported: number; skippedCount: number; flagged: number; progress: ProgressSummary };
  availableFundsClassification?: CsvAvailableFundsClassification;
  corrections?: RowCorrections;
}): Promise<void> {
  const {
    batchId,
    userId,
    profile,
    outcomes,
    startAtRow,
    lease,
    seed,
    availableFundsClassification,
    corrections,
  } = args;
  let imported = seed.imported;
  let skippedCount = seed.skippedCount;
  let flagged = seed.flagged;
  const progress = seed.progress;
  const hasExpenseRows = outcomes.slice(startAtRow).some((outcome) => outcome.kind === "expense");
  // The same decisions the review screen showed: built from the same inputs,
  // walked in the same file order. A category the owner typed is `category`
  // here and always wins; an empty one is suggested. See lib/importCategoriser.
  // One category read serves both the categoriser and the name-to-id cache.
  const loaded = hasExpenseRows ? await loadImportCategoriser(profile.id) : null;
  const categoriser = loaded?.categoriser ?? null;
  const categoryIds = new Map<string, number>();
  for (const category of loaded?.categories ?? []) {
    if (!categoryIds.has(category.name.toLowerCase())) categoryIds.set(category.name.toLowerCase(), category.id);
  }
  const categoryOf = (row: ValidRow) => categoriser!.decide(row.category, row.description, row.vendor).name;

  for (let at = startAtRow; at < outcomes.length; at += CHUNK_SIZE) {
    const chunk = outcomes.slice(at, at + CHUNK_SIZE);
    const expenseRows = chunk.filter((o): o is Extract<RowOutcome, { kind: "expense" }> => o.kind === "expense");
    const salesRows = chunk.filter((o): o is Extract<RowOutcome, { kind: "sales" }> => o.kind === "sales");
    const skips = chunk.filter((o): o is Extract<RowOutcome, { kind: "skip" }> => o.kind === "skip");

    // Outside the transaction on purpose: category creation is idempotent
    // (skipDuplicates + unique constraint), so a rolled-back chunk leaving a
    // created category behind is harmless — and keeping it out keeps the
    // transaction to exactly the writes the checkpoint vouches for.
    const expenseCategories = expenseRows.map((o) => categoryOf(o.data));
    if (expenseRows.length > 0) {
      await resolveCategoriesWithCache(profile.id, expenseCategories, categoryIds);
    }

    const createdExpenseIds: number[] = [];

    await prisma.$transaction(
      async (tx) => {
        let chunkFlagged = 0;
        let chunkLarge = 0;

        if (expenseRows.length > 0) {
          const created = await bulkCreateExpenseRecords(
            userId,
            profile,
            batchId,
            expenseRows.map((o, index) => ({
              categoryId: categoryIds.get(expenseCategories[index]!.toLowerCase())!,
              date: o.data.date,
              description: o.data.description,
              amount: o.data.amount,
              vendor: o.data.vendor,
              notDuplicate: o.data.notDuplicate,
              ...(o.data.date === availableFundsClassification?.baselineDate
                ? {
                    includedInAvailableFundsBaseline:
                      corrections?.[String(o.row)]?.includedInAvailableFundsBaseline
                      ?? availableFundsClassification.defaultIncluded,
                    availableFundsBaselineAt: availableFundsClassification.baselineAt,
                  }
                : {}),
            })),
            tx,
          );
          chunkFlagged += created.filter((r) => r.duplicateStatus === "Flagged").length;
          chunkLarge += created.filter((r) => r.largeExpenseFlag).length;
          createdExpenseIds.push(...created.map((r) => r.id));
        }

        if (salesRows.length > 0) {
          const created = await bulkCreateSalesRecords(
            userId,
            profile.id,
            batchId,
            salesRows.map((o) => ({
              ...o.data,
              ...(o.data.date === availableFundsClassification?.baselineDate
                ? {
                    includedInAvailableFundsBaseline:
                      corrections?.[String(o.row)]?.includedInAvailableFundsBaseline
                      ?? availableFundsClassification.defaultIncluded,
                    availableFundsBaselineAt: availableFundsClassification.baselineAt,
                  }
                : {}),
            })),
            tx,
          );
          chunkFlagged += created.filter((r) => r.duplicateStatus === "Flagged").length;
        }

        imported += expenseRows.length + salesRows.length;
        skippedCount += skips.length;
        flagged += chunkFlagged;
        progress.importedExpenses += expenseRows.length;
        progress.importedSales += salesRows.length;
        progress.largeExpenseFlagged += chunkLarge;
        progress.uncategorised += expenseCategories.filter((name) => name === categoriser?.uncategorisedName).length;
        for (const s of skips) {
          if (progress.skipped.length < SKIPPED_SUMMARY_CAP) progress.skipped.push({ row: s.row, reason: s.reason });
          else progress.skippedTruncated = true;
        }

        // Absolute figures rather than increments: this statement may be
        // retried by a reclaimed lease, and "set to what has committed" is
        // idempotent where "add what I think I did" is not.
        //
        // Conditional on the lease, and inside the chunk's own transaction, so
        // it is the inserts above that are gated: if another worker has
        // claimed this batch — which it may legitimately have done after a
        // long download — the row count is 0, the throw rolls this chunk's
        // expenses and sales back, and the loop stops. Without the predicate
        // both workers resume from the same checkpoint and every row lands
        // twice.
        const checkpoint = await tx.cSVImportBatch.updateMany({
          where: {
            id: batchId,
            processingStatus: CsvImportProcessingStatus.PROCESSING,
            workerId: lease.workerId,
            attemptCount: lease.attemptCount,
          },
          data: {
            processedRows: at + chunk.length,
            importedRows: imported,
            skippedRows: skippedCount,
            flaggedRows: flagged,
            heartbeatAt: new Date(),
            resultSummary: progress as unknown as Prisma.InputJsonObject,
          },
        });
        if (checkpoint.count !== 1) throw new CsvLeaseLostError(batchId);
      },
      { timeout: 60_000, maxWait: 10_000 },
    );

    // After COMMIT, because the jobs reference the records by FK. A crash in
    // this gap loses only the enqueue, and the hourly reconcile in
    // enqueueDailyProfileAnalyses re-creates jobs for records that have none.
    if (createdExpenseIds.length > 0) {
      await enqueueExpenseAnalyses(profile.id, createdExpenseIds).catch((error) => {
        logger.error(
          { batchId, failureKind: error instanceof Error ? error.name : "unknown" },
          "failed to enqueue imported expense analysis",
        );
      });
    }
  }
}

/**
 * The terminal happy transition: PROCESSING → COMPLETE, plus everything the
 * old code did after its inserts — the owner-facing status, the one summary
 * notification, and the coalesced profile-refresh analysis job.
 */
function csvUsageAction(userId: number, batchId: number) {
  return { userId, feature: UsageFeature.CSV_IMPORT, action: "csv.import", key: `batch:${batchId}` };
}

/*
 * A CSV import's unit is settled only by the transaction that wins the batch's
 * terminal transition, from the batch's persisted progress: any committed rows
 * mean the owner got an import (partial success is charged); none means a refund.
 * Deferrals settle nothing, and undo never refunds.
 */
async function settleCsvUsage(tx: Prisma.TransactionClient, batchId: number): Promise<void> {
  await settleCsvUsageForBatches(tx, [batchId]);
}

async function settleCsvUsageForBatches(tx: Prisma.TransactionClient, batchIds: number[]): Promise<void> {
  const batches = await tx.cSVImportBatch.findMany({
    where: { id: { in: batchIds } },
    select: { id: true, importedRows: true, businessProfile: { select: { userId: true } } },
  });
  const imported = new Map(batches.map((batch) => [batch.id, batch.importedRows > 0]));
  const keys = new Map(batches.map((batch) => [reservationKeyHash(csvUsageAction(batch.businessProfile.userId, batch.id)), batch.id]));
  const reservations = await tx.usageReservation.findMany({
    where: { keyHash: { in: [...keys.keys()] }, status: "RESERVED" },
    select: { id: true, keyHash: true, userId: true, cycleStart: true },
  });
  // One order for every settler (owner, then cycle), so two sweeps can never wait on each other's usage rows.
  reservations.sort((a, b) => a.userId - b.userId || a.cycleStart.getTime() - b.cycleStart.getTime() || a.id - b.id);
  for (const reservation of reservations) {
    const didImport = imported.get(keys.get(reservation.keyHash)!) === true;
    await settleUsage(tx, reservation.id, didImport ? "commit" : "refund", didImport ? "imported" : "nothing-imported");
  }
}

async function completeBatch(batchId: number, userId: number, businessProfileId: number, lease: ImportLease) {
  const batch = await prisma.cSVImportBatch.findUniqueOrThrow({ where: { id: batchId } });
  const progress = readProgress(batch.resultSummary);

  // Large-expense rows count as soon as they are saved, but they still sit in
  // the review queue as advice, so the batch points the owner there.
  const needsReview = batch.skippedRows > 0 || batch.flaggedRows > 0 || progress.largeExpenseFlagged > 0 || progress.uncategorised > 0;
  const status = needsReview ? "Needs Review" : "Completed";

  const updated = await prisma.$transaction(async (tx) => {
    const result = await tx.cSVImportBatch.updateMany({
      where: ownedByAttempt(batchId, lease),
      data: {
        status,
        processingStatus: CsvImportProcessingStatus.COMPLETE,
        completedAt: new Date(),
        workerId: null,
        failureStage: null,
        lastError: null,
      },
    });
    if (result.count === 1) {
      await tx.cSVImportStageChunk.deleteMany({ where: { importBatchId: batchId } });
      await settleCsvUsage(tx, batchId);
      // Inside the lease-guarded transition, so a retried worker never logs an import twice.
      await logCsvImported(tx, { id: batchId, businessProfileId, title: batch.title }, {
        expenses: progress.importedExpenses, sales: progress.importedSales, flagged: batch.flaggedRows, skipped: batch.skippedRows,
      });
      const parts: string[] = [];
      if (progress.uncategorised) parts.push(`${progress.uncategorised} ${progress.uncategorised === 1 ? "expense needs" : "expenses need"} a category`);
      if (batch.skippedRows) parts.push(`${batch.skippedRows} ${batch.skippedRows === 1 ? "row" : "rows"} skipped`);
      if (batch.flaggedRows) parts.push(`${batch.flaggedRows} flagged as possible duplicates`);
      if (progress.largeExpenseFlagged) parts.push(`${progress.largeExpenseFlagged} flagged as a large expense`);
      const imported = progress.importedExpenses + progress.importedSales;
      const summary = needsReview ? parts.join(", ") : `${imported} ${imported === 1 ? "record" : "records"} added`;
      await createNotification(
        userId, businessProfileId, needsReview ? NOTIFICATION_TYPES.NEEDS_REVIEW : NOTIFICATION_TYPES.IMPORT_COMPLETE,
        `CSV import "${batch.title.slice(0, 80)}": ${summary}`, { importBatchId: batchId }, tx,
      );
    }
    return result;
  });

  if (updated.count !== 1) {
    // Another attempt owns the row and will finish it, notification and
    // refresh included. Report what is actually there rather than what this
    // attempt believed.
    logger.warn({ batchId }, "csv import completion skipped: the lease was reclaimed");
    return prisma.cSVImportBatch.findUniqueOrThrow({ where: { id: batchId } });
  }

  await evaluateBudgetAlerts(userId, businessProfileId);

  // One refresh per profile per day no matter how many imports land — the
  // per-record TRANSACTION jobs are already enqueued per chunk.
  await enqueueProfileRefresh(businessProfileId).catch((error) => {
    logger.error(
      { batchId, failureKind: error instanceof Error ? error.name : "unknown" },
      "failed to enqueue profile refresh after import",
    );
  });

  return prisma.cSVImportBatch.findUniqueOrThrow({ where: { id: batchId } });
}

/**
 * Terminal failure: mark FAILED with the stage that broke, and compensate the
 * storage upload. The delete is best-effort — an orphaned object is a cost, a
 * throw here would mask the error that actually mattered.
 *
 * The status is claimed BEFORE the file is deleted, and only under this
 * attempt's lease. Deleting first would let an attempt that has already lost
 * the row destroy the stored file the new owner is about to download.
 */
async function failBatch(
  batchId: number,
  stage: string,
  error: unknown,
  lease: ImportLease,
  options: { deferSourcePurge?: boolean } = {},
): Promise<void> {
  const failed = await prisma.$transaction(async (tx) => {
    const result = await tx.cSVImportBatch.updateMany({
      where: ownedByAttempt(batchId, lease),
      data: {
        processingStatus: CsvImportProcessingStatus.FAILED,
        failureStage: stage,
        lastError: safeCsvFailureSummary(stage, error),
        workerId: null,
      },
    });
    if (result.count === 1) {
      await tx.cSVImportStageChunk.deleteMany({ where: { importBatchId: batchId } });
      await settleCsvUsage(tx, batchId);
      await enqueueCsvSourcePurgeForTerminalBatch(
        tx,
        batchId,
        options.deferSourcePurge
          ? { notBefore: new Date(Date.now() + CSV_AMBIGUOUS_UPLOAD_TOMBSTONE_GRACE_MS) }
          : {},
      );
    }
    return result;
  });
  if (failed.count !== 1) {
    logger.warn({ batchId, stage }, "csv import failure not recorded: the lease was reclaimed");
    return;
  }

}

/** Retryable failure: back off and hand the batch to the worker; terminal
 * once the attempt budget is spent. Mirrors the analysis worker's schedule. */
async function deferBatch(
  batchId: number,
  stage: string,
  error: unknown,
  attemptCount: number,
  lease: ImportLease,
): Promise<void> {
  if (attemptCount >= CSV_MAX_ATTEMPTS) {
    await failBatch(batchId, stage, error, lease);
    return;
  }
  const delayMinutes = Math.min(2 ** attemptCount, 60);
  const deferred = await prisma.cSVImportBatch.updateMany({
    where: ownedByAttempt(batchId, lease),
    data: {
      processingStatus: CsvImportProcessingStatus.PENDING,
      failureStage: stage,
      lastError: safeCsvFailureSummary(stage, error),
      nextAttemptAt: new Date(Date.now() + delayMinutes * 60_000),
      workerId: null,
    },
  });
  if (deferred.count !== 1) {
    logger.warn({ batchId, stage }, "csv import deferral skipped: the lease was reclaimed");
  }
}

/** The response a replayed idempotency key gets: the SAME logical import at
 * whatever stage it reached, rebuilt from the batch's own persisted counts. */
function replayResponse(
  batch: {
    id: number;
    title: string;
    status: string;
    processingStatus: CsvImportProcessingStatus;
    totalRows: number | null;
    importedRows: number;
    skippedRows: number;
    flaggedRows: number;
    resultSummary: Prisma.JsonValue | null;
    mappingMeta?: Prisma.JsonValue | null;
  },
  duplicateOfBatchId?: number,
): ConfirmResult {
  const progress = readProgress(batch.resultSummary);
  const storedDuplicate = jsonObject(batch.mappingMeta ?? null).duplicateOfBatchId;
  const duplicateId = duplicateOfBatchId ?? (typeof storedDuplicate === "number" ? storedDuplicate : undefined);
  return {
    batchId: batch.id,
    title: batch.title,
    status: batch.status,
    processingStatus: batch.processingStatus,
    totalRows: batch.totalRows ?? 0,
    imported: batch.importedRows,
    skipped: progress.skipped,
    skippedCount: batch.skippedRows,
    skippedTruncated: batch.skippedRows > progress.skipped.length,
    flagged: batch.flaggedRows,
    largeExpenseFlagged: progress.largeExpenseFlagged,
    importedExpenses: progress.importedExpenses,
    importedSales: progress.importedSales,
    uncategorised: progress.uncategorised,
    ...(duplicateId !== undefined ? { duplicateOfBatchId: duplicateId } : {}),
  };
}

// ============================================================
// Confirm
// ============================================================

/**
 * The key actually stored, which is the owner's key hashed WITH their profile.
 *
 * `CSVImportBatch.idempotencyKey` is globally unique, and the raw key used to
 * go into it verbatim. A client that sent something non-random — "import-1",
 * a date, a filename — therefore claimed that string for the whole
 * installation: every other business sending the same string got a 409 for an
 * import that was not theirs and could never be replayed, permanently. No data
 * crossed, but the key was theirs to hold forever.
 *
 * Hashing with the profile id is the same construction receiptScan/queue.ts
 * already uses for the upload key, so the two paths do not disagree about what
 * scoping an idempotency key means.
 */
function scopedImportKey(businessProfileId: number, requestedKey: string): string {
  return createHash("sha256").update(`csv-import-idempotency-v1\0${businessProfileId}\0${requestedKey}`).digest("hex");
}

/**
 * The batch a replay should observe.
 *
 * Two lookups because keys stored before scoping are raw. A legacy row is only
 * honoured for the profile that created it; one belonging to somebody else is
 * ignored rather than answered with a 409, which is the block this fixes.
 * Legacy rows age out, and nothing writes an unscoped key any more.
 */
async function findReplayableBatch(businessProfileId: number, scopedKey: string, requestedKey: string) {
  const candidates = await prisma.cSVImportBatch.findMany({
    where: { idempotencyKey: { in: [scopedKey, requestedKey] } },
  });
  return (
    candidates.find((batch) => batch.idempotencyKey === scopedKey) ??
    candidates.find((batch) => batch.businessProfileId === businessProfileId) ??
    null
  );
}

function stagedConfirmHash(input: StagedConfirmInput): string {
  const corrections = Object.entries(input.corrections ?? {})
    .sort(([left], [right]) => Number(left) - Number(right))
    .map(([row, value]) => [
      row,
      value.date ?? null,
      value.description ?? null,
      value.amount ?? null,
      value.category ?? null,
      // Appended only when used, so a confirmation made before these fields
      // existed hashes exactly as it did and its replay still matches.
      ...(value.vendor !== undefined
        || value.exclude
        || value.includedInAvailableFundsBaseline !== undefined
        ? [
            value.vendor ?? null,
            value.exclude === true,
            value.includedInAvailableFundsBaseline ?? null,
          ]
        : []),
      ...(value.notDuplicate ? ["notDuplicate"] : []),
    ]);
  const canonical = [
    input.title,
    input.recordType,
    input.mixedStrategy ?? null,
    input.dateFormat ?? null,
    [
      input.columnMapping.date,
      input.columnMapping.description,
      input.columnMapping.amount,
      input.columnMapping.category ?? null,
      input.columnMapping.vendor ?? null,
      input.columnMapping.recordType ?? null,
    ],
    corrections,
    ...(input.includedInAvailableFundsBaseline !== undefined
      || input.availableFundsBaselineAt !== undefined
      ? [
          input.includedInAvailableFundsBaseline ?? null,
          input.availableFundsBaselineAt ?? null,
        ]
      : []),
  ];
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

function legacyConfirmHash(fileHash: string, input: ConfirmInput): string {
  return createHash("sha256")
    .update("csv-import-confirm-v1\0")
    .update(fileHash)
    .update("\0")
    .update(stagedConfirmHash(input))
    .digest("hex");
}

function assertMatchingLegacyConfirmation(
  batch: { fileHash: string | null; confirmInputHash: string | null },
  fileHash: string,
  confirmInputHash: string,
): void {
  if (
    batch.fileHash !== fileHash ||
    (batch.confirmInputHash !== null && batch.confirmInputHash !== confirmInputHash)
  ) {
    throw new ApiError(409, "This import key was already used with different CSV data or import details.", {
      code: "CSV_IMPORT_KEY_CONFLICT",
    });
  }
}

function assertMatchingStagedConfirmation(
  batch: Pick<StagedBatchWithChunks, "confirmInputHash">,
  confirmInputHash: string,
): void {
  if (batch.confirmInputHash !== confirmInputHash) {
    throw new ApiError(409, "This staged CSV was already confirmed with different details.", {
      code: "CSV_STAGE_CONFIRM_CONFLICT",
    });
  }
}

export async function confirmStagedImport(
  userId: number,
  businessProfileId: number,
  stageId: string,
  input: StagedConfirmInput,
): Promise<TimedCsvResult<ConfirmResult>> {
  const totalStartedAt = performance.now();
  const confirmInputHash = stagedConfirmHash(input);
  const loadStartedAt = performance.now();
  const batch = await ownedBatchByStageId(userId, businessProfileId, stageId);
  const chunkLoadMs = performance.now() - loadStartedAt;

  if (
    batch.processingStatus !== CsvImportProcessingStatus.STAGING &&
    batch.processingStatus !== CsvImportProcessingStatus.STAGED
  ) {
    assertMatchingStagedConfirmation(batch, confirmInputHash);
    const timings = { totalMs: performance.now() - totalStartedAt, chunkLoadMs };
    return { result: replayResponse(batch), timings };
  }

  await assertStageUsable(batch);
  const decoded = await decodeStageChunks(batch);
  const records = decoded.parsed.records;
  if (records.length === 0) {
    throw new ApiError(400, "This file has no data rows to import.");
  }

  const validationStartedAt = performance.now();
  validateMapping(decoded.parsed.headers, input);
  const rawDateSamples = records
    .map((record, index) => (
      input.corrections?.[String(index + 2)]?.date ?? record[input.columnMapping.date] ?? ""
    ).trim())
    .filter(Boolean);
  let dateFormat: CsvDateFormat;
  if (input.dateFormat) {
    dateFormat = input.dateFormat;
  } else {
    const detection = detectDateFormat(rawDateSamples);
    if (detection.ambiguous) {
      const example = ambiguousDateExample(rawDateSamples);
      throw new ApiError(
        422,
        example
          ? `The dates in this file are ambiguous: "${example.raw}" could mean ${example.dmyIso} (day first) or ` +
              `${example.mdyIso} (month first). Re-submit with dateFormat set to "dmy" or "mdy".`
          : "The dates in this file mix day-first and month-first conventions. Re-submit with dateFormat set to \"dmy\" or \"mdy\".",
      );
    }
    dateFormat = detection.format;
  }

  const profile = await requireOwnedBusinessProfile(userId, batch.businessProfileId);
  const latestDate = businessTodayKey(profile.timezone);
  const outcomes = validateRows(
    records,
    input.columnMapping,
    input.recordType,
    input.corrections,
    input.mixedStrategy,
    dateFormat,
    latestDate,
  );
  const availableFundsClassification = resolveCsvAvailableFundsClassification(
    profile,
    outcomes,
    input,
  );
  const duplicateOf = await prisma.cSVImportBatch.findFirst({
    where: {
      businessProfileId: batch.businessProfileId,
      fileHash: batch.fileHash,
      processingStatus: CsvImportProcessingStatus.COMPLETE,
    },
    orderBy: { id: "desc" },
    select: { id: true },
  });
  const validationMs = performance.now() - validationStartedAt;
  const isAsync = records.length > SYNC_ROW_LIMIT;
  const confirmedAt = new Date();
  const mappingMeta = {
    ...jsonObject(batch.mappingMeta),
    parserVersion: CSV_PARSER_VERSION,
    columnMapping: input.columnMapping,
    recordType: input.recordType,
    mixedStrategy: input.mixedStrategy ?? null,
    dateFormat,
    latestDate,
    delimiter: decoded.parsed.delimiter,
    corrections: input.corrections ?? null,
    availableFundsClassification,
    duplicateOfBatchId: duplicateOf?.id ?? null,
  };
  const claim = await prisma.$transaction(async (tx) => {
    const active = await tx.$queryRaw<{ id: number }[]>(Prisma.sql`
      SELECT u."User_ID" AS id
      FROM "User" u
      JOIN "BusinessProfile" p ON p."User_ID" = u."User_ID"
      WHERE u."User_ID" = ${userId}
        AND p."BusinessProfile_ID" = ${batch.businessProfileId}
        AND u."User_Status" = ${AccountStatus.ACTIVE}::"AccountStatus"
      FOR UPDATE OF u
    `);
    if (active.length !== 1) {
      throw new ApiError(403, "This account can no longer import files.", { code: "ACCOUNT_NOT_ACTIVE" });
    }
    await lockCsvRecordGates(tx, batch.businessProfileId, outcomes);
    const lockedProfile = await tx.businessProfile.findUniqueOrThrow({
      where: { id: batch.businessProfileId },
      select: {
        availableFundsBaselineAt: true,
        availableFundsBaselineDate: true,
      },
    });
    resolveCsvAvailableFundsClassification(lockedProfile, outcomes, input);
    const claimed = await tx.cSVImportBatch.updateMany({
      where: {
        id: batch.id,
        stageId,
        processingStatus: CsvImportProcessingStatus.STAGED,
        stageExpiresAt: { gt: confirmedAt },
      },
      data: {
        title: input.title,
        processingStatus: isAsync
          ? CsvImportProcessingStatus.PENDING
          : CsvImportProcessingStatus.PROCESSING,
        mappingMeta: mappingMeta as unknown as Prisma.InputJsonObject,
        confirmInputHash,
        confirmedAt,
        attemptCount: isAsync ? 0 : 1,
        startedAt: isAsync ? null : confirmedAt,
        heartbeatAt: isAsync ? null : confirmedAt,
        workerId: isAsync ? null : SYNC_WORKER_ID,
        nextAttemptAt: confirmedAt,
      },
    });
    // The first commit attempt takes the batch's unit; over the limit, the claim rolls back with it.
    if (claimed.count === 1) await reserveUsage(tx, csvUsageAction(userId, batch.id));
    return claimed;
  });

  if (claim.count !== 1) {
    const current = await prisma.cSVImportBatch.findFirst({
      where: { stageId, businessProfileId, businessProfile: { userId } },
    });
    if (!current) {
      throw new ApiError(404, "Staged CSV upload not found", { code: "CSV_STAGE_NOT_FOUND" });
    }
    if (current.processingStatus === CsvImportProcessingStatus.STAGED) {
      throw new ApiError(410, "This staged CSV upload has expired. Choose the file again.", {
        code: "CSV_STAGE_EXPIRED",
      });
    }
    assertMatchingStagedConfirmation(current as StagedBatchWithChunks, confirmInputHash);
    const timings = {
      totalMs: performance.now() - totalStartedAt,
      chunkLoadMs,
      decompressMs: decoded.decompressMs,
      validationMs,
    };
    return { result: replayResponse(current), timings };
  }

  if (isAsync) {
    const result: ConfirmResult = {
      batchId: batch.id,
      title: input.title,
      status: batch.status,
      processingStatus: CsvImportProcessingStatus.PENDING,
      totalRows: records.length,
      imported: 0,
      skipped: [],
      skippedCount: 0,
      skippedTruncated: false,
      flagged: 0,
      largeExpenseFlagged: 0,
      importedExpenses: 0,
      importedSales: 0,
      uncategorised: 0,
      ...(duplicateOf ? { duplicateOfBatchId: duplicateOf.id } : {}),
    };
    const timings = {
      totalMs: performance.now() - totalStartedAt,
      parseMs: 0,
      chunkLoadMs,
      decompressMs: decoded.decompressMs,
      validationMs,
    };
    logger.info(
      { batchId: batch.id, rows: records.length, mode: "async", ...roundedTimings(timings) },
      "CSV staged import accepted",
    );
    return { result, timings };
  }

  const insertStartedAt = performance.now();
  try {
    await runImportChunks({
      batchId: batch.id,
      userId,
      profile,
      outcomes,
      startAtRow: 0,
      lease: { workerId: SYNC_WORKER_ID, attemptCount: 1 },
      seed: { imported: 0, skippedCount: 0, flagged: 0, progress: emptyProgress() },
      availableFundsClassification: availableFundsClassification ?? undefined,
      corrections: input.corrections,
    });
  } catch (error) {
    if (!(error instanceof CsvLeaseLostError)) {
      await deferBatch(batch.id, "insert", error, 1, { workerId: SYNC_WORKER_ID, attemptCount: 1 });
    }
    throw error;
  }
  const completed = await completeBatch(batch.id, userId, batch.businessProfileId, {
    workerId: SYNC_WORKER_ID,
    attemptCount: 1,
  });
  const insertMs = performance.now() - insertStartedAt;
  const progress = readProgress(completed.resultSummary);
  const result: ConfirmResult = {
    batchId: completed.id,
    title: completed.title,
    status: completed.status,
    processingStatus: completed.processingStatus,
    totalRows: records.length,
    imported: completed.importedRows,
    skipped: outcomes
      .filter((outcome): outcome is Extract<RowOutcome, { kind: "skip" }> => outcome.kind === "skip")
      .map((outcome) => ({ row: outcome.row, reason: outcome.reason })),
    skippedCount: completed.skippedRows,
    skippedTruncated: false,
    flagged: completed.flaggedRows,
    largeExpenseFlagged: progress.largeExpenseFlagged,
    importedExpenses: progress.importedExpenses,
    importedSales: progress.importedSales,
    uncategorised: progress.uncategorised,
    ...(duplicateOf ? { duplicateOfBatchId: duplicateOf.id } : {}),
  };
  const timings = {
    totalMs: performance.now() - totalStartedAt,
    parseMs: 0,
    chunkLoadMs,
    decompressMs: decoded.decompressMs,
    validationMs,
    insertMs,
  };
  logger.info(
    {
      batchId: batch.id,
      rows: records.length,
      mode: "sync",
      rowsPerSecond: insertMs > 0 ? Math.round((records.length / insertMs) * 1000) : records.length,
      ...roundedTimings(timings),
    },
    "CSV staged import completed",
  );
  return { result, timings };
}

export async function confirmImport(userId: number, input: ConfirmInput): Promise<ConfirmResult> {
  const profile = await requireOwnedBusinessProfile(userId, input.businessProfileId);
  const latestDate = businessTodayKey(profile.timezone);

  // Direct service callers (tests, scripts) may omit the key; they get a
  // fresh import each call, exactly the pre-idempotency behaviour. The HTTP
  // layer always sends one — its own or the deprecation shim's.
  const requestedKey = input.idempotencyKey ?? `service-${randomUUID()}`;
  const idempotencyKey = scopedImportKey(input.businessProfileId, requestedKey);
  const fileHash = createHash("sha256").update(input.buffer).digest("hex");
  const confirmInputHash = legacyConfirmHash(fileHash, input);

  /*
   * REPLAY CHECK FIRST — before parsing, before storage, before anything that
   * costs. A retried confirm (timeout, refresh, double-click) must observe
   * the import it already started, never start a second one.
   */
  const existing = await findReplayableBatch(input.businessProfileId, idempotencyKey, requestedKey);
  if (existing) {
    if (existing.businessProfileId !== input.businessProfileId) {
      // Unreachable now that the stored key carries the profile — a match
      // means a SHA-256 collision, not a reused key. Kept because replaying
      // another profile's counts would be a leak, and this is the one line
      // between that and a hash assumption.
      throw new ApiError(409, "This idempotency key was already used by a different import", {
        code: "CSV_IMPORT_KEY_CONFLICT",
      });
    }
    assertMatchingLegacyConfirmation(existing, fileHash, confirmInputHash);
    return replayResponse(existing);
  }

  const { records, delimiter, headers } = parseCsv(input.buffer);

  if (records.length === 0) {
    throw new ApiError(
      400,
      "This file has no data rows to import — only a header (or nothing at all). Check that the export included the rows.",
    );
  }
  validateMapping(headers, input);

  /*
   * The date convention is settled BEFORE any row is judged. If the owner
   * stated one it wins; otherwise the file must be unambiguous on its own,
   * because importing "05/01/2026" on a guess files the record four months
   * away and reports success.
   */
  const rawDateSamples = records.map((r, index) => (input.corrections?.[String(index + 2)]?.date ?? r[input.columnMapping.date] ?? "").trim()).filter(Boolean);
  let dateFormat: CsvDateFormat;
  if (input.dateFormat) {
    dateFormat = input.dateFormat;
  } else {
    const detection = detectDateFormat(rawDateSamples);
    if (detection.ambiguous) {
      const example = ambiguousDateExample(rawDateSamples);
      throw new ApiError(
        422,
        example
          ? `The dates in this file are ambiguous: "${example.raw}" could mean ${example.dmyIso} (day first) or ` +
              `${example.mdyIso} (month first). Re-submit with dateFormat set to "dmy" or "mdy".`
          : `The dates in this file mix day-first and month-first conventions. Re-submit with dateFormat set to "dmy" or "mdy".`,
      );
    }
    dateFormat = detection.format;
  }

  const outcomes = validateRows(
    records,
    input.columnMapping,
    input.recordType,
    input.corrections,
    input.mixedStrategy,
    dateFormat,
    latestDate,
  );
  const availableFundsClassification = resolveCsvAvailableFundsClassification(
    profile,
    outcomes,
    input,
  );

  // Same bytes already imported? Surfaced, not blocked — see ConfirmResult.
  const duplicateOf = await prisma.cSVImportBatch.findFirst({
    where: {
      businessProfileId: input.businessProfileId,
      fileHash,
      processingStatus: CsvImportProcessingStatus.COMPLETE,
    },
    orderBy: { id: "desc" },
    select: { id: true },
  });

  const isAsync = records.length > SYNC_ROW_LIMIT;

  /*
   * Everything the durable worker needs to redo this import from the stored
   * file alone — the request body does not survive the request, so the batch
   * row has to.
   */
  const mappingMeta = {
    parserVersion: CSV_PARSER_VERSION,
    columnMapping: input.columnMapping,
    recordType: input.recordType,
    mixedStrategy: input.mixedStrategy ?? null,
    dateFormat,
    latestDate,
    delimiter,
    corrections: input.corrections ?? null,
    availableFundsClassification,
    duplicateOfBatchId: duplicateOf?.id ?? null,
  };
  const fileReference = csvFileReference(input.businessProfileId, randomUUID(), input.originalname);

  /*
   * BATCH ROW BEFORE STORAGE UPLOAD — the reverse of the old order, which
   * uploaded first and could orphan an object nothing referenced if the
   * insert then failed. A row without its object is recoverable (the worker
   * retries, the sweep eventually fails it); an object without its row is
   * invisible forever.
   *
   * Both paths start life leased: the request itself holds the lease while it
   * uploads (and, on the sync path, inserts), so a worker tick cannot claim a
   * batch whose file is still in flight. The async path releases the lease —
   * flips to PENDING — only once the file is safely in storage.
   */
  let reservation: { batch: Prisma.CSVImportBatchGetPayload<Record<string, never>>; replayed: boolean };
  try {
    reservation = await prisma.$transaction(async (tx) => {
      const active = await tx.$queryRaw<{ id: number }[]>(Prisma.sql`
        SELECT u."User_ID" AS id
        FROM "User" u
        JOIN "BusinessProfile" p ON p."User_ID" = u."User_ID"
        WHERE u."User_ID" = ${userId}
          AND p."BusinessProfile_ID" = ${input.businessProfileId}
          AND u."User_Status" = ${AccountStatus.ACTIVE}::"AccountStatus"
        FOR UPDATE OF u
      `);
      if (active.length !== 1) {
        throw new ApiError(403, "This account can no longer import files.", { code: "ACCOUNT_NOT_ACTIVE" });
      }

      const replayCandidates = await tx.cSVImportBatch.findMany({
        where: {
          businessProfileId: input.businessProfileId,
          idempotencyKey: { in: [idempotencyKey, requestedKey] },
        },
      });
      const concurrentReplay = replayCandidates.find((candidate) => candidate.idempotencyKey === idempotencyKey)
        ?? replayCandidates[0];
      if (concurrentReplay) {
        assertMatchingLegacyConfirmation(concurrentReplay, fileHash, confirmInputHash);
        return { batch: concurrentReplay, replayed: true };
      }

      await lockCsvRecordGates(tx, input.businessProfileId, outcomes);
      const lockedProfile = await tx.businessProfile.findUniqueOrThrow({
        where: { id: input.businessProfileId },
        select: {
          availableFundsBaselineAt: true,
          availableFundsBaselineDate: true,
        },
      });
      resolveCsvAvailableFundsClassification(lockedProfile, outcomes, input);

      await assertCsvOutstandingCapacity(tx, userId, input.buffer.byteLength);
      const created = await tx.cSVImportBatch.create({
        data: {
          businessProfileId: input.businessProfileId,
          title: input.title,
          uploadDate: new Date(),
          status: "Needs Review",
          processingStatus: CsvImportProcessingStatus.PROCESSING,
          idempotencyKey,
          fileHash,
          confirmInputHash,
          fileSizeBytes: input.buffer.length,
          fileReference,
          totalRows: records.length,
          mappingMeta: mappingMeta as unknown as Prisma.InputJsonObject,
          attemptCount: isAsync ? 0 : 1,
          startedAt: new Date(),
          heartbeatAt: new Date(),
          workerId: SYNC_WORKER_ID,
        },
      });
      await reserveUsage(tx, csvUsageAction(userId, created.id));
      return { batch: created, replayed: false };
    });
  } catch (error) {
    // Two concurrent confirms with the same key: exactly one insert wins the
    // unique constraint; the loser replays the winner's import.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const winner = await prisma.cSVImportBatch.findUnique({ where: { idempotencyKey } });
      if (winner && winner.businessProfileId === input.businessProfileId) {
        assertMatchingLegacyConfirmation(winner, fileHash, confirmInputHash);
        return replayResponse(winner);
      }
    }
    throw error;
  }
  if (reservation.replayed) return replayResponse(reservation.batch);
  const batch = reservation.batch;

  let uploadLeaseLost = false;
  const uploadHeartbeat = setInterval(() => {
    void prisma.cSVImportBatch.updateMany({
      where: {
        id: batch.id,
        processingStatus: CsvImportProcessingStatus.PROCESSING,
        workerId: SYNC_WORKER_ID,
        attemptCount: batch.attemptCount,
      },
      data: { heartbeatAt: new Date() },
    }).then((updated) => {
      if (updated.count !== 1) uploadLeaseLost = true;
    }).catch(() => undefined);
  }, Math.floor(CSV_LEASE_MS / 3));
  uploadHeartbeat.unref();
  try {
    await uploadCsvFileAtReference(input.businessProfileId, fileReference, input.buffer);
    const finalized = uploadLeaseLost
      ? { count: 0 }
      : await prisma.$transaction(async (tx) => {
          const active = await tx.$queryRaw<{ id: number }[]>(Prisma.sql`
            SELECT u."User_ID" AS id
            FROM "User" u
            JOIN "BusinessProfile" p ON p."User_ID" = u."User_ID"
            WHERE u."User_ID" = ${userId}
              AND p."BusinessProfile_ID" = ${input.businessProfileId}
              AND u."User_Status" = ${AccountStatus.ACTIVE}::"AccountStatus"
            FOR UPDATE OF u
          `);
          if (active.length !== 1) return { count: 0 };
          return tx.cSVImportBatch.updateMany({
            where: {
              id: batch.id,
              processingStatus: CsvImportProcessingStatus.PROCESSING,
              workerId: SYNC_WORKER_ID,
              attemptCount: batch.attemptCount,
            },
            data: isAsync
              ? {
                  processingStatus: CsvImportProcessingStatus.PENDING,
                  workerId: null,
                  heartbeatAt: null,
                  nextAttemptAt: new Date(),
                }
              : { heartbeatAt: new Date() },
          });
        });
    if (finalized.count !== 1) {
      const lost = new ApiError(409, "This CSV import is no longer available.", {
        code: "CSV_IMPORT_RESERVATION_LOST",
      });
      throw lost;
    }
  } catch (error) {
    // Terminal, not retryable: the bytes lived only in this request, so
    // there is nothing for a later attempt to download.
    await failBatch(batch.id, "upload", error, {
      workerId: SYNC_WORKER_ID,
      attemptCount: batch.attemptCount,
    }, { deferSourcePurge: true }).catch((cleanupError) => {
      logger.error(
        { batchId: batch.id, cleanupStage: "persist-terminal-purge", failureKind: cleanupError instanceof Error ? cleanupError.name : "unknown" },
        "CSV upload failure could not persist terminal cleanup",
      );
    });
    await compensateCsvUploadAttempt(input.businessProfileId, batch.id, fileReference);
    throw error;
  } finally {
    clearInterval(uploadHeartbeat);
  }

  if (isAsync) {
    return {
      batchId: batch.id,
      title: batch.title,
      status: batch.status,
      processingStatus: CsvImportProcessingStatus.PENDING,
      totalRows: records.length,
      imported: 0,
      skipped: [],
      skippedCount: 0,
      skippedTruncated: false,
      flagged: 0,
      largeExpenseFlagged: 0,
      importedExpenses: 0,
      importedSales: 0,
      uncategorised: 0,
      ...(duplicateOf ? { duplicateOfBatchId: duplicateOf.id } : {}),
    };
  }

  try {
    await runImportChunks({
      batchId: batch.id,
      userId,
      profile,
      outcomes,
      startAtRow: 0,
      // The batch row was created with this worker id and attemptCount 1, so
      // the request holds the lease it is about to check itself against.
      lease: { workerId: SYNC_WORKER_ID, attemptCount: 1 },
      seed: { imported: 0, skippedCount: 0, flagged: 0, progress: emptyProgress() },
      availableFundsClassification: availableFundsClassification ?? undefined,
      corrections: input.corrections,
    });
  } catch (error) {
    /*
     * NOT terminal: the file is in storage and the checkpoint says exactly
     * how far the committed chunks got, so the durable worker can finish what
     * the request could not. The owner sees an error now and a completed
     * import shortly — never a silent half-import.
     *
     * Unless the worker has already taken the batch over (a request slow
     * enough for its heartbeat to go stale): then the row belongs to that
     * attempt and this one must not rewrite its status.
     */
    if (!(error instanceof CsvLeaseLostError)) {
      await deferBatch(batch.id, "insert", error, 1, { workerId: SYNC_WORKER_ID, attemptCount: 1 });
    }
    throw error;
  }

  const completed = await completeBatch(batch.id, userId, input.businessProfileId, {
    workerId: SYNC_WORKER_ID,
    attemptCount: 1,
  });
  const progress = readProgress(completed.resultSummary);

  return {
    batchId: completed.id,
    title: completed.title,
    status: completed.status,
    processingStatus: completed.processingStatus,
    totalRows: records.length,
    imported: completed.importedRows,
    // The full list, not the persisted (capped) copy — the sync path still
    // has every outcome in memory and small files are what it serves.
    skipped: outcomes.filter((o): o is Extract<RowOutcome, { kind: "skip" }> => o.kind === "skip")
      .map((o) => ({ row: o.row, reason: o.reason })),
    skippedCount: completed.skippedRows,
    skippedTruncated: false,
    flagged: completed.flaggedRows,
    largeExpenseFlagged: progress.largeExpenseFlagged,
    importedExpenses: progress.importedExpenses,
    importedSales: progress.importedSales,
    uncategorised: progress.uncategorised,
    ...(duplicateOf ? { duplicateOfBatchId: duplicateOf.id } : {}),
  };
}

// ============================================================
// Durable worker
// ============================================================

/**
 * Atomically lease one eligible batch — the same findFirst + conditional
 * updateMany race guard receiptScan.service uses. Eligible means "PENDING and
 * due" or "PROCESSING with a dead heartbeat" (a crashed request or worker).
 */
async function claimImportBatch() {
  const now = new Date();
  const staleBefore = new Date(now.getTime() - CSV_LEASE_MS);
  const eligible: Prisma.CSVImportBatchWhereInput = {
    businessProfile: { user: { status: AccountStatus.ACTIVE } },
    OR: [
      { processingStatus: CsvImportProcessingStatus.PENDING, nextAttemptAt: { lte: now } },
      {
        processingStatus: CsvImportProcessingStatus.PROCESSING,
        OR: [{ heartbeatAt: null }, { heartbeatAt: { lt: staleBefore } }],
      },
    ],
  };
  const candidate = await prisma.cSVImportBatch.findFirst({
    where: eligible,
    orderBy: [{ nextAttemptAt: "asc" }, { id: "asc" }],
    select: { id: true },
  });
  if (!candidate) return null;
  const claimed = await prisma.cSVImportBatch.updateMany({
    where: { id: candidate.id, ...eligible },
    data: {
      processingStatus: CsvImportProcessingStatus.PROCESSING,
      workerId: CSV_WORKER_ID,
      heartbeatAt: now,
      startedAt: now,
      attemptCount: { increment: 1 },
    },
  });
  if (claimed.count !== 1) return null;
  // Re-read AFTER the claim so attemptCount and the checkpoint reflect it.
  return prisma.cSVImportBatch.findUnique({ where: { id: candidate.id } });
}

type ClaimedBatch = NonNullable<Awaited<ReturnType<typeof claimImportBatch>>>;

async function processClaimedBatch(batch: ClaimedBatch): Promise<void> {
  const totalStartedAt = performance.now();
  const queueWaitMs = Math.max(0, Date.now() - batch.nextAttemptAt.getTime());
  const lease: ImportLease = { workerId: CSV_WORKER_ID, attemptCount: batch.attemptCount };
  let storageMs = 0;
  let parseMs = 0;
  let chunkLoadMs = 0;
  let decompressMs = 0;
  let validationMs = 0;
  let insertMs = 0;
  let stage = "restore";
  try {
    const profile = await prisma.businessProfile.findUnique({
      where: { id: batch.businessProfileId },
      select: { id: true, userId: true, expectedMonthlyExpenses: true, largeExpenseThresholdPercent: true, timezone: true },
    });
    if (!profile) {
      throw new ImportStageError("validate", "Business profile no longer exists");
    }
    const meta = readMappingMeta(batch.mappingMeta);
    let records: Record<string, string>[];

    if (batch.stageId) {
      const chunkLoadStartedAt = performance.now();
      const staged = await prisma.cSVImportBatch.findUnique({
        where: { id: batch.id },
        include: { stageChunks: { orderBy: { chunkIndex: "asc" } } },
      });
      chunkLoadMs = performance.now() - chunkLoadStartedAt;
      if (!staged) throw new CsvLeaseLostError(batch.id);
      try {
        const decoded = await decodeStageChunks(staged);
        records = decoded.parsed.records;
        decompressMs = decoded.decompressMs;
      } catch {
        throw new ImportStageError("restore", "Staged CSV data failed its integrity check");
      }
    } else {
      if (!batch.fileReference) {
        throw new ImportStageError("download", "No stored file is available for this import");
      }
      stage = "download";
      const storageStartedAt = performance.now();
      const buffer = await downloadCsvFile(batch.fileReference);
      storageMs = performance.now() - storageStartedAt;
      if (!buffer) throw new ImportStageError("download", "Stored CSV data could not be downloaded");
      await heartbeatImportBatch(batch.id, lease);

      stage = "parse";
      const parseStartedAt = performance.now();
      try {
        ({ records } = parseCsv(buffer));
      } catch {
        throw new ImportStageError("parse", "Stored CSV data could not be parsed");
      }
      parseMs = performance.now() - parseStartedAt;
    }
    await heartbeatImportBatch(batch.id, lease);

    stage = "validate";
    const validationStartedAt = performance.now();
    let outcomes: RowOutcome[];
    try {
      // The day the owner confirmed against, so a run that starts after
      // midnight imports exactly the rows the review said it would.
      outcomes = validateRows(
        records,
        meta.columnMapping,
        meta.recordType,
        meta.corrections,
        meta.mixedStrategy,
        meta.dateFormat,
        meta.latestDate ?? businessTodayKey(profile.timezone),
      );
    } catch {
      throw new ImportStageError("validate", "Stored CSV rows could not be validated");
    }
    validationMs = performance.now() - validationStartedAt;
    await heartbeatImportBatch(batch.id, lease);

    stage = "insert";
    const insertStartedAt = performance.now();
    await runImportChunks({
      batchId: batch.id,
      userId: profile.userId,
      profile,
      outcomes,
      startAtRow: batch.processedRows,
      lease,
      seed: {
        imported: batch.importedRows,
        skippedCount: batch.skippedRows,
        flagged: batch.flaggedRows,
        progress: readProgress(batch.resultSummary),
      },
      availableFundsClassification: meta.availableFundsClassification,
      corrections: meta.corrections,
    });

    await completeBatch(batch.id, profile.userId, batch.businessProfileId, lease);
    insertMs = performance.now() - insertStartedAt;
    const totalMs = performance.now() - totalStartedAt;
    const rowsProcessed = Math.max(0, outcomes.length - batch.processedRows);
    logger.info(
      {
        batchId: batch.id,
        attempt: batch.attemptCount,
        outcome: "complete",
        rows: outcomes.length,
        rowsProcessed,
        rowsPerSecond: insertMs > 0 ? Math.round((rowsProcessed / insertMs) * 1000) : rowsProcessed,
        queueWaitMs: Math.round(queueWaitMs),
        storageMs: Math.round(storageMs),
        parseMs: Math.round(parseMs),
        chunkLoadMs: Math.round(chunkLoadMs),
        decompressMs: Math.round(decompressMs),
        validationMs: Math.round(validationMs),
        insertMs: Math.round(insertMs),
        totalMs: Math.round(totalMs),
      },
      "CSV import worker attempt",
    );
  } catch (error) {
    const failureStage = error instanceof ImportStageError ? error.stage : stage;
    logger.info(
      {
        batchId: batch.id,
        attempt: batch.attemptCount,
        outcome: error instanceof CsvLeaseLostError ? "lease-lost" : "failed",
        failureStage,
        queueWaitMs: Math.round(queueWaitMs),
        storageMs: Math.round(storageMs),
        parseMs: Math.round(parseMs),
        chunkLoadMs: Math.round(chunkLoadMs),
        decompressMs: Math.round(decompressMs),
        validationMs: Math.round(validationMs),
        insertMs: Math.round(insertMs),
        totalMs: Math.round(performance.now() - totalStartedAt),
      },
      "CSV import worker attempt",
    );
    throw error;
  }
}

/** Runs at most one durable import attempt; the server scheduler calls this
 * repeatedly, beside the receipt and analysis workers. */
export async function runCsvImportWorkerOnce(): Promise<boolean> {
  const batch = await claimImportBatch();
  if (!batch) return false;
  try {
    await processClaimedBatch(batch);
  } catch (error) {
    // A newer attempt owns the row now; deferring it here would reset the
    // status, workerId and nextAttemptAt out from under that worker.
    if (error instanceof CsvLeaseLostError) {
      logger.warn({ batchId: batch.id }, "csv import lease reclaimed mid-attempt");
      return true;
    }
    const stage = error instanceof ImportStageError ? error.stage : "insert";
    logger.error(
      {
        batchId: batch.id,
        stage,
        failureKind: error instanceof Error ? error.name : "unknown",
        failureCode: stableCsvFailureCode(stage, error),
      },
      "csv import attempt failed",
    );
    await deferBatch(batch.id, stage, error, batch.attemptCount, {
      workerId: CSV_WORKER_ID,
      attemptCount: batch.attemptCount,
    });
  }
  return true;
}

/**
 * Orphan sweep: any batch still PENDING/PROCESSING a full day after it was
 * created, with its attempt budget spent, is dead — a process crashed between
 * the last increment and its bookkeeping. Marked FAILED so the owner's
 * history stops saying "importing…" about a file from yesterday, and so the
 * unique idempotency key stops pinning a zombie.
 */
export async function sweepStalledCsvImports(): Promise<number> {
  const now = new Date();
  const cutoff = new Date(now.getTime() - 24 * 60 * 60_000);
  const staleBefore = new Date(now.getTime() - CSV_LEASE_MS);
  const count = await prisma.$transaction(async (tx) => {
    const candidates = await tx.$queryRaw<{
      id: number;
      processingStatus: CsvImportProcessingStatus;
      stageId: string | null;
    }[]>(Prisma.sql`
      SELECT
        "ImportBatch_ID" AS id,
        "ImportBatch_ProcessingStatus" AS "processingStatus",
        "ImportBatch_StageID" AS "stageId"
      FROM "CSVImportBatch"
      WHERE "ImportBatch_CreatedAt" < ${cutoff}
        AND "ImportBatch_AttemptCount" >= ${CSV_MAX_ATTEMPTS}
        AND (
          (
            "ImportBatch_ProcessingStatus" = ${CsvImportProcessingStatus.PENDING}::"CsvImportProcessingStatus"
            AND "ImportBatch_NextAttemptAt" <= CURRENT_TIMESTAMP
          )
          OR (
            "ImportBatch_ProcessingStatus" = ${CsvImportProcessingStatus.PROCESSING}::"CsvImportProcessingStatus"
            AND (
              "ImportBatch_HeartbeatAt" IS NULL
              OR "ImportBatch_HeartbeatAt" <= ${staleBefore}
            )
          )
        )
      ORDER BY "ImportBatch_ID"
      FOR UPDATE SKIP LOCKED
      LIMIT 100
    `);
    const ids = candidates.map((candidate) => candidate.id);
    if (ids.length === 0) return 0;
    const failed = await tx.cSVImportBatch.updateMany({
      where: { id: { in: ids } },
      data: {
        processingStatus: CsvImportProcessingStatus.FAILED,
        failureStage: "stalled",
        lastError: "Import did not finish within 24 hours and its retries were exhausted",
        workerId: null,
        heartbeatAt: null,
      },
    });
    await tx.cSVImportStageChunk.deleteMany({ where: { importBatchId: { in: ids } } });
    await settleCsvUsageForBatches(tx, ids);
    for (const candidate of candidates) {
      const wasLegacyUploadReservation = candidate.stageId === null
        && candidate.processingStatus === CsvImportProcessingStatus.PROCESSING;
      await enqueueCsvSourcePurgeForTerminalBatch(
        tx,
        candidate.id,
        wasLegacyUploadReservation
          ? { notBefore: new Date(now.getTime() + CSV_AMBIGUOUS_UPLOAD_TOMBSTONE_GRACE_MS) }
          : {},
      );
    }
    return failed.count;
  });
  if (count > 0) logger.warn({ count }, "swept stalled csv imports to FAILED");
  return count;
}

/**
 * Removes abandoned upload reservations and review stages in bounded passes.
 * The purge helper re-locks every row before deleting it, so a stage confirmed
 * or heartbeated after this candidate read is preserved.
 */
export async function sweepExpiredCsvStages(): Promise<number> {
  const now = new Date();
  const staleStagingBefore = new Date(now.getTime() - STAGING_UPLOAD_LEASE_MS);
  const candidates = await prisma.cSVImportBatch.findMany({
    where: {
      OR: [
        {
          processingStatus: CsvImportProcessingStatus.STAGED,
          stageExpiresAt: { lte: now },
        },
        {
          processingStatus: CsvImportProcessingStatus.STAGING,
          OR: [
            { heartbeatAt: null },
            { heartbeatAt: { lte: staleStagingBefore } },
          ],
        },
      ],
    },
    select: { id: true },
    orderBy: [{ stageExpiresAt: "asc" }, { id: "asc" }],
    take: 100,
  });

  let purged = 0;
  for (const candidate of candidates) {
    const outcome = await purgeStagedBatch(candidate.id, {
      expiredBefore: now,
      staleStagingBefore,
    });
    if (outcome === "purged") purged += 1;
  }
  if (purged > 0) logger.info({ purged }, "swept expired CSV upload stages");
  return purged;
}

// ============================================================
// History review: skipped rows
// ============================================================

/** The cells of one skipped row as the import read them, for the owner to correct. */
export interface SkippedRowCells {
  date: string;
  description: string;
  amount: string;
  vendor: string;
  category: string;
}

type ReviewableBatch = {
  id: number;
  fileReference: string | null;
  mappingMeta: Prisma.JsonValue | null;
};

/**
 * The original rows of a finished import, or null once its stored file is
 * gone (retention purge, undo) or no longer parses.
 */
async function loadOriginalRows(batch: ReviewableBatch): Promise<Record<string, string>[] | null> {
  if (!batch.fileReference) return null;
  const buffer = await downloadCsvFile(batch.fileReference).catch(() => null);
  if (!buffer) return null;
  try {
    return parseCsv(buffer).records;
  } catch {
    return null;
  }
}

function cellsOf(record: Record<string, string>, mapping: ColumnMapping, fix: RowCorrections[string] | undefined): SkippedRowCells {
  const cell = (column: string | undefined) => (column ? record[column] ?? "" : "").trim();
  return {
    date: (fix?.date ?? cell(mapping.date)).trim(),
    description: (fix?.description ?? cell(mapping.description)).trim(),
    amount: (fix?.amount ?? cell(mapping.amount)).trim(),
    vendor: (fix?.vendor ?? cell(mapping.vendor)).trim(),
    category: (fix?.category ?? cell(mapping.category)).trim(),
  };
}

/** The open skipped rows of a batch, with their original cells where the file is still stored. */
export async function reviewSkippedRows(batch: ReviewableBatch & { resultSummary: Prisma.JsonValue | null }) {
  const progress = readProgress(batch.resultSummary);
  const retried = new Set(progress.retriedRows);
  const open = progress.skipped.filter((skip) => skip.reason !== REMOVED_IN_REVIEW && !retried.has(skip.row));
  let records: Record<string, string>[] | null = null;
  let meta: StoredMappingMeta | null = null;
  if (open.length > 0) {
    try {
      meta = readMappingMeta(batch.mappingMeta);
      records = await loadOriginalRows(batch);
    } catch {
      records = null;
    }
  }
  return {
    rows: open.map((skip) => {
      const record = records?.[skip.row - 2];
      return {
        row: skip.row,
        reason: skip.reason,
        cells: record && meta ? cellsOf(record, meta.columnMapping, meta.corrections?.[String(skip.row)]) : null,
      };
    }),
    truncated: progress.skippedTruncated,
    sourceAvailable: records !== null,
  };
}

export interface SkippedRowFix {
  date: string;
  description: string;
  amount: string;
  vendor?: string;
  category?: string;
}

function csvImportClosedForReview() {
  return new ApiError(409, "This import is no longer open for corrections.", { code: "CSV_IMPORT_CLOSED" });
}

function requireReviewableCsvBatch<T extends { status: string; processingStatus: CsvImportProcessingStatus }>(batch: T | null): T {
  if (!batch || batch.processingStatus === CsvImportProcessingStatus.STAGING || batch.processingStatus === CsvImportProcessingStatus.STAGED) {
    throw new ApiError(404, "Import batch not found");
  }
  if (batch.processingStatus !== CsvImportProcessingStatus.COMPLETE || batch.status === "Undone") {
    throw csvImportClosedForReview();
  }
  return batch;
}

async function lockCsvReviewBatch(tx: Prisma.TransactionClient, businessProfileId: number, batchId: number) {
  await tx.$queryRaw`SELECT "ImportBatch_ID" FROM "CSVImportBatch" WHERE "ImportBatch_ID" = ${batchId} AND "BusinessProfile_ID" = ${businessProfileId} FOR UPDATE`;
  return requireReviewableCsvBatch(await tx.cSVImportBatch.findFirst({
    where: { id: batchId, businessProfileId },
    select: { status: true, processingStatus: true, importedRows: true, skippedRows: true, flaggedRows: true, resultSummary: true },
  }));
}

function requireSkippedCsvRow(progress: ProgressSummary, rowNumber: number) {
  const skipped = progress.skipped.find(({ row }) => row === rowNumber);
  if (!skipped) throw new ApiError(404, "That row was not skipped by this import");
  if (progress.retriedRows.includes(rowNumber)) {
    throw new ApiError(409, "This row has already been imported.", { code: "CSV_ROW_ALREADY_IMPORTED" });
  }
  return skipped;
}

function requireRetryableCsvRow(progress: ProgressSummary, rowNumber: number) {
  if (requireSkippedCsvRow(progress, rowNumber).reason === REMOVED_IN_REVIEW) {
    throw new ApiError(409, "This row was removed from review.", { code: "CSV_ROW_REMOVED" });
  }
}

export async function dismissSkippedCsvRow(
  userId: number,
  businessProfileId: number,
  batchId: number,
  rowNumber: number,
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const profile = await requireOwnedBusinessProfile(userId, businessProfileId, tx);
    if (profile.archivedAt !== null) throw new ApiError(404, "Business profile not found");
    const batch = await lockCsvReviewBatch(tx, businessProfileId, batchId);
    const progress = readProgress(batch.resultSummary);
    const skipped = requireSkippedCsvRow(progress, rowNumber);
    if (skipped.reason === REMOVED_IN_REVIEW) return;

    skipped.reason = REMOVED_IN_REVIEW;
    await tx.cSVImportBatch.update({
      where: { id: batchId, businessProfileId },
      data: { resultSummary: progress as unknown as Prisma.InputJsonObject },
    });
  });
}

/**
 * Imports one skipped row of a finished import after the owner corrected it.
 *
 * The corrected cells go through validateRows, the same rules the import
 * itself applied, and the insert goes through the same bulk create, so a
 * retried row is flagged as a duplicate or a large expense exactly as it
 * would have been. The batch row is locked and its `retriedRows` re-read
 * inside the insert's transaction: a double tap or a second device imports
 * the row once and gets a 409 the second time.
 */
export async function retrySkippedCsvRow(
  userId: number,
  businessProfileId: number,
  batchId: number,
  rowNumber: number,
  fix: SkippedRowFix,
) {
  const profile = await requireOwnedBusinessProfile(userId, businessProfileId);
  if (profile.archivedAt !== null) throw new ApiError(404, "Business profile not found");
  const batch = requireReviewableCsvBatch(await prisma.cSVImportBatch.findFirst({
    where: { id: batchId, businessProfileId },
    select: { id: true, status: true, processingStatus: true, fileReference: true, mappingMeta: true, resultSummary: true },
  }));

  requireRetryableCsvRow(readProgress(batch.resultSummary), rowNumber);

  const records = await loadOriginalRows(batch);
  const record = records?.[rowNumber - 2];
  if (!record) {
    throw new ApiError(409, "The original file is no longer stored. Add this record by hand instead.", { code: "CSV_SOURCE_UNAVAILABLE" });
  }
  const meta = readMappingMeta(batch.mappingMeta);
  const [outcome] = validateRows(
    [record],
    meta.columnMapping,
    meta.recordType,
    { "2": { ...fix, notDuplicate: undefined, exclude: undefined } },
    meta.mixedStrategy,
    meta.dateFormat,
    businessTodayKey(profile.timezone),
  );
  if (!outcome) throw csvImportClosedForReview();
  if (outcome.kind === "skip") {
    throw new ApiError(422, `This row still can't be imported. ${outcome.reason}.`, { code: "CSV_ROW_INVALID", responseDetails: { reason: outcome.reason } });
  }
  const row = { ...outcome, row: rowNumber };

  let categoryId: number | undefined;
  if (row.kind === "expense") {
    const loaded = await loadImportCategoriser(profile.id);
    const name = loaded.categoriser.decide(row.data.category, row.data.description, row.data.vendor).name;
    const ids = new Map(loaded.categories.map((category) => [category.name.toLowerCase(), category.id] as const));
    await resolveCategoriesWithCache(profile.id, [name], ids);
    categoryId = ids.get(name.toLowerCase());
    if (categoryId === undefined) throw new ApiError(409, "The category for this row could not be found. Try again.");
  }
  const classification = meta.availableFundsClassification;
  const baseline = row.data.date === classification?.baselineDate
    ? { includedInAvailableFundsBaseline: classification.defaultIncluded, availableFundsBaselineAt: classification.baselineAt }
    : {};

  const created = await prisma.$transaction(async (tx) => {
    // Record gate first, then the batch: the order every record delete uses.
    await lockCsvRecordGates(tx, profile.id, [row]);
    const current = await lockCsvReviewBatch(tx, businessProfileId, batchId);
    const progress = readProgress(current.resultSummary);
    requireRetryableCsvRow(progress, rowNumber);

    const [saved] = row.kind === "expense"
      ? await bulkCreateExpenseRecords(userId, profile, batchId, [{
        categoryId: categoryId!,
        date: row.data.date,
        description: row.data.description,
        amount: row.data.amount,
        vendor: row.data.vendor,
        ...baseline,
      }], tx)
      : await bulkCreateSalesRecords(userId, profile.id, batchId, [{ ...row.data, ...baseline }], tx);
    if (!saved) throw csvImportClosedForReview();
    if (row.kind === "expense") await logRecordCreated(tx, "EXPENSE", await tx.expenseRecord.findUniqueOrThrow({ where: { id: saved.id } }));
    else await logRecordCreated(tx, "SALE", await tx.salesReferenceRecord.findUniqueOrThrow({ where: { id: saved.id } }));
    const duplicate = saved.duplicateStatus === "Flagged";
    const largeExpense = "largeExpenseFlag" in saved && saved.largeExpenseFlag === true;

    progress.retriedRows.push(rowNumber);
    if (row.kind === "expense") progress.importedExpenses += 1;
    else progress.importedSales += 1;
    if (largeExpense) progress.largeExpenseFlagged += 1;
    await tx.cSVImportBatch.update({
      where: { id: batchId },
      data: {
        importedRows: current.importedRows + 1,
        skippedRows: Math.max(0, current.skippedRows - 1),
        flaggedRows: current.flaggedRows + (duplicate ? 1 : 0),
        resultSummary: progress as unknown as Prisma.InputJsonObject,
      },
    });
    return { id: saved.id, type: row.kind, duplicate, largeExpense };
  }, { timeout: 30_000, maxWait: 10_000 });

  if (created.type === "expense") {
    await evaluateBudgetAlerts(userId, profile.id);
    await enqueueExpenseAnalyses(profile.id, [created.id]).catch((error) => {
      logger.error({ batchId, failureKind: error instanceof Error ? error.name : "unknown" }, "failed to enqueue retried row analysis");
    });
  }
  return { recordId: created.id, recordType: created.type, duplicate: created.duplicate, largeExpense: created.largeExpense };
}
