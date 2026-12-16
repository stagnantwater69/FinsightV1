import type { Prisma } from "@prisma/client";
import { prisma } from "../../config/prisma";
import { ApiError } from "../../middleware/error.middleware";
import { deleteImportedExpenses } from "../expenseRecord.service";
import { evaluateBudgetAlerts } from "../budgetAlerts.service";
import { deleteImportedSales } from "../salesRecord.service";
import { enqueueCsvSourcePurgeForTerminalBatch } from "../csvSourcePurge.service";
import { logCsvUndone } from "../activity.service";

/**
 * "Undo this import": removes the records one CSV import created, for a file
 * that should never have gone in (a class list, someone else's export).
 *
 * Records the owner edited after importing are kept unless they say
 * otherwise; FinSight only knows about edits made since editedAt existed.
 * The batch stays in history as "Undone" (or "Partly undone" when edited
 * records were kept), so the owner can still see what happened.
 */
export const UNDONE_STATUS = "Undone";
export const PARTLY_UNDONE_STATUS = "Partly undone";

type Db = Prisma.TransactionClient | typeof prisma;

async function ownedFinishedBatch(db: Db, userId: number, batchId: number) {
  // Scoped through the owner: another account's batch is "not found", never "not yours".
  const batch = await db.cSVImportBatch.findFirst({
    where: { id: batchId, businessProfile: { userId } },
    select: { id: true, businessProfileId: true, processingStatus: true, status: true, title: true },
  });
  if (!batch) throw new ApiError(404, "Import not found");
  if (batch.processingStatus !== "COMPLETE") {
    throw new ApiError(409, "This import hasn't finished yet. Try again when it has.", { code: "CSV_IMPORT_NOT_FINISHED" });
  }
  return batch;
}

async function countRecords(db: Db, businessProfileId: number, importBatchId: number) {
  const scope = { businessProfileId, importBatchId };
  const [expenses, sales, editedExpenses, editedSales] = await Promise.all([
    db.expenseRecord.count({ where: scope }),
    db.salesReferenceRecord.count({ where: scope }),
    db.expenseRecord.count({ where: { ...scope, editedAt: { not: null } } }),
    db.salesReferenceRecord.count({ where: { ...scope, editedAt: { not: null } } }),
  ]);
  return { records: expenses + sales, editedRecords: editedExpenses + editedSales };
}

/** What an undo would remove, so the screen can ask about edited records first. */
export async function previewImportUndo(userId: number, batchId: number) {
  const batch = await ownedFinishedBatch(prisma, userId, batchId);
  return { batchId: batch.id, status: batch.status, ...(await countRecords(prisma, batch.businessProfileId, batch.id)) };
}

export async function undoImport(userId: number, batchId: number, includeEdited: boolean) {
  const { businessProfileId, ...result } = await prisma.$transaction(async (tx) => {
    const batch = await ownedFinishedBatch(tx, userId, batchId);
    // Expenses then sales: the same lock order as every other record delete.
    const deleted =
      (await deleteImportedExpenses(tx, batch.businessProfileId, batch.id, includeEdited)) +
      (await deleteImportedSales(tx, batch.businessProfileId, batch.id, includeEdited));
    const { records: kept } = await countRecords(tx, batch.businessProfileId, batch.id);
    const status = kept === 0 ? UNDONE_STATUS : PARTLY_UNDONE_STATUS;
    await tx.cSVImportBatch.update({ where: { id: batch.id }, data: { status } });
    if (deleted > 0) await logCsvUndone(tx, batch, { deleted, kept });
    // Nothing left needs the file; purge it but keep the batch row as history.
    // (Deleting a record one by one removes an emptied batch entirely.)
    if (kept === 0) await enqueueCsvSourcePurgeForTerminalBatch(tx, batch.id);
    return { businessProfileId: batch.businessProfileId, batchId: batch.id, deleted, kept, status };
  }, { timeout: 60_000 });
  if (result.deleted) await evaluateBudgetAlerts(userId, businessProfileId);
  return result;
}
