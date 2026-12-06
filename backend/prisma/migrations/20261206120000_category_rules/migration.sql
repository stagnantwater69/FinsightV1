-- CreateTable
CREATE TABLE "CategoryRule" (
    "CategoryRule_ID" SERIAL NOT NULL,
    "BusinessProfile_ID" INTEGER NOT NULL,
    "CategoryRule_Kind" VARCHAR(10) NOT NULL,
    "CategoryRule_MatchKey" VARCHAR(255) NOT NULL,
    "CategoryRule_Label" VARCHAR(255) NOT NULL,
    "Category_ID" INTEGER NOT NULL,
    "CategoryRule_CreatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CategoryRule_pkey" PRIMARY KEY ("CategoryRule_ID")
);

-- CreateIndex
CREATE INDEX "CategoryRule_Category_ID_idx" ON "CategoryRule"("Category_ID");

-- CreateIndex
CREATE UNIQUE INDEX "CategoryRule_BusinessProfile_ID_CategoryRule_Kind_CategoryR_key" ON "CategoryRule"("BusinessProfile_ID", "CategoryRule_Kind", "CategoryRule_MatchKey");

-- AddForeignKey
ALTER TABLE "CategoryRule" ADD CONSTRAINT "CategoryRule_BusinessProfile_ID_fkey" FOREIGN KEY ("BusinessProfile_ID") REFERENCES "BusinessProfile"("BusinessProfile_ID") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CategoryRule" ADD CONSTRAINT "CategoryRule_Category_ID_fkey" FOREIGN KEY ("Category_ID") REFERENCES "ExpenseCategory"("Category_ID") ON DELETE CASCADE ON UPDATE CASCADE;


-- Application tables are accessible through Express/Prisma only; no client-role policies or grants.
ALTER TABLE public."CategoryRule" ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE public."CategoryRule" FROM PUBLIC;

DO $$
DECLARE
    api_role TEXT;
BEGIN
    FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role']
    LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = api_role) THEN
            EXECUTE format(
                'REVOKE ALL PRIVILEGES ON TABLE public."CategoryRule" FROM %I',
                api_role
            );
        END IF;
    END LOOP;
END
$$;
