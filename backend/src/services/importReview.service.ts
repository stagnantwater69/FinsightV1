import { CsvImportProcessingStatus, Prisma, ReceiptPurgeMode } from "@prisma/client";
import { prisma } from "../config/prisma";
import { ApiError } from "../middleware/error.middleware";
import { requireOwnedBusinessProfile } from "../lib/ownership";
import { utcDateKey } from "../lib/dates";
import { REMOVED_IN_REVIEW, reviewSkippedRows } from "./csvImport.service";
import { countPendingDuplicateCandidates, listReceiptDuplicateCandidates } from "./receiptDuplicate.service";

/*
 * What History shows beside a "Needs review" import or scan: why it was
 * flagged, read from what the import already stored (duplicate links, large
 * expense flags, the skip reasons in resultSummary), never recomputed.
 * Every query is scoped to the owner's business profile.
 */

const LIST_LIMIT = 50;
const UNDONE = "Undone";

const recordSelect = {
  id: true,
  businessProfileId: true,
  date: true,
  description: true,
  amount: true,
  source: true,
  reviewStatus: true,
  duplicateStatus: true,
  duplicateOfRecordId: true,
  createdAt: true,
} as const;
const expenseSelect = { ...recordSelect, vendor: true, largeExpenseFlag: true } as const;

type RecordRow = Prisma.ExpenseRecordGetPayload<{ select: typeof recordSelect }> & { vendor?: string | null; largeExpenseFlag?: boolean };

function recordDto(record: RecordRow, type: "expense" | "sales") {
  return {
    id: record.id,
    type,
    businessProfileId: record.businessProfileId,
    date: utcDateKey(record.date),
    description: record.description,
    vendor: record.vendor ?? null,
    amount: Number(record.amount),
    source: record.source,
    reviewStatus: record.reviewStatus,
    duplicateStatus: record.duplicateStatus,
    duplicateOfRecordId: record.duplicateOfRecordId,
    largeExpenseFlag: record.largeExpenseFlag ?? false,
    createdAt: record.createdAt.toISOString(),
  };
}

export type ReviewRecord = ReturnType<typeof recordDto>;

/** A flagged copy with the record it matched; the match is null when it was deleted since. */
function pairDto(record: RecordRow & { duplicateOf: RecordRow | null }, type: "expense" | "sales", businessProfileId: number) {
  const match = record.duplicateOf?.businessProfileId === businessProfileId ? recordDto(record.duplicateOf, type) : null;
  return { record: recordDto(record, type), match };
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function sentence(parts: string[]): string | null {
  if (parts.length === 0) return null;
  if (parts.length === 1) return parts[0]!;
  return `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

/** Groups free-text skip reasons into the words an owner scans for. */
function skipKind(reason: string): [string, string] {
  if (reason.startsWith("Invalid date")) return ["invalid date", "invalid dates"];
  if (reason.startsWith("Future date")) return ["future date", "future dates"];
  if (reason.startsWith("Invalid amount") || reason.startsWith("Amount too large")) return ["invalid amount", "invalid amounts"];
  if (reason.startsWith("Missing description")) return ["missing description", "missing descriptions"];
  if (reason.includes("longer than")) return ["value too long", "values too long"];
  if (reason.includes("sale or an expense") || reason.startsWith("Missing sale/expense")) return ["row without a sale or expense type", "rows without a sale or expense type"];
  return ["skipped row", "skipped rows"];
}

function skippedPhrases(reasons: string[]): string[] {
  const groups = new Map<string, { words: [string, string]; n: number }>();
  for (const reason of reasons) {
    const words = skipKind(reason);
    const group = groups.get(words[0]) ?? { words, n: 0 };
    group.n += 1;
    groups.set(words[0], group);
  }
  return [...groups.values()].map(({ words, n }) => count(n, ...words));
}

function openSkips(resultSummary: Prisma.JsonValue | null): string[] {
  const raw = resultSummary && typeof resultSummary === "object" && !Array.isArray(resultSummary)
    ? resultSummary as Record<string, unknown>
    : {};
  const retried = new Set(Array.isArray(raw.retriedRows) ? raw.retriedRows : []);
  const skipped = Array.isArray(raw.skipped) ? raw.skipped as { row?: unknown; reason?: unknown }[] : [];
  return skipped
    .filter((skip) => typeof skip.reason === "string" && skip.reason !== REMOVED_IN_REVIEW && !retried.has(skip.row))
    .map((skip) => skip.reason as string);
}

async function groupCounts(
  delegate: "expense" | "sales",
  where: Prisma.ExpenseRecordWhereInput & Prisma.SalesReferenceRecordWhereInput,
): Promise<Map<number, number>> {
  const groups = delegate === "expense"
    ? await prisma.expenseRecord.groupBy({ by: ["importBatchId"], where, _count: { _all: true } })
    : await prisma.salesReferenceRecord.groupBy({ by: ["importBatchId"], where, _count: { _all: true } });
  return new Map(groups.filter((group) => group.importBatchId !== null).map((group) => [group.importBatchId!, group._count._all]));
}

/** The earlier finished import of the same file, per batch. */
async function earlierSameFile(businessProfileId: number, batches: { id: number; fileHash: string | null }[]) {
  const hashes = [...new Set(batches.map((batch) => batch.fileHash).filter((hash): hash is string => hash !== null))];
  const found = new Map<number, { id: number; title: string; uploadDate: string }>();
  if (hashes.length === 0) return found;
  const candidates = await prisma.cSVImportBatch.findMany({
    where: {
      businessProfileId,
      fileHash: { in: hashes },
      processingStatus: CsvImportProcessingStatus.COMPLETE,
      status: { not: UNDONE },
    },
    orderBy: { id: "asc" },
    select: { id: true, title: true, uploadDate: true, fileHash: true },
  });
  for (const batch of batches) {
    const earlier = candidates.find((candidate) => candidate.fileHash === batch.fileHash && candidate.id < batch.id);
    if (earlier) found.set(batch.id, { id: earlier.id, title: earlier.title, uploadDate: utcDateKey(earlier.uploadDate) });
  }
  return found;
}

export interface CsvReviewSummary {
  summary: string | null;
  possibleDuplicates: number;
  largeExpenses: number;
  skippedRows: number;
  duplicateImport: { id: number; title: string; uploadDate: string } | null;
}

/** One short reason line per CSV import on a History page. */
export async function csvReviewSummaries(userId: number, businessProfileId: number, batchIds: number[]): Promise<Map<number, CsvReviewSummary>> {
  const result = new Map<number, CsvReviewSummary>();
  if (batchIds.length === 0) return result;
  await activeProfile(userId, businessProfileId);
  const scope = { businessProfileId, importBatchId: { in: batchIds } };
  const [batches, expenseDuplicates, salesDuplicates, large] = await Promise.all([
    prisma.cSVImportBatch.findMany({
      where: { id: { in: batchIds }, businessProfileId },
      select: { id: true, status: true, processingStatus: true, fileHash: true, resultSummary: true },
    }),
    groupCounts("expense", { ...scope, duplicateStatus: "Flagged" }),
    groupCounts("sales", { ...scope, duplicateStatus: "Flagged" }),
    groupCounts("expense", { ...scope, largeExpenseFlag: true, reviewStatus: "Needs Review", duplicateStatus: { not: "Flagged" } }),
  ]);
  const live = batches.filter((batch) => batch.status !== UNDONE && batch.processingStatus === CsvImportProcessingStatus.COMPLETE);
  const sameFile = await earlierSameFile(businessProfileId, live);
  for (const batch of live) {
    const possibleDuplicates = (expenseDuplicates.get(batch.id) ?? 0) + (salesDuplicates.get(batch.id) ?? 0);
    const largeExpenses = large.get(batch.id) ?? 0;
    const skipped = openSkips(batch.resultSummary);
    // Once its rows are kept or deleted, re-importing the same file is settled.
    const duplicateImport = possibleDuplicates > 0 ? sameFile.get(batch.id) ?? null : null;
    const parts = [
      ...(duplicateImport ? ["Same file as an earlier import"] : []),
      ...(possibleDuplicates ? [count(possibleDuplicates, "possible duplicate", "possible duplicates")] : []),
      ...(largeExpenses ? [count(largeExpenses, "large expense", "large expenses")] : []),
      ...skippedPhrases(skipped),
    ];
    result.set(batch.id, { summary: sentence(parts), possibleDuplicates, largeExpenses, skippedRows: skipped.length, duplicateImport });
  }
  return result;
}

export interface ReceiptReviewSummary {
  summary: string | null;
  possibleDuplicates: number;
  largeExpenses: number;
}

/** One short reason line per receipt scan on a History page. */
export async function receiptReviewSummaries(userId: number, businessProfileId: number, scanIds: number[]): Promise<Map<number, ReceiptReviewSummary>> {
  const result = new Map<number, ReceiptReviewSummary>();
  if (scanIds.length === 0) return result;
  await activeProfile(userId, businessProfileId);
  const [scans, flagged, large] = await Promise.all([
    prisma.receiptScan.findMany({
      where: { id: { in: scanIds }, businessProfileId },
      select: { id: true, processingStatus: true, confirmationStatus: true, semanticFingerprint: true },
    }),
    prisma.expenseRecord.groupBy({
      by: ["receiptScanId"],
      where: { businessProfileId, receiptScanId: { in: scanIds }, duplicateStatus: "Flagged" },
      _count: { _all: true },
    }),
    prisma.expenseRecord.groupBy({
      by: ["receiptScanId"],
      where: { businessProfileId, receiptScanId: { in: scanIds }, largeExpenseFlag: true, reviewStatus: "Needs Review", duplicateStatus: { not: "Flagged" } },
      _count: { _all: true },
    }),
  ]);
  const reviewable = scans.filter((scan) => scan.confirmationStatus === "Pending" && scan.processingStatus === "Complete");
  const candidates = await countPendingDuplicateCandidates(businessProfileId, reviewable);
  const byScan = (groups: { receiptScanId: number | null; _count: { _all: number } }[]) =>
    new Map(groups.map((group) => [group.receiptScanId, group._count._all]));
  const flaggedByScan = byScan(flagged);
  const largeByScan = byScan(large);
  for (const scan of scans) {
    const confirmed = scan.confirmationStatus === "Confirmed";
    const possibleDuplicates = confirmed ? flaggedByScan.get(scan.id) ?? 0 : candidates.get(scan.id) ?? 0;
    const largeExpenses = confirmed ? largeByScan.get(scan.id) ?? 0 : 0;
    const parts = [
      ...(possibleDuplicates ? [confirmed
        ? count(possibleDuplicates, "possible duplicate", "possible duplicates")
        : possibleDuplicates === 1 ? "Looks like a receipt you already have" : `Looks like ${possibleDuplicates} receipts you already have`] : []),
      ...(largeExpenses ? [count(largeExpenses, "large expense", "large expenses")] : []),
    ];
    result.set(scan.id, { summary: sentence(parts), possibleDuplicates, largeExpenses });
  }
  return result;
}

async function activeProfile(userId: number, businessProfileId: number) {
  const profile = await requireOwnedBusinessProfile(userId, businessProfileId);
  if (profile.archivedAt !== null) throw new ApiError(404, "Business profile not found");
  return profile;
}

/** What one import added, for comparing it with an earlier import of the same file. */
async function importFootprint(businessProfileId: number, batch: { id: number; title: string; uploadDate: Date }) {
  const where = { businessProfileId, importBatchId: batch.id };
  const totals = { _count: { _all: true }, _min: { date: true }, _max: { date: true }, _sum: { amount: true } } as const;
  const [expenses, sales] = await Promise.all([
    prisma.expenseRecord.aggregate({ where, ...totals }),
    prisma.salesReferenceRecord.aggregate({ where, ...totals }),
  ]);
  const dates = [expenses._min.date, expenses._max.date, sales._min.date, sales._max.date]
    .filter((date): date is Date => date !== null)
    .sort((a, b) => a.getTime() - b.getTime());
  return {
    id: batch.id,
    title: batch.title,
    uploadDate: utcDateKey(batch.uploadDate),
    expenses: expenses._count._all,
    sales: sales._count._all,
    expenseTotal: Number(expenses._sum.amount ?? 0),
    salesTotal: Number(sales._sum.amount ?? 0),
    firstDate: dates[0] ? utcDateKey(dates[0]) : null,
    lastDate: dates.at(-1) ? utcDateKey(dates.at(-1)!) : null,
  };
}

/** Everything History needs to resolve one CSV import's review items. */
export async function getCsvImportReview(userId: number, businessProfileId: number, batchId: number) {
  await activeProfile(userId, businessProfileId);
  const batch = await prisma.cSVImportBatch.findFirst({
    where: {
      id: batchId,
      businessProfileId,
      processingStatus: { notIn: [CsvImportProcessingStatus.STAGING, CsvImportProcessingStatus.STAGED] },
    },
    select: {
      id: true, title: true, uploadDate: true, status: true, processingStatus: true,
      fileHash: true, fileReference: true, mappingMeta: true, resultSummary: true,
    },
  });
  if (!batch) throw new ApiError(404, "Import batch not found");

  const where = { businessProfileId, importBatchId: batchId };
  const flagged = { ...where, duplicateStatus: "Flagged" };
  const largeWhere = { ...where, largeExpenseFlag: true, reviewStatus: "Needs Review", duplicateStatus: { not: "Flagged" } };
  const order = [{ date: "asc" as const }, { id: "asc" as const }];
  const [expenseDuplicates, salesDuplicates, large, duplicateCount, largeCount] = await Promise.all([
    prisma.expenseRecord.findMany({ where: flagged, orderBy: order, take: LIST_LIMIT, select: { ...expenseSelect, duplicateOf: { select: expenseSelect } } }),
    prisma.salesReferenceRecord.findMany({ where: flagged, orderBy: order, take: LIST_LIMIT, select: { ...recordSelect, duplicateOf: { select: recordSelect } } }),
    prisma.expenseRecord.findMany({ where: largeWhere, orderBy: order, take: LIST_LIMIT, select: expenseSelect }),
    Promise.all([prisma.expenseRecord.count({ where: flagged }), prisma.salesReferenceRecord.count({ where: flagged })]),
    prisma.expenseRecord.count({ where: largeWhere }),
  ]);
  const undone = batch.status === UNDONE;
  const skipped = undone || batch.processingStatus !== CsvImportProcessingStatus.COMPLETE
    ? { rows: [], truncated: false, sourceAvailable: false }
    : await reviewSkippedRows(batch);
  const open = duplicateCount[0] + duplicateCount[1] > 0;
  const earlier = undone || !open ? null : (await earlierSameFile(businessProfileId, [batch])).get(batch.id) ?? null;
  const earlierBatch = earlier
    ? await prisma.cSVImportBatch.findFirst({ where: { id: earlier.id, businessProfileId }, select: { id: true, title: true, uploadDate: true } })
    : null;

  return {
    batch: { id: batch.id, title: batch.title, uploadDate: utcDateKey(batch.uploadDate), status: batch.status, processingStatus: batch.processingStatus },
    possibleDuplicates: [
      ...expenseDuplicates.map((record) => pairDto(record, "expense", businessProfileId)),
      ...salesDuplicates.map((record) => pairDto(record, "sales", businessProfileId)),
    ],
    possibleDuplicateCount: duplicateCount[0] + duplicateCount[1],
    largeExpenses: large.map((record) => recordDto(record, "expense")),
    largeExpenseCount: largeCount,
    skippedRows: skipped.rows,
    skippedRowsTruncated: skipped.truncated,
    sourceAvailable: skipped.sourceAvailable,
    duplicateImport: earlierBatch
      ? { earlier: await importFootprint(businessProfileId, earlierBatch), current: await importFootprint(businessProfileId, batch) }
      : null,
  };
}

/** Everything History needs to resolve one receipt scan's review items. */
export async function getReceiptScanReview(userId: number, businessProfileId: number, scanId: number) {
  await activeProfile(userId, businessProfileId);
  const scan = await prisma.receiptScan.findFirst({
    where: {
      id: scanId,
      businessProfileId,
      businessProfile: { userId, archivedAt: null },
      purgeJobs: { none: { mode: ReceiptPurgeMode.DELETE_SCAN } },
    },
    select: {
      id: true, processingStatus: true, confirmationStatus: true, extractedDate: true,
      extractedVendor: true, extractedDescription: true, extractedAmount: true, createdAt: true,
    },
  });
  if (!scan) throw new ApiError(404, "Receipt scan not found");

  const reviewable = scan.confirmationStatus === "Pending" && scan.processingStatus === "Complete";
  const [candidates, records] = await Promise.all([
    reviewable ? listReceiptDuplicateCandidates(userId, scan.id, { take: 20 }) : null,
    prisma.expenseRecord.findMany({
      where: { businessProfileId, receiptScanId: scan.id },
      orderBy: { id: "asc" },
      take: LIST_LIMIT,
      select: { ...expenseSelect, duplicateOf: { select: expenseSelect } },
    }),
  ]);
  return {
    scan: {
      id: scan.id,
      processingStatus: scan.processingStatus,
      confirmationStatus: scan.confirmationStatus,
      extractedDate: scan.extractedDate ? utcDateKey(scan.extractedDate) : null,
      extractedVendor: scan.extractedVendor,
      extractedDescription: scan.extractedDescription,
      extractedAmount: scan.extractedAmount === null ? null : Number(scan.extractedAmount),
      createdAt: scan.createdAt.toISOString(),
    },
    candidates: candidates?.candidates ?? [],
    candidateCount: candidates?.candidateCount ?? 0,
    records: records.map((record) => pairDto(record, "expense", businessProfileId)),
  };
}
