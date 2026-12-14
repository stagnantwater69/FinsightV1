-- CreateTable
CREATE TABLE "BudgetRevision" (
    "BudgetRevision_ID" SERIAL NOT NULL,
    "BusinessProfile_ID" INTEGER NOT NULL,
    "BudgetRevision_Month" DATE NOT NULL,
    "BudgetRevision_Number" INTEGER NOT NULL,
    "BudgetRevision_Operation" VARCHAR(16) NOT NULL,
    "BudgetRevision_RequestID" VARCHAR(128),
    "BudgetRevision_RequestHash" CHAR(64),
    "BudgetRevision_CreatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BudgetRevision_pkey" PRIMARY KEY ("BudgetRevision_ID")
);

-- CreateTable
CREATE TABLE "BudgetRevisionLine" (
    "BudgetRevision_ID" INTEGER NOT NULL,
    "Category_ID" INTEGER NOT NULL,
    "BudgetRevisionLine_Name" VARCHAR(100) NOT NULL,
    "BudgetRevisionLine_CostBehavior" "ExpenseCostBehavior" NOT NULL,
    "BudgetRevisionLine_Amount" DECIMAL(18,2) NOT NULL,

    CONSTRAINT "BudgetRevisionLine_pkey" PRIMARY KEY ("BudgetRevision_ID","Category_ID")
);

-- CreateTable
CREATE TABLE "BudgetAlertPreference" (
    "BusinessProfile_ID" INTEGER NOT NULL,
    "User_ID" INTEGER NOT NULL,
    "BudgetAlertPreference_Thresholds" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
    "BudgetAlertPreference_Forecast" BOOLEAN NOT NULL DEFAULT false,
    "BudgetAlertPreference_Bills" BOOLEAN NOT NULL DEFAULT false,
    "BudgetAlertPreference_Categories" BOOLEAN NOT NULL DEFAULT false,
    "BudgetAlertPreference_LastCheckedDate" DATE,
    "BudgetAlertPreference_UpdatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BudgetAlertPreference_pkey" PRIMARY KEY ("BusinessProfile_ID")
);

-- CreateTable
CREATE TABLE "BudgetAlertEvent" (
    "BudgetAlertEvent_ID" SERIAL NOT NULL,
    "BusinessProfile_ID" INTEGER NOT NULL,
    "User_ID" INTEGER NOT NULL,
    "BudgetAlertEvent_Month" VARCHAR(7) NOT NULL,
    "BudgetAlertEvent_Scope" VARCHAR(32) NOT NULL,
    "BudgetAlertEvent_Rule" VARCHAR(24) NOT NULL,
    "BudgetAlertEvent_CreatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BudgetAlertEvent_pkey" PRIMARY KEY ("BudgetAlertEvent_ID")
);

-- CreateIndex
CREATE UNIQUE INDEX "BudgetRevision_profile_month_revision_key" ON "BudgetRevision"("BusinessProfile_ID", "BudgetRevision_Month", "BudgetRevision_Number");

-- CreateIndex
CREATE UNIQUE INDEX "BudgetRevision_profile_month_request_key" ON "BudgetRevision"("BusinessProfile_ID", "BudgetRevision_Month", "BudgetRevision_RequestID");

-- CreateIndex
CREATE INDEX "BudgetAlertPreference_checked_profile_idx" ON "BudgetAlertPreference"("BudgetAlertPreference_LastCheckedDate", "BusinessProfile_ID");

-- CreateIndex
CREATE UNIQUE INDEX "BudgetAlertPreference_profile_owner_key" ON "BudgetAlertPreference"("BusinessProfile_ID", "User_ID");

-- CreateIndex
CREATE UNIQUE INDEX "BudgetAlertEvent_profile_owner_month_scope_rule_key" ON "BudgetAlertEvent"("BusinessProfile_ID", "User_ID", "BudgetAlertEvent_Month", "BudgetAlertEvent_Scope", "BudgetAlertEvent_Rule");

-- AddForeignKey
ALTER TABLE "BudgetRevision" ADD CONSTRAINT "BudgetRevision_BusinessProfile_ID_fkey" FOREIGN KEY ("BusinessProfile_ID") REFERENCES "BusinessProfile"("BusinessProfile_ID") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BudgetRevisionLine" ADD CONSTRAINT "BudgetRevisionLine_BudgetRevision_ID_fkey" FOREIGN KEY ("BudgetRevision_ID") REFERENCES "BudgetRevision"("BudgetRevision_ID") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BudgetAlertPreference" ADD CONSTRAINT "BudgetAlertPreference_BusinessProfile_ID_User_ID_fkey" FOREIGN KEY ("BusinessProfile_ID", "User_ID") REFERENCES "BusinessProfile"("BusinessProfile_ID", "User_ID") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BudgetAlertEvent" ADD CONSTRAINT "BudgetAlertEvent_BusinessProfile_ID_User_ID_fkey" FOREIGN KEY ("BusinessProfile_ID", "User_ID") REFERENCES "BusinessProfile"("BusinessProfile_ID", "User_ID") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "BudgetRevision" ADD CONSTRAINT "BudgetRevision_valid_number" CHECK ("BudgetRevision_Number" >= 0 AND EXTRACT(DAY FROM "BudgetRevision_Month") = 1);
ALTER TABLE "BudgetRevisionLine" ADD CONSTRAINT "BudgetRevisionLine_nonnegative" CHECK ("BudgetRevisionLine_Amount" >= 0);

ALTER TABLE public."BudgetRevision" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."BudgetRevisionLine" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."BudgetAlertPreference" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."BudgetAlertEvent" ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE public."BudgetRevision", public."BudgetRevisionLine", public."BudgetAlertPreference", public."BudgetAlertEvent" FROM PUBLIC;
REVOKE ALL PRIVILEGES ON SEQUENCE public."BudgetRevision_BudgetRevision_ID_seq", public."BudgetAlertEvent_BudgetAlertEvent_ID_seq" FROM PUBLIC;

DO $$
DECLARE
    api_role TEXT;
BEGIN
    FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role']
    LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = api_role) THEN
            EXECUTE format('REVOKE ALL PRIVILEGES ON TABLE public."BudgetRevision", public."BudgetRevisionLine", public."BudgetAlertPreference", public."BudgetAlertEvent" FROM %I', api_role);
            EXECUTE format('REVOKE ALL PRIVILEGES ON SEQUENCE public."BudgetRevision_BudgetRevision_ID_seq", public."BudgetAlertEvent_BudgetAlertEvent_ID_seq" FROM %I', api_role);
        END IF;
    END LOOP;
END
$$;
