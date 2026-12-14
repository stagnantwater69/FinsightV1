-- Records whether each saved amount was set by the owner or was the recommendation.
-- Existing lines default to true, matching how they were read before this column existed.
ALTER TABLE "BudgetRevisionLine" ADD COLUMN "BudgetRevisionLine_Overridden" BOOLEAN NOT NULL DEFAULT true;
