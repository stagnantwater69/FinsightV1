import { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";
import { ApiError } from "../lib/apiError";
import { requireOwnedBusinessProfile } from "../lib/ownership";

/**
 * Activity history: what changed in an owner's records and imports.
 *
 * Every row is written by the service that made the change, inside the same
 * transaction, so a rolled-back change leaves no history and a committed one
 * always has it. The client can read history and link an Undo to its delete;
 * it can never write an entry of its own.
 */

type Db = Prisma.TransactionClient | typeof prisma;

export type RecordKind = "EXPENSE" | "SALE";
export type ActivityAction =
  | `${RecordKind}_${"CREATED" | "UPDATED" | "DELETED" | "RESTORED"}`
  | "CSV_IMPORTED"
  | "FUNDS_ADDED"
  | `SALES_TARGET_${"CREATED" | "UPDATED" | "DELETED"}`
  | "CSV_IMPORT_UNDONE";

/** The fields an edit may report. Anything else on the row is not history. */
export interface RecordSnapshot {
  date: Date;
  amount: Prisma.Decimal;
  description: string;
  vendor?: string | null;
  categoryId?: number;
  costBehaviorSnapshot?: string | null;
}

type FieldChange = { field: "date" | "amount" | "description" | "vendor" | "category" | "costType" | "desiredProfit" | "operatingDays"; from: string | null; to: string | null };

/** Restores are linked only to a delete this recent. */
const RESTORE_WINDOW_MS = 24 * 60 * 60 * 1000;

const day = (date: Date) => date.toISOString().slice(0, 10);

async function categoryNames(db: Db, businessProfileId: number, ids: number[]) {
  if (ids.length === 0) return new Map<number, string>();
  const rows = await db.expenseCategory.findMany({ where: { businessProfileId, id: { in: ids } }, select: { id: true, name: true } });
  return new Map(rows.map((row) => [row.id, row.name]));
}

/** The fields that actually changed, with category ids turned into names. Empty for a no-op save. */
export async function recordChanges(db: Db, businessProfileId: number, before: RecordSnapshot, after: RecordSnapshot): Promise<FieldChange[]> {
  const changes: FieldChange[] = [];
  if (day(before.date) !== day(after.date)) changes.push({ field: "date", from: day(before.date), to: day(after.date) });
  if (!before.amount.equals(after.amount)) changes.push({ field: "amount", from: before.amount.toFixed(2), to: after.amount.toFixed(2) });
  if (before.description !== after.description) changes.push({ field: "description", from: before.description, to: after.description });
  if ((before.vendor ?? null) !== (after.vendor ?? null)) changes.push({ field: "vendor", from: before.vendor ?? null, to: after.vendor ?? null });
  if (before.categoryId !== undefined && after.categoryId !== undefined && before.categoryId !== after.categoryId) {
    const names = await categoryNames(db, businessProfileId, [before.categoryId, after.categoryId]);
    changes.push({ field: "category", from: names.get(before.categoryId) ?? null, to: names.get(after.categoryId) ?? null });
  } else if (before.costBehaviorSnapshot !== after.costBehaviorSnapshot) {
    const label = (value?: string | null) => value === "FIXED" ? "Fixed" : value === "VARIABLE" ? "Variable" : value === "UNCLASSIFIED" ? "Undetermined" : null;
    changes.push({ field: "costType", from: label(before.costBehaviorSnapshot), to: label(after.costBehaviorSnapshot) });
  }
  return changes;
}

interface RecordRow extends RecordSnapshot {
  id: number;
  businessProfileId: number;
  source: string;
}


export async function logRecordCreated(db: Db, kind: RecordKind, row: RecordRow) {
  await db.businessActivity.create({
    data: {
      businessProfileId: row.businessProfileId,
      action: `${kind}_CREATED`,
      entityType: kind,
      entityId: row.id,
      source: row.source,
      label: row.description,
      amount: row.amount,
      // One insert, no lookups: the record still exists, so its category is one click away.
      details: { date: day(row.date), ...(row.vendor ? { vendor: row.vendor } : {}) },
    },
  });
}

/** Logs an edit only when a reportable field changed; review and duplicate answers are not edits. */
export async function logRecordUpdated(db: Db, kind: RecordKind, before: RecordRow, after: RecordRow) {
  const changes = await recordChanges(db, after.businessProfileId, before, after);
  if (changes.length === 0) return;
  await db.businessActivity.create({
    data: {
      businessProfileId: after.businessProfileId,
      action: `${kind}_UPDATED`,
      entityType: kind,
      entityId: after.id,
      source: after.source,
      label: after.description,
      amount: after.amount,
      details: { date: day(after.date), changes },
    },
  });
}

/** One entry per deleted record, so each keeps its own trail after the row is gone. */
export async function logRecordsDeleted(
  db: Db,
  kind: RecordKind,
  rows: (RecordRow & { category?: { name: string } | null })[],
  reason?: "receipt_deleted" | "duplicate_discarded",
) {
  if (rows.length === 0) return;
  // A caller that read the category with the row saves a lookup here.
  const categoryIds = [...new Set(rows.flatMap((row) => row.categoryId === undefined || row.category ? [] : [row.categoryId]))];
  const names = await categoryNames(db, rows[0]!.businessProfileId, categoryIds);
  await db.businessActivity.createMany({
    data: rows.map((row) => {
      const category = row.category?.name ?? (row.categoryId === undefined ? undefined : names.get(row.categoryId));
      return {
        businessProfileId: row.businessProfileId,
        action: `${kind}_DELETED`,
        entityType: kind,
        entityId: row.id,
        source: row.source,
        label: row.description,
        amount: row.amount,
        details: {
          date: day(row.date), ...(row.vendor ? { vendor: row.vendor } : {}),
          ...(category ? { category } : {}), ...(reason ? { reason } : {}),
          ...(row.costBehaviorSnapshot && row.categoryId ? { categoryId: row.categoryId, costBehaviorSnapshot: row.costBehaviorSnapshot } : {}),
        },
      };
    }),
  });
}

export async function logSalesTargetChange(
  db: Prisma.TransactionClient,
  businessProfileId: number,
  month: string,
  before: number | null,
  after: number | null,
  schedule?: { from: string; to: string },
) {
  if (before === after && !schedule) return;
  const changes: FieldChange[] = [];
  if (before !== null && after !== null && before !== after) {
    changes.push({ field: "desiredProfit", from: before.toFixed(2), to: after.toFixed(2) });
  }
  if (schedule) changes.push({ field: "operatingDays", ...schedule });
  const period = new Date(month + "-01T00:00:00Z").toLocaleDateString("en-PH", {
    month: "long", year: "numeric", timeZone: "UTC",
  });
  await db.businessActivity.create({
    data: {
      businessProfileId,
      action: after === null ? "SALES_TARGET_DELETED" : before === null ? "SALES_TARGET_CREATED" : "SALES_TARGET_UPDATED",
      entityType: "SALES_TARGET",
      // The target's key is (business, month), including after a removal.
      entityId: Number(month.replace("-", "")),
      label: `${period} · Desired profit`,
      amount: after ?? before,
      details: { month, changes },
    },
  });
}

export async function logCsvImported(db: Db, batch: { id: number; businessProfileId: number; title: string }, counts: { expenses: number; sales: number; flagged: number; skipped: number }) {
  await db.businessActivity.create({
    data: {
      businessProfileId: batch.businessProfileId,
      action: "CSV_IMPORTED",
      entityType: "CSV_IMPORT",
      entityId: batch.id,
      label: batch.title,
      details: counts,
    },
  });
}

export async function logCsvUndone(db: Db, batch: { id: number; businessProfileId: number; title: string }, counts: { deleted: number; kept: number }) {
  await db.businessActivity.create({
    data: {
      businessProfileId: batch.businessProfileId,
      action: "CSV_IMPORT_UNDONE",
      entityType: "CSV_IMPORT",
      entityId: batch.id,
      label: batch.title,
      details: counts,
    },
  });
}

/**
 * Turns the "added" entry of a record created by Undo into "restored".
 *
 * The client only names the two records; the server checks its own history:
 * the delete must be this business's, recent, not already restored, and the
 * new record must carry the same date, amount and description. Anything else
 * leaves the honest "added" entry untouched.
 */
export async function linkRestore(userId: number, businessProfileId: number, kind: RecordKind, deletedRecordId: number, restoredRecordId: number) {
  await requireOwnedBusinessProfile(userId, businessProfileId);
  return prisma.$transaction(async (tx) => {
    const deletion = await tx.businessActivity.findFirst({
      where: { businessProfileId, entityType: kind, entityId: deletedRecordId, action: `${kind}_DELETED`, createdAt: { gte: new Date(Date.now() - RESTORE_WINDOW_MS) } },
      orderBy: { id: "desc" },
    });
    if (!deletion) throw new ApiError(404, "Nothing to restore");
    const already = await tx.businessActivity.findUnique({ where: { relatedActivityId: deletion.id } });
    if (already) return { linked: already.entityType === kind && already.entityId === restoredRecordId };
    const created = await tx.businessActivity.findFirst({
      where: { businessProfileId, entityType: kind, entityId: restoredRecordId, action: `${kind}_CREATED` },
    });
    if (!created || created.createdAt < deletion.createdAt) throw new ApiError(404, "Nothing to restore");
    const sameDay = (deletion.details as { date?: string } | null)?.date === (created.details as { date?: string } | null)?.date;
    if (!sameDay || created.label !== deletion.label || !deletion.amount || !created.amount?.equals(deletion.amount)) {
      throw new ApiError(409, "This record doesn't match the deleted one");
    }
    const saved = deletion.details as { categoryId?: number; costBehaviorSnapshot?: string } | null;
    const cost = saved?.costBehaviorSnapshot;
    if (kind === "EXPENSE" && saved?.categoryId && (cost === "FIXED" || cost === "VARIABLE" || cost === "UNCLASSIFIED")) {
      // Undo creates a fresh row, whose category default may have changed since the original purchase.
      await tx.expenseRecord.updateMany({
        where: { id: restoredRecordId, businessProfileId, categoryId: saved.categoryId, editedAt: null },
        data: { costBehaviorSnapshot: cost },
      });
    }
    await tx.businessActivity.update({
      where: { id: created.id },
      data: { action: `${kind}_RESTORED`, relatedActivityId: deletion.id },
    });
    return { linked: true };
  });
}

export type ActivityTab = "all" | "records";

export interface ActivityQuery {
  businessProfileId: number;
  tab: ActivityTab;
  dateFrom?: Date;
  dateTo?: Date;
  page: number;
  pageSize: number;
}

function toItem(row: Prisma.BusinessActivityGetPayload<object>) {
  return {
    id: row.id,
    action: row.action,
    entityType: row.entityType,
    entityId: row.entityId,
    source: row.source,
    label: row.label,
    amount: row.amount === null ? null : Number(row.amount),
    details: row.entityType === "FUND"
      ? { date: (row.details as { date?: string } | null)?.date }
      : row.details,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function listActivity(userId: number, query: ActivityQuery) {
  await requireOwnedBusinessProfile(userId, query.businessProfileId);
  const where: Prisma.BusinessActivityWhereInput = {
    businessProfileId: query.businessProfileId,
    ...(query.tab === "records" ? { entityType: { in: ["EXPENSE", "SALE", "FUND"] } } : {}),
    ...(query.dateFrom || query.dateTo ? { createdAt: { ...(query.dateFrom ? { gte: query.dateFrom } : {}), ...(query.dateTo ? { lt: query.dateTo } : {}) } } : {}),
  };
  const [rows, totalCount] = await Promise.all([
    prisma.businessActivity.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
    }),
    prisma.businessActivity.count({ where }),
  ]);
  return { items: rows.map(toItem), totalCount };
}

/** One record's trail, oldest first. A restored record also shows the life of the record it brought back. */
export async function recordHistory(userId: number, businessProfileId: number, kind: RecordKind, recordId: number) {
  await requireOwnedBusinessProfile(userId, businessProfileId);
  const own = await prisma.businessActivity.findMany({
    where: { businessProfileId, entityType: kind, entityId: recordId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  const restore = own.find((row) => row.relatedActivityId !== null);
  const deletion = restore ? await prisma.businessActivity.findFirst({ where: { id: restore.relatedActivityId!, businessProfileId } }) : null;
  const earlier = deletion
    ? await prisma.businessActivity.findMany({
        where: { businessProfileId, entityType: kind, entityId: deletion.entityId, createdAt: { lte: deletion.createdAt } },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      })
    : [];
  return { items: [...earlier, ...own].map(toItem) };
}
