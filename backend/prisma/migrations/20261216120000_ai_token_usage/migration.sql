-- CreateEnum
CREATE TYPE "AiTokenUsageFeature" AS ENUM ('RECEIPT_SCAN', 'CHAT', 'CHAT_LOOKUP', 'CATEGORY_SUGGESTION', 'PURCHASE_REVIEW');

-- CreateTable
CREATE TABLE "AiTokenUsage" (
    "AiTokenUsage_ID" SERIAL NOT NULL,
    "AiTokenUsage_CreatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "AiTokenUsage_Feature" "AiTokenUsageFeature" NOT NULL,
    "AiTokenUsage_Model" VARCHAR(128) NOT NULL,
    "AiTokenUsage_InputTokens" INTEGER NOT NULL,
    "AiTokenUsage_OutputTokens" INTEGER NOT NULL,
    "AiTokenUsage_ThinkingTokens" INTEGER NOT NULL,
    "AiTokenUsage_UsedFallbackKey" BOOLEAN NOT NULL,

    CONSTRAINT "AiTokenUsage_pkey" PRIMARY KEY ("AiTokenUsage_ID")
);

-- CreateIndex
CREATE INDEX "AiTokenUsage_AiTokenUsage_CreatedAt_AiTokenUsage_ID_idx" ON "AiTokenUsage"("AiTokenUsage_CreatedAt", "AiTokenUsage_ID");

-- Restrict usage events to the application database connection.
ALTER TABLE public."AiTokenUsage" ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE public."AiTokenUsage" FROM PUBLIC;
REVOKE ALL PRIVILEGES ON SEQUENCE public."AiTokenUsage_AiTokenUsage_ID_seq" FROM PUBLIC;

DO $$
DECLARE
    api_role TEXT;
BEGIN
    FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role']
    LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = api_role) THEN
            EXECUTE format('REVOKE ALL PRIVILEGES ON TABLE public."AiTokenUsage" FROM %I', api_role);
            EXECUTE format('REVOKE ALL PRIVILEGES ON SEQUENCE public."AiTokenUsage_AiTokenUsage_ID_seq" FROM %I', api_role);
        END IF;
    END LOOP;
END
$$;
