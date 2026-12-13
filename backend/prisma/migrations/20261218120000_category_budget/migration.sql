-- CreateTable
CREATE TABLE "CategoryBudget" (
    "CategoryBudget_ID" SERIAL NOT NULL,
    "BusinessProfile_ID" INTEGER NOT NULL,
    "Category_ID" INTEGER NOT NULL,
    "CategoryBudget_Month" DATE NOT NULL,
    "CategoryBudget_Amount" DECIMAL(12,2) NOT NULL,
    "CategoryBudget_CreatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "CategoryBudget_UpdatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CategoryBudget_pkey" PRIMARY KEY ("CategoryBudget_ID")
);

-- CreateIndex
CREATE INDEX "CategoryBudget_Category_ID_idx" ON "CategoryBudget"("Category_ID");

-- CreateIndex
CREATE UNIQUE INDEX "CategoryBudget_profile_category_month_key" ON "CategoryBudget"("BusinessProfile_ID", "Category_ID", "CategoryBudget_Month");

-- AddForeignKey
ALTER TABLE "CategoryBudget" ADD CONSTRAINT "CategoryBudget_BusinessProfile_ID_fkey" FOREIGN KEY ("BusinessProfile_ID") REFERENCES "BusinessProfile"("BusinessProfile_ID") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CategoryBudget" ADD CONSTRAINT "CategoryBudget_Category_ID_fkey" FOREIGN KEY ("Category_ID") REFERENCES "ExpenseCategory"("Category_ID") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "CategoryBudget" ADD CONSTRAINT "CategoryBudget_amount_nonnegative" CHECK ("CategoryBudget_Amount" >= 0);

-- Application tables are accessible through Express/Prisma only; no client-role policies or grants.
ALTER TABLE public."CategoryBudget" ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE public."CategoryBudget" FROM PUBLIC;

DO $$
DECLARE
    api_role TEXT;
BEGIN
    FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role']
    LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = api_role) THEN
            EXECUTE format('REVOKE ALL PRIVILEGES ON TABLE public."CategoryBudget" FROM %I', api_role);
        END IF;
    END LOOP;
END
$$;
