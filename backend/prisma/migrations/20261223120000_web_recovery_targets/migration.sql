BEGIN;

CREATE TABLE public."SalesTarget" (
    "BusinessProfile_ID" INTEGER NOT NULL,
    "SalesTarget_Month" VARCHAR(7) NOT NULL,
    "SalesTarget_DesiredProfit" DECIMAL(12,2) NOT NULL,
    "SalesTarget_CreatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "SalesTarget_UpdatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "SalesTarget_pkey" PRIMARY KEY ("BusinessProfile_ID", "SalesTarget_Month"),
    CONSTRAINT "SalesTarget_month_check" CHECK ("SalesTarget_Month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
    CONSTRAINT "SalesTarget_profit_check" CHECK ("SalesTarget_DesiredProfit" BETWEEN 0 AND 9999999999.99),
    CONSTRAINT "SalesTarget_BusinessProfile_ID_fkey" FOREIGN KEY ("BusinessProfile_ID")
        REFERENCES public."BusinessProfile"("BusinessProfile_ID") ON DELETE CASCADE ON UPDATE CASCADE
);

ALTER TABLE public."SalesTarget" ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE public."SalesTarget" FROM PUBLIC;

ALTER TABLE public."Notification" ADD COLUMN "ImportBatch_ID" INTEGER,
    ADD CONSTRAINT "Notification_ImportBatch_ID_fkey" FOREIGN KEY ("ImportBatch_ID")
        REFERENCES public."CSVImportBatch"("ImportBatch_ID") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "Notification_ImportBatch_ID_idx" ON public."Notification"("ImportBatch_ID");

ALTER TABLE public."ExpenseRecord"
    ADD COLUMN "ExpenseRecord_CostBehaviorSnapshot" public."ExpenseCostBehavior",
    ADD CONSTRAINT "ExpenseRecord_snapshot_check"
        CHECK ("ExpenseRecord_CostBehaviorSnapshot" IN ('FIXED', 'VARIABLE'));

-- The first snapshot can preserve the current classification only. Earlier edits have no history.
UPDATE public."ExpenseRecord" AS e
SET "ExpenseRecord_CostBehaviorSnapshot" = c."Category_CostBehavior"
FROM public."ExpenseCategory" AS c
WHERE c."BusinessProfile_ID" = e."BusinessProfile_ID" AND c."Category_ID" = e."Category_ID"
    AND c."Category_CostBehavior" IN ('FIXED', 'VARIABLE');

CREATE FUNCTION public.finsight_capture_expense_cost_behavior()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    -- Editing an amount can also resubmit the same category.
    IF TG_OP = 'UPDATE' AND NEW."Category_ID" = OLD."Category_ID"
        AND NEW."BusinessProfile_ID" = OLD."BusinessProfile_ID" THEN
        RETURN NEW;
    END IF;
    SELECT CASE WHEN c."Category_CostBehavior" IN ('FIXED', 'VARIABLE') THEN c."Category_CostBehavior" END
    INTO NEW."ExpenseRecord_CostBehaviorSnapshot"
    FROM public."ExpenseCategory" AS c
    WHERE c."Category_ID" = NEW."Category_ID" AND c."BusinessProfile_ID" = NEW."BusinessProfile_ID";
    RETURN NEW;
END;
$$;

CREATE TRIGGER "ExpenseRecord_capture_cost_behavior"
BEFORE INSERT OR UPDATE OF "Category_ID", "BusinessProfile_ID" ON public."ExpenseRecord"
FOR EACH ROW EXECUTE FUNCTION public.finsight_capture_expense_cost_behavior();

-- Legacy MIXED and UNCLASSIFIED categories may be converted after migration.
CREATE FUNCTION public.finsight_classify_legacy_expenses()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    UPDATE public."ExpenseRecord"
    SET "ExpenseRecord_CostBehaviorSnapshot" = NEW."Category_CostBehavior"
    WHERE "Category_ID" = NEW."Category_ID" AND "BusinessProfile_ID" = NEW."BusinessProfile_ID"
        AND "ExpenseRecord_CostBehaviorSnapshot" IS NULL;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "ExpenseCategory_classify_legacy_expenses"
AFTER UPDATE OF "Category_CostBehavior" ON public."ExpenseCategory"
FOR EACH ROW WHEN (OLD."Category_CostBehavior" IN ('MIXED', 'UNCLASSIFIED')
    AND NEW."Category_CostBehavior" IN ('FIXED', 'VARIABLE'))
EXECUTE FUNCTION public.finsight_classify_legacy_expenses();

REVOKE EXECUTE ON FUNCTION public.finsight_capture_expense_cost_behavior(),
    public.finsight_classify_legacy_expenses() FROM PUBLIC;
DO $$
DECLARE
    api_role TEXT;
BEGIN
    FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role']
    LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = api_role) THEN
            EXECUTE format('REVOKE ALL PRIVILEGES ON TABLE public."SalesTarget" FROM %I', api_role);
            EXECUTE format('REVOKE EXECUTE ON FUNCTION public.finsight_capture_expense_cost_behavior(), public.finsight_classify_legacy_expenses() FROM %I', api_role);
        END IF;
    END LOOP;
END
$$;

COMMIT;
