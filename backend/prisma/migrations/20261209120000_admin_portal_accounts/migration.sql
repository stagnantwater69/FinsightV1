-- Administrator portal, phase 1: a fixed role on each account and an append-only audit ledger.

-- CreateEnum
CREATE TYPE "UserRole" AS ENUM ('OWNER', 'ADMIN');

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "User_Role" "UserRole" NOT NULL DEFAULT 'OWNER';

-- CreateTable
CREATE TABLE "AdminAuditLog" (
    "AdminAuditLog_ID" SERIAL NOT NULL,
    "AdminAuditLog_ActorID" INTEGER,
    "AdminAuditLog_Action" VARCHAR(60) NOT NULL,
    "AdminAuditLog_TargetType" VARCHAR(30) NOT NULL,
    "AdminAuditLog_TargetID" VARCHAR(64) NOT NULL,
    "AdminAuditLog_Reason" VARCHAR(500) NOT NULL,
    "AdminAuditLog_RequestID" VARCHAR(100),
    "AdminAuditLog_Before" JSONB,
    "AdminAuditLog_After" JSONB,
    "AdminAuditLog_CreatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AdminAuditLog_pkey" PRIMARY KEY ("AdminAuditLog_ID")
);

-- CreateIndex
CREATE INDEX "AdminAuditLog_AdminAuditLog_CreatedAt_AdminAuditLog_ID_idx" ON "AdminAuditLog"("AdminAuditLog_CreatedAt", "AdminAuditLog_ID");

-- CreateIndex
CREATE INDEX "AdminAuditLog_AdminAuditLog_TargetType_AdminAuditLog_Target_idx" ON "AdminAuditLog"("AdminAuditLog_TargetType", "AdminAuditLog_TargetID", "AdminAuditLog_CreatedAt");

-- CreateIndex
CREATE INDEX "AdminAuditLog_AdminAuditLog_ActorID_AdminAuditLog_CreatedAt_idx" ON "AdminAuditLog"("AdminAuditLog_ActorID", "AdminAuditLog_CreatedAt");


-- The ledger is append-only: a row cannot be changed or removed once written.
CREATE FUNCTION "AdminAuditLog_refuse_change"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'AdminAuditLog rows cannot be changed or deleted'
        USING ERRCODE = 'insufficient_privilege';
END
$$;

CREATE TRIGGER "AdminAuditLog_append_only"
    BEFORE UPDATE OR DELETE ON "AdminAuditLog"
    FOR EACH ROW EXECUTE FUNCTION "AdminAuditLog_refuse_change"();

-- Application tables are accessible through Express/Prisma only; no client-role policies or grants.
ALTER TABLE public."AdminAuditLog" ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE public."AdminAuditLog" FROM PUBLIC;
REVOKE ALL PRIVILEGES ON FUNCTION public."AdminAuditLog_refuse_change"() FROM PUBLIC;

DO $$
DECLARE
    api_role TEXT;
BEGIN
    FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role']
    LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = api_role) THEN
            EXECUTE format(
                'REVOKE ALL PRIVILEGES ON TABLE public."AdminAuditLog" FROM %I',
                api_role
            );
        END IF;
    END LOOP;
END
$$;
