-- Plans and metered usage (admin phase 2, PR A). Nothing grants Plus yet; no Subscription row means Free.

-- CreateEnum
CREATE TYPE "PlanCode" AS ENUM ('FREE', 'PLUS');

-- CreateEnum
CREATE TYPE "UsageFeature" AS ENUM ('RECEIPT_SCAN', 'AI_CREDIT', 'CSV_IMPORT');

-- CreateEnum
CREATE TYPE "UsageReservationStatus" AS ENUM ('RESERVED', 'COMMITTED', 'REFUNDED');

-- CreateTable
CREATE TABLE "Subscription" (
    "Subscription_ID" SERIAL NOT NULL,
    "User_ID" INTEGER NOT NULL,
    "Subscription_Plan" "PlanCode" NOT NULL DEFAULT 'PLUS',
    "Subscription_StartsAt" TIMESTAMP(3) NOT NULL,
    "Subscription_EndsAt" TIMESTAMP(3) NOT NULL,
    "Subscription_CreatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "Subscription_UpdatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Subscription_pkey" PRIMARY KEY ("Subscription_ID")
);

-- CreateTable
CREATE TABLE "SubscriptionUsage" (
    "SubscriptionUsage_ID" SERIAL NOT NULL,
    "User_ID" INTEGER NOT NULL,
    "SubscriptionUsage_CycleStart" DATE NOT NULL,
    "SubscriptionUsage_Feature" "UsageFeature" NOT NULL,
    "SubscriptionUsage_Used" INTEGER NOT NULL DEFAULT 0,
    "SubscriptionUsage_Reserved" INTEGER NOT NULL DEFAULT 0,
    "SubscriptionUsage_UpdatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SubscriptionUsage_pkey" PRIMARY KEY ("SubscriptionUsage_ID")
);

-- CreateTable
CREATE TABLE "UsageReservation" (
    "UsageReservation_ID" SERIAL NOT NULL,
    "UsageReservation_KeyHash" CHAR(64) NOT NULL,
    "UsageReservation_InputHash" CHAR(64) NOT NULL,
    "User_ID" INTEGER NOT NULL,
    "UsageReservation_Feature" "UsageFeature" NOT NULL,
    "UsageReservation_CycleStart" DATE NOT NULL,
    "UsageReservation_Status" "UsageReservationStatus" NOT NULL DEFAULT 'RESERVED',
    "UsageReservation_SettleReason" VARCHAR(40),
    "UsageReservation_CreatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "UsageReservation_SettledAt" TIMESTAMP(3),

    CONSTRAINT "UsageReservation_pkey" PRIMARY KEY ("UsageReservation_ID")
);

-- CreateIndex
CREATE UNIQUE INDEX "Subscription_User_ID_key" ON "Subscription"("User_ID");

-- CreateIndex
CREATE INDEX "Subscription_Subscription_EndsAt_idx" ON "Subscription"("Subscription_EndsAt");

-- CreateIndex
CREATE UNIQUE INDEX "SubscriptionUsage_owner_cycle_feature_key" ON "SubscriptionUsage"("User_ID", "SubscriptionUsage_CycleStart", "SubscriptionUsage_Feature");

-- CreateIndex
CREATE UNIQUE INDEX "UsageReservation_key" ON "UsageReservation"("UsageReservation_KeyHash");

-- CreateIndex
CREATE INDEX "UsageReservation_User_ID_UsageReservation_CycleStart_UsageR_idx" ON "UsageReservation"("User_ID", "UsageReservation_CycleStart", "UsageReservation_Feature");

-- CreateIndex
CREATE INDEX "UsageReservation_UsageReservation_Status_UsageReservation_C_idx" ON "UsageReservation"("UsageReservation_Status", "UsageReservation_CreatedAt");

-- AddForeignKey
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_User_ID_fkey" FOREIGN KEY ("User_ID") REFERENCES "User"("User_ID") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SubscriptionUsage" ADD CONSTRAINT "SubscriptionUsage_User_ID_fkey" FOREIGN KEY ("User_ID") REFERENCES "User"("User_ID") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UsageReservation" ADD CONSTRAINT "UsageReservation_User_ID_fkey" FOREIGN KEY ("User_ID") REFERENCES "User"("User_ID") ON DELETE CASCADE ON UPDATE CASCADE;


-- A unit can never be returned twice: counters stay non-negative.
ALTER TABLE "SubscriptionUsage" ADD CONSTRAINT "SubscriptionUsage_counts_nonnegative"
    CHECK ("SubscriptionUsage_Used" >= 0 AND "SubscriptionUsage_Reserved" >= 0);
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_period_order"
    CHECK ("Subscription_EndsAt" > "Subscription_StartsAt");

-- Application tables are accessible through Express/Prisma only; no client-role policies or grants.
ALTER TABLE public."Subscription" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."SubscriptionUsage" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."UsageReservation" ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE public."Subscription" FROM PUBLIC;
REVOKE ALL PRIVILEGES ON TABLE public."SubscriptionUsage" FROM PUBLIC;
REVOKE ALL PRIVILEGES ON TABLE public."UsageReservation" FROM PUBLIC;

DO $$
DECLARE
    api_role TEXT;
    table_name TEXT;
BEGIN
    FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role']
    LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = api_role) THEN
            FOREACH table_name IN ARRAY ARRAY['Subscription', 'SubscriptionUsage', 'UsageReservation']
            LOOP
                EXECUTE format('REVOKE ALL PRIVILEGES ON TABLE public.%I FROM %I', table_name, api_role);
            END LOOP;
        END IF;
    END LOOP;
END
$$;
