BEGIN;

CREATE TABLE public."ChatSelection" (
    "User_ID" INTEGER NOT NULL,
    "ChatSelection_ClientKey" UUID NOT NULL,
    "ChatSelection_Revision" INTEGER NOT NULL CHECK ("ChatSelection_Revision" > 0),
    "BusinessProfile_ID" INTEGER,
    "ChatSelection_ExpiresAt" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "ChatSelection_pkey" PRIMARY KEY ("User_ID", "ChatSelection_ClientKey"),
    CONSTRAINT "ChatSelection_user_fkey" FOREIGN KEY ("User_ID")
        REFERENCES public."User" ("User_ID") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ChatSelection_profile_owner_fkey" FOREIGN KEY ("BusinessProfile_ID", "User_ID")
        REFERENCES public."BusinessProfile" ("BusinessProfile_ID", "User_ID") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "ChatSelection_profile_owner_idx" ON public."ChatSelection" ("BusinessProfile_ID", "User_ID");
CREATE INDEX "ChatSelection_user_expiry_idx" ON public."ChatSelection" ("User_ID", "ChatSelection_ExpiresAt");

CREATE TABLE public."ChatDataVersion" (
    "BusinessProfile_ID" INTEGER PRIMARY KEY,
    "ChatDataVersion_Revision" BIGINT NOT NULL DEFAULT 1,
    CONSTRAINT "ChatDataVersion_BusinessProfile_ID_fkey" FOREIGN KEY ("BusinessProfile_ID")
        REFERENCES public."BusinessProfile" ("BusinessProfile_ID") ON DELETE CASCADE ON UPDATE CASCADE
);

ALTER TABLE public."ChatSelection" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."ChatDataVersion" ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE public."ChatSelection", public."ChatDataVersion" FROM PUBLIC;

DO $$
DECLARE
    api_role TEXT;
BEGIN
    FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = api_role) THEN
            EXECUTE format('REVOKE ALL PRIVILEGES ON TABLE public."ChatSelection", public."ChatDataVersion" FROM %I', api_role);
        END IF;
    END LOOP;
END
$$;

-- Transition tables keep bulk imports to one version change per affected business per statement.
CREATE FUNCTION public.finsight_bump_chat_version()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    affected INTEGER[];
BEGIN
    IF TG_OP = 'INSERT' THEN
        SELECT ARRAY(SELECT DISTINCT "BusinessProfile_ID" FROM new_rows) INTO affected;
    ELSIF TG_OP = 'DELETE' THEN
        SELECT ARRAY(SELECT DISTINCT "BusinessProfile_ID" FROM old_rows) INTO affected;
    ELSE
        SELECT ARRAY(SELECT "BusinessProfile_ID" FROM old_rows UNION SELECT "BusinessProfile_ID" FROM new_rows) INTO affected;
    END IF;

    -- A profile's own delete cascades here. Only create version rows for surviving businesses.
    INSERT INTO public."ChatDataVersion" AS v ("BusinessProfile_ID")
        SELECT "BusinessProfile_ID" FROM public."BusinessProfile"
        WHERE "BusinessProfile_ID" = ANY(affected)
        ORDER BY "BusinessProfile_ID"
    ON CONFLICT ("BusinessProfile_ID") DO UPDATE SET "ChatDataVersion_Revision" = v."ChatDataVersion_Revision" + 1;
    RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.finsight_bump_chat_version() FROM PUBLIC;

DO $$
DECLARE
    source_table TEXT;
BEGIN
    FOREACH source_table IN ARRAY ARRAY[
        'BusinessProfile', 'ExpenseRecord', 'ExpenseCategory', 'SalesReferenceRecord',
        'AvailableFundsDailyTotal', 'SalesTarget', 'RecoveryPlan', 'CategoryBudget',
        'BudgetRevision', 'RecurringPattern', 'RecurringSchedule', 'CSVImportBatch',
        'BusinessOperatingDay', 'BusinessOperatingDayOverride', 'AnomalyFinding',
        'CategoryStatistics', 'BusinessActivity', 'ReceiptScan'
    ] LOOP
        EXECUTE format('CREATE TRIGGER finsight_chat_insert AFTER INSERT ON public.%I
            REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.finsight_bump_chat_version()', source_table);
        EXECUTE format('CREATE TRIGGER finsight_chat_update AFTER UPDATE ON public.%I
            REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.finsight_bump_chat_version()', source_table);
        EXECUTE format('CREATE TRIGGER finsight_chat_delete AFTER DELETE ON public.%I
            REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.finsight_bump_chat_version()', source_table);
    END LOOP;
END
$$;

-- A revision owns the profile identity for each saved budget line.
CREATE FUNCTION public.finsight_bump_budget_line_chat_version()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    UPDATE public."ChatDataVersion" v
    SET "ChatDataVersion_Revision" = v."ChatDataVersion_Revision" + 1
    FROM public."BudgetRevision" b
    WHERE v."BusinessProfile_ID" = b."BusinessProfile_ID"
      AND b."BudgetRevision_ID" IN (OLD."BudgetRevision_ID", NEW."BudgetRevision_ID");
    RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.finsight_bump_budget_line_chat_version() FROM PUBLIC;
CREATE TRIGGER finsight_chat_budget_line AFTER INSERT OR UPDATE OR DELETE ON public."BudgetRevisionLine"
    FOR EACH ROW EXECUTE FUNCTION public.finsight_bump_budget_line_chat_version();

INSERT INTO public."ChatDataVersion" ("BusinessProfile_ID")
    SELECT "BusinessProfile_ID" FROM public."BusinessProfile"
    ON CONFLICT DO NOTHING;

COMMIT;
