-- CreateEnum
CREATE TYPE "PaymentChannel" AS ENUM ('GCASH', 'MAYA');

-- CreateEnum
CREATE TYPE "PaymentStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- CreateTable
CREATE TABLE "PaymentSubmission" (
    "PaymentSubmission_ID" SERIAL NOT NULL,
    "User_ID" INTEGER NOT NULL,
    "PaymentSubmission_Plan" "PlanCode" NOT NULL DEFAULT 'PLUS',
    "PaymentSubmission_PriceCentavos" INTEGER NOT NULL,
    "PaymentSubmission_PeriodDays" INTEGER NOT NULL,
    "PaymentSubmission_AmountCentavos" INTEGER NOT NULL,
    "PaymentSubmission_Channel" "PaymentChannel" NOT NULL,
    "PaymentSubmission_Reference" VARCHAR(40) NOT NULL,
    "PaymentSubmission_ReferenceNormalized" VARCHAR(40) NOT NULL,
    "PaymentSubmission_PaidOn" DATE NOT NULL,
    "PaymentSubmission_ProofKey" VARCHAR(200),
    "PaymentSubmission_ProofMime" VARCHAR(20) NOT NULL,
    "PaymentSubmission_ProofPurgedAt" TIMESTAMP(3),
    "PaymentSubmission_Status" "PaymentStatus" NOT NULL DEFAULT 'PENDING',
    "PaymentSubmission_ReviewerID" INTEGER,
    "PaymentSubmission_DecidedAt" TIMESTAMP(3),
    "PaymentSubmission_RejectReason" VARCHAR(500),
    "PaymentSubmission_CreatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "PaymentSubmission_UpdatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PaymentSubmission_pkey" PRIMARY KEY ("PaymentSubmission_ID")
);

-- CreateIndex
CREATE INDEX "PaymentSubmission_PaymentSubmission_Status_PaymentSubmissio_idx" ON "PaymentSubmission"("PaymentSubmission_Status", "PaymentSubmission_CreatedAt");

-- CreateIndex
CREATE INDEX "PaymentSubmission_User_ID_PaymentSubmission_CreatedAt_idx" ON "PaymentSubmission"("User_ID", "PaymentSubmission_CreatedAt");

-- CreateIndex
CREATE INDEX "PaymentSubmission_PaymentSubmission_DecidedAt_idx" ON "PaymentSubmission"("PaymentSubmission_DecidedAt");

-- AddForeignKey
ALTER TABLE "PaymentSubmission" ADD CONSTRAINT "PaymentSubmission_User_ID_fkey" FOREIGN KEY ("User_ID") REFERENCES "User"("User_ID") ON DELETE CASCADE ON UPDATE CASCADE;


-- A reference is pending or approved at most once per channel; a rejected one may be sent again.
CREATE UNIQUE INDEX "PaymentSubmission_active_reference_key"
    ON "PaymentSubmission"("PaymentSubmission_Channel", "PaymentSubmission_ReferenceNormalized")
    WHERE "PaymentSubmission_Status" IN ('PENDING', 'APPROVED');

ALTER TABLE "PaymentSubmission" ADD CONSTRAINT "PaymentSubmission_amounts_positive"
    CHECK ("PaymentSubmission_AmountCentavos" > 0 AND "PaymentSubmission_PriceCentavos" > 0 AND "PaymentSubmission_PeriodDays" > 0);
-- A decision has a time, and a rejection has its reason.
ALTER TABLE "PaymentSubmission" ADD CONSTRAINT "PaymentSubmission_decision_complete"
    CHECK (("PaymentSubmission_Status" = 'PENDING') = ("PaymentSubmission_DecidedAt" IS NULL)
       AND ("PaymentSubmission_Status" <> 'REJECTED' OR "PaymentSubmission_RejectReason" IS NOT NULL));

-- Application tables are accessible through Express/Prisma only; no client-role policies or grants.
ALTER TABLE public."PaymentSubmission" ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE public."PaymentSubmission" FROM PUBLIC;

DO $$
DECLARE
    api_role TEXT;
BEGIN
    FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role']
    LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = api_role) THEN
            EXECUTE format('REVOKE ALL PRIVILEGES ON TABLE public."PaymentSubmission" FROM %I', api_role);
        END IF;
    END LOOP;
END
$$;
