-- CreateEnum
CREATE TYPE "SupportTicketStatus" AS ENUM ('OPEN', 'RESOLVED');

-- CreateEnum
CREATE TYPE "SupportTicketCategory" AS ENUM ('ACCOUNT', 'PAYMENT', 'RECEIPT_SCAN', 'OTHER');

-- CreateTable
CREATE TABLE "SupportTicket" (
    "SupportTicket_ID" SERIAL NOT NULL,
    "User_ID" INTEGER NOT NULL,
    "SupportTicket_Subject" VARCHAR(120) NOT NULL,
    "SupportTicket_Category" "SupportTicketCategory" NOT NULL,
    "SupportTicket_Status" "SupportTicketStatus" NOT NULL DEFAULT 'OPEN',
    "SupportTicket_LastMessageAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "SupportTicket_ResolvedAt" TIMESTAMP(3),
    "SupportTicket_CreatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SupportTicket_pkey" PRIMARY KEY ("SupportTicket_ID")
);

-- CreateTable
CREATE TABLE "SupportMessage" (
    "SupportMessage_ID" SERIAL NOT NULL,
    "SupportTicket_ID" INTEGER NOT NULL,
    "SupportMessage_FromAdmin" BOOLEAN NOT NULL,
    "SupportMessage_Body" VARCHAR(4000) NOT NULL,
    "SupportMessage_ReadAt" TIMESTAMP(3),
    "SupportMessage_CreatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SupportMessage_pkey" PRIMARY KEY ("SupportMessage_ID")
);

-- CreateIndex
CREATE INDEX "SupportTicket_User_ID_SupportTicket_LastMessageAt_idx" ON "SupportTicket"("User_ID", "SupportTicket_LastMessageAt");

-- CreateIndex
CREATE INDEX "SupportTicket_SupportTicket_Status_SupportTicket_LastMessag_idx" ON "SupportTicket"("SupportTicket_Status", "SupportTicket_LastMessageAt");

-- CreateIndex
CREATE INDEX "SupportTicket_SupportTicket_ResolvedAt_idx" ON "SupportTicket"("SupportTicket_ResolvedAt");

-- CreateIndex
CREATE INDEX "SupportMessage_SupportTicket_ID_SupportMessage_ID_idx" ON "SupportMessage"("SupportTicket_ID", "SupportMessage_ID");

-- CreateIndex
CREATE INDEX "SupportMessage_SupportMessage_FromAdmin_SupportMessage_Read_idx" ON "SupportMessage"("SupportMessage_FromAdmin", "SupportMessage_ReadAt");

-- AddForeignKey
ALTER TABLE "SupportTicket" ADD CONSTRAINT "SupportTicket_User_ID_fkey" FOREIGN KEY ("User_ID") REFERENCES "User"("User_ID") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportMessage" ADD CONSTRAINT "SupportMessage_SupportTicket_ID_fkey" FOREIGN KEY ("SupportTicket_ID") REFERENCES "SupportTicket"("SupportTicket_ID") ON DELETE CASCADE ON UPDATE CASCADE;


-- Text is never blank, and a resolved ticket has its resolution time.
ALTER TABLE "SupportTicket" ADD CONSTRAINT "SupportTicket_subject_present"
    CHECK (length(btrim("SupportTicket_Subject")) > 0);
ALTER TABLE "SupportTicket" ADD CONSTRAINT "SupportTicket_resolution_complete"
    CHECK (("SupportTicket_Status" = 'RESOLVED') = ("SupportTicket_ResolvedAt" IS NOT NULL));
ALTER TABLE "SupportMessage" ADD CONSTRAINT "SupportMessage_body_present"
    CHECK (length(btrim("SupportMessage_Body")) > 0);

-- Application tables are accessible through Express/Prisma only; no client-role policies or grants.
ALTER TABLE public."SupportTicket" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."SupportMessage" ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE public."SupportTicket" FROM PUBLIC;
REVOKE ALL PRIVILEGES ON TABLE public."SupportMessage" FROM PUBLIC;

DO $$
DECLARE
    api_role TEXT;
BEGIN
    FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role']
    LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = api_role) THEN
            EXECUTE format('REVOKE ALL PRIVILEGES ON TABLE public."SupportTicket" FROM %I', api_role);
            EXECUTE format('REVOKE ALL PRIVILEGES ON TABLE public."SupportMessage" FROM %I', api_role);
        END IF;
    END LOOP;
END
$$;
