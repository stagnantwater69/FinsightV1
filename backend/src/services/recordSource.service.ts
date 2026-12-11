import { ReceiptPurgeMode, type Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";
import { ApiError } from "../lib/apiError";
import { recordCursorWhere, recordSortDirection, recordSortField, type RecordSort } from "../lib/recordSort";
import { signedCsvFileUrl, signedReceiptImageUrl } from "./storage.service";

const PAGE_SIZE = 50;
const RECORD_FIELDS = { id: true, description: true, date: true, amount: true } as const;
const EXPENSE_FIELDS = { ...RECORD_FIELDS, category: { select: { name: true, businessProfileId: true } } } as const;

type RecordType = "expense" | "sales";
type ExpenseFields = Prisma.ExpenseRecordGetPayload<{ select: typeof EXPENSE_FIELDS }>;
type RecordFields = Omit<ExpenseFields, "category"> & { category?: ExpenseFields["category"] };
type SelectedRecordFields = RecordFields & { importBatchId: number | null; receiptScanId?: number | null };
type RecordScope = { businessProfileId: number; businessProfile: { userId: number; archivedAt: null } };
type Source = { kind: "receipt_scan"; id: number } | { kind: "csv_import"; id: number };
type RecordKey = { type: RecordType; id: number };

function recordDto({ id, description, date, amount, category }: RecordFields, type: RecordType, businessProfileId: number) {
  const categoryName = category?.businessProfileId === businessProfileId ? category.name : null;
  return { id, description, date, amount: Number(amount), type, categoryName };
}

function decodeCursor(cursor: string | undefined): RecordKey | undefined {
  if (cursor === undefined) return undefined;
  const match = /^(expense|sales):([1-9]\d{0,9})$/.exec(cursor);
  if (!match || Number(match[2]) > 2147483647) throw new ApiError(400, "Invalid source cursor");
  return { type: match[1] as RecordType, id: Number(match[2]) };
}

async function listOtherRecords(scope: RecordScope, source: Source, selected: RecordKey, after?: RecordKey) {
  const expenses = after?.type === "sales" ? [] : await prisma.expenseRecord.findMany({
    where: {
      ...scope,
      ...(source.kind === "receipt_scan" ? { receiptScanId: source.id } : { importBatchId: source.id }),
      id: { gt: after?.id, not: selected.type === "expense" ? selected.id : undefined },
    },
    select: EXPENSE_FIELDS,
    orderBy: { id: "asc" },
    take: PAGE_SIZE + 1,
  });
  const sales = source.kind === "csv_import" && expenses.length <= PAGE_SIZE ? await prisma.salesReferenceRecord.findMany({
    where: {
      ...scope,
      importBatchId: source.id,
      id: { gt: after?.type === "sales" ? after.id : undefined, not: selected.type === "sales" ? selected.id : undefined },
    },
    select: RECORD_FIELDS,
    orderBy: { id: "asc" },
    take: PAGE_SIZE + 1 - expenses.length,
  }) : [];

  const page = [
    ...expenses.map((row) => recordDto(row, "expense", scope.businessProfileId)),
    ...sales.map((row) => recordDto(row, "sales", scope.businessProfileId)),
  ];
  const records = page.slice(0, PAGE_SIZE);
  const last = records.at(-1);
  return { records, nextCursor: page.length > PAGE_SIZE && last ? `${last.type}:${last.id}` : null };
}

function ownedStoragePath(path: string | null, profileId: number): path is string {
  if (!path?.startsWith(`${profileId}/`)) return false;
  const name = path.slice(String(profileId).length + 1);
  return /^[a-z0-9][a-z0-9._-]*$/i.test(name) && !name.includes("..");
}

async function receiptFiles(scope: RecordScope, id: number) {
  const scan = await prisma.receiptScan.findFirst({
    where: { ...scope, id },
    select: {
      extractedVendor: true,
      imageFile: true,
      evidenceDeletionRequestedAt: true,
      purgeJobs: { where: { mode: ReceiptPurgeMode.DELETE_SCAN }, take: 1, select: { id: true } },
      pages: { orderBy: { pageNumber: "asc" }, select: { pageNumber: true, imageFile: true } },
    },
  });
  if (!scan) throw new ApiError(404, "Record source not found");

  const title = scan.extractedVendor || "Receipt scan";
  if (scan.evidenceDeletionRequestedAt || scan.purgeJobs.length) return { title, files: [] };

  const pages = scan.pages.length ? scan.pages : [{ pageNumber: 1, imageFile: scan.imageFile }];
  const files = await Promise.all(pages.map(async ({ pageNumber, imageFile }) => {
    if (!ownedStoragePath(imageFile, scope.businessProfileId)) return null;
    const url = await signedReceiptImageUrl(imageFile).catch(() => null);
    return url ? { label: `Receipt page ${pageNumber}`, url } : null;
  }));
  return { title, files: files.filter((file) => file !== null) };
}

async function csvFiles(scope: RecordScope, id: number) {
  const batch = await prisma.cSVImportBatch.findFirst({
    where: { ...scope, id },
    select: { title: true, fileReference: true },
  });
  if (!batch) throw new ApiError(404, "Record source not found");

  const url = ownedStoragePath(batch.fileReference, scope.businessProfileId)
    ? await signedCsvFileUrl(batch.fileReference).catch(() => null)
    : null;
  return { title: batch.title, files: url ? [{ label: batch.title, url }] : [] };
}

function csvRecordsWhere(scope: RecordScope, importBatchId: number) {
  return { ...scope, importBatchId, source: "CSV_UPLOAD" as const };
}

async function csvSummary(scope: RecordScope, importBatchId: number) {
  const where = csvRecordsWhere(scope, importBatchId);
  const dateSummary = { _count: true, _min: { date: true }, _max: { date: true } } as const;
  const [expenses, sales, categories] = await Promise.all([
    prisma.expenseRecord.aggregate({ where, ...dateSummary }),
    prisma.salesReferenceRecord.aggregate({ where, ...dateSummary }),
    prisma.expenseCategory.findMany({
      where: { businessProfileId: scope.businessProfileId, expenseRecords: { some: where } },
      select: { id: true, name: true },
      orderBy: [{ name: "asc" }, { id: "asc" }],
    }),
  ]);
  const dates = [expenses._min.date, expenses._max.date, sales._min.date, sales._max.date]
    .filter((date): date is Date => date !== null)
    .sort((a, b) => a.getTime() - b.getTime());
  return {
    totalRows: expenses._count + sales._count,
    mixedTypes: expenses._count > 0 && sales._count > 0,
    firstDate: dates[0] ?? null,
    lastDate: dates.at(-1) ?? null,
    categories,
  };
}

async function csvSelectedPosition(scope: RecordScope, importBatchId: number, record: RecordFields, type: RecordType, sort: RecordSort) {
  const where = csvRecordsWhere(scope, importBatchId);
  const reverseSort: RecordSort = `${recordSortField(sort)}_${recordSortDirection(sort) === "asc" ? "desc" : "asc"}`;
  const key = { id: record.id, date: record.date, amount: record.amount.toString() };
  // `/records/search` places expenses before sales on equal dates or amounts.
  const expensesBefore = recordCursorWhere({ ...key, mode: type === "expense" ? "same-type" : "include-key" }, reverseSort);
  const salesBefore = recordCursorWhere({ ...key, mode: type === "sales" ? "same-type" : "exclude-key" }, reverseSort);
  const [expenses, sales] = await Promise.all([
    prisma.expenseRecord.count({ where: { ...where, AND: expensesBefore } }),
    prisma.salesReferenceRecord.count({ where: { ...where, AND: salesBefore } }),
  ]);
  return expenses + sales;
}

export async function getRecordSource(
  userId: number,
  query: { businessProfileId: number; recordId: number; recordType: RecordType; cursor?: string; csvReview?: "true"; csvSort?: RecordSort },
) {
  const { businessProfileId, recordId, recordType } = query;
  const cursor = decodeCursor(query.cursor);
  const scope: RecordScope = { businessProfileId, businessProfile: { userId, archivedAt: null } };
  const where = { ...scope, id: recordId };
  const record: SelectedRecordFields | null = recordType === "expense"
    ? await prisma.expenseRecord.findFirst({ where, select: { ...EXPENSE_FIELDS, importBatchId: true, receiptScanId: true } })
    : await prisma.salesReferenceRecord.findFirst({ where, select: { ...RECORD_FIELDS, importBatchId: true } });
  if (!record) throw new ApiError(404, "Record not found");

  const receiptScanId = record.receiptScanId ?? null;
  const source: Source | null = receiptScanId !== null
    ? { kind: "receipt_scan", id: receiptScanId }
    : record.importBatchId !== null ? { kind: "csv_import", id: record.importBatchId } : null;
  if (!source) throw new ApiError(404, "Record source not found");

  const selectedRecord = recordDto(record, recordType, businessProfileId);
  if (source.kind === "csv_import" && query.csvReview) {
    const [fileDetails, summary, selectedPosition] = await Promise.all([
      csvFiles(scope, source.id),
      csvSummary(scope, source.id),
      query.csvSort ? csvSelectedPosition(scope, source.id, record, recordType, query.csvSort) : undefined,
    ]);
    return {
      kind: source.kind,
      sourceId: source.id,
      selectedRecord,
      ...fileDetails,
      csvSummary: summary,
      selectedPosition,
      records: [],
      nextCursor: null,
    };
  }

  const [fileDetails, otherRecords] = await Promise.all([
    source.kind === "receipt_scan" ? receiptFiles(scope, source.id) : csvFiles(scope, source.id),
    listOtherRecords(scope, source, { type: recordType, id: recordId }, cursor),
  ]);
  return {
    kind: source.kind,
    sourceId: source.id,
    selectedRecord,
    ...fileDetails,
    ...otherRecords,
  };
}
