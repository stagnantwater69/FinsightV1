-- When the owner last edited the record; null when never edited (or edited before this column existed).
-- Lets "Undo this import" keep records the owner changed after importing.
ALTER TABLE "ExpenseRecord" ADD COLUMN "ExpenseRecord_EditedAt" TIMESTAMP(3);
ALTER TABLE "SalesReferenceRecord" ADD COLUMN "SalesReferenceRecord_EditedAt" TIMESTAMP(3);
