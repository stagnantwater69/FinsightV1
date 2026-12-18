-- Allow a saved Undetermined choice without rewriting previous expenses.
BEGIN;
ALTER TABLE public."ExpenseRecord"
    DROP CONSTRAINT "ExpenseRecord_snapshot_check",
    ADD CONSTRAINT "ExpenseRecord_snapshot_check"
        CHECK ("ExpenseRecord_CostBehaviorSnapshot" IN ('FIXED', 'VARIABLE', 'UNCLASSIFIED'));

-- Preserve explicit choices on new records and category changes. A legacy
-- automatic category still has a null snapshot until it is classified.
CREATE OR REPLACE FUNCTION public.finsight_capture_expense_cost_behavior()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    IF TG_OP = 'UPDATE' AND NEW."Category_ID" = OLD."Category_ID"
        AND NEW."BusinessProfile_ID" = OLD."BusinessProfile_ID" THEN
        RETURN NEW;
    END IF;
    SELECT CASE WHEN c."Category_CostBehavior" IN ('FIXED', 'VARIABLE')
        OR (c."Category_CostBehavior" = 'UNCLASSIFIED' AND c."Category_CostBehaviorIsManual")
        THEN c."Category_CostBehavior" END
    INTO NEW."ExpenseRecord_CostBehaviorSnapshot"
    FROM public."ExpenseCategory" AS c
    WHERE c."Category_ID" = NEW."Category_ID" AND c."BusinessProfile_ID" = NEW."BusinessProfile_ID";
    RETURN NEW;
END;
$$;
COMMIT;
