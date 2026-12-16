-- Activity history: what changed in an owner's records and imports, and when.
CREATE TABLE "BusinessActivity" (
    "BusinessActivity_ID" SERIAL NOT NULL,
    "BusinessProfile_ID" INTEGER NOT NULL,
    "BusinessActivity_Action" VARCHAR(40) NOT NULL,
    "BusinessActivity_EntityType" VARCHAR(16) NOT NULL,
    "BusinessActivity_EntityID" INTEGER NOT NULL,
    "BusinessActivity_Source" VARCHAR(24),
    "BusinessActivity_Label" VARCHAR(255) NOT NULL,
    "BusinessActivity_Amount" DECIMAL(12,2),
    "BusinessActivity_Details" JSONB,
    "BusinessActivity_RelatedActivityID" INTEGER,
    "BusinessActivity_CreatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BusinessActivity_pkey" PRIMARY KEY ("BusinessActivity_ID")
);

-- CreateIndex
CREATE UNIQUE INDEX "BusinessActivity_related_key" ON "BusinessActivity"("BusinessActivity_RelatedActivityID");
CREATE INDEX "BusinessActivity_profile_created_idx" ON "BusinessActivity"("BusinessProfile_ID", "BusinessActivity_CreatedAt" DESC, "BusinessActivity_ID" DESC);
CREATE INDEX "BusinessActivity_profile_entity_idx" ON "BusinessActivity"("BusinessProfile_ID", "BusinessActivity_EntityType", "BusinessActivity_EntityID");

-- AddForeignKey
ALTER TABLE "BusinessActivity" ADD CONSTRAINT "BusinessActivity_BusinessProfile_ID_fkey" FOREIGN KEY ("BusinessProfile_ID") REFERENCES "BusinessProfile"("BusinessProfile_ID") ON DELETE CASCADE ON UPDATE CASCADE;

-- Deny-all for the Supabase API roles, like every application table.
ALTER TABLE public."BusinessActivity" ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE public."BusinessActivity" FROM PUBLIC;
REVOKE ALL PRIVILEGES ON SEQUENCE public."BusinessActivity_BusinessActivity_ID_seq" FROM PUBLIC;

DO $$
DECLARE
    api_role TEXT;
BEGIN
    FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role']
    LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = api_role) THEN
            EXECUTE format('REVOKE ALL PRIVILEGES ON TABLE public."BusinessActivity" FROM %I', api_role);
            EXECUTE format('REVOKE ALL PRIVILEGES ON SEQUENCE public."BusinessActivity_BusinessActivity_ID_seq" FROM %I', api_role);
        END IF;
    END LOOP;
END
$$;
