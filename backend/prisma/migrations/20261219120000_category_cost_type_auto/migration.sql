-- FinSight now sets each category's cost type (Fixed or Variable) itself, because
-- owners are not accountants. This reverses the 20260830100000 rule against
-- name-based classification, by the owner's decision of 2026-12-13.
--
-- Values an owner already chose (FIXED or VARIABLE) are kept and marked manual.
-- MIXED and UNCLASSIFIED rows are converted afterwards by
-- scripts/convert-cost-types.ts, which uses the same rules as new categories.

-- AlterTable
ALTER TABLE "ExpenseCategory" ADD COLUMN "Category_CostBehaviorIsManual" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "ExpenseCategory" ALTER COLUMN "Category_CostBehavior" SET DEFAULT 'VARIABLE';

UPDATE "ExpenseCategory"
SET "Category_CostBehaviorIsManual" = true
WHERE "Category_CostBehavior" IN ('FIXED', 'VARIABLE');
