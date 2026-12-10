import { ReceiptPurgeMode, type Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";
import { ApiError } from "../lib/apiError";
import { signedCsvFileUrl, signedReceiptImageUrl } from "./storage.service";

const PAGE_SIZE = 50;
const RECORD_FIELDS = { id: true, description: true, date: true, amount: true } as const;

type RecordType = "expense" | "sales";
type RecordFields = Prisma.ExpenseRecordGetPayload<{ select: typeof RECORD_FIELDS }>;
type SelectedRecordFields = RecordFields & { importBatchId: number | null; receiptScanId?: number | null };
type RecordScope = { businessProfileId: number; businessProfile: { userId: number; archivedAt: null } };
type Source = { kind: "receipt_scan"; id: number } | { kind: "csv_import"; id: number };
type RecordKey = { type: RecordType; id: number };

function recordDto(row: RecordFields, type: RecordType) {
  return { ...row, type, amount: Number(row.amount) };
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
    select: RECORD_FIELDS,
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

  const page = [...expenses.map((row) => recordDto(row, "expense")), ...sales.map((row) => recordDto(row, "sales"))];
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

export async function getRecordSource(
  userId: number,
  query: { businessProfileId: number; recordId: number; recordType: RecordType; cursor?: string },
) {
  const { businessProfileId, recordId, recordType } = query;
  const cursor = decodeCursor(query.cursor);
  const scope: RecordScope = { businessProfileId, businessProfile: { userId, archivedAt: null } };
  const where = { ...scope, id: recordId };
  const record: SelectedRecordFields | null = recordType === "expense"
    ? await prisma.expenseRecord.findFirst({ where, select: { ...RECORD_FIELDS, importBatchId: true, receiptScanId: true } })
    : await prisma.salesReferenceRecord.findFirst({ where, select: { ...RECORD_FIELDS, importBatchId: true } });
  if (!record) throw new ApiError(404, "Record not found");

  const receiptScanId = record.receiptScanId ?? null;
  const source: Source | null = receiptScanId !== null
    ? { kind: "receipt_scan", id: receiptScanId }
    : record.importBatchId !== null ? { kind: "csv_import", id: record.importBatchId } : null;
  if (!source) throw new ApiError(404, "Record source not found");

  const [fileDetails, otherRecords] = await Promise.all([
    source.kind === "receipt_scan" ? receiptFiles(scope, source.id) : csvFiles(scope, source.id),
    listOtherRecords(scope, source, { type: recordType, id: recordId }, cursor),
  ]);
  const { id, amount, date, description } = record;
  return {
    kind: source.kind,
    sourceId: source.id,
    selectedRecord: recordDto({ id, amount, date, description }, recordType),
    ...fileDetails,
    ...otherRecords,
  };
}
