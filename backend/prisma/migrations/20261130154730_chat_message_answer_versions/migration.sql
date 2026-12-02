-- AlterTable
ALTER TABLE "ChatMessage" ADD COLUMN     "Message_IsActiveVersion" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "Message_ReplyTo_ID" INTEGER;

-- CreateIndex
CREATE INDEX "ChatMessage_conversation_reply_to_idx" ON "ChatMessage"("Conversation_ID", "Message_ReplyTo_ID");

-- CreateIndex
CREATE UNIQUE INDEX "ChatMessage_ID_Conversation_ID_key" ON "ChatMessage"("Message_ID", "Conversation_ID");

-- AddForeignKey
ALTER TABLE "ChatMessage" ADD CONSTRAINT "ChatMessage_reply_to_fkey" FOREIGN KEY ("Message_ReplyTo_ID", "Conversation_ID") REFERENCES "ChatMessage"("Message_ID", "Conversation_ID") ON DELETE CASCADE ON UPDATE CASCADE;

-- Backfill: each existing assistant message answers the message just before it
-- in its conversation, when that message is the user's. A second assistant row
-- in a row stays unpaired, so the unique index below cannot fail on old data.
-- Every existing row keeps the default active flag.
UPDATE "ChatMessage" AS answer
SET "Message_ReplyTo_ID" = ordered.previous_id
FROM (
    SELECT
        "Message_ID",
        "Message_Role",
        LAG("Message_ID") OVER thread AS previous_id,
        LAG("Message_Role") OVER thread AS previous_role
    FROM "ChatMessage"
    WINDOW thread AS (PARTITION BY "Conversation_ID" ORDER BY "Message_Timestamp", "Message_ID")
) AS ordered
WHERE answer."Message_ID" = ordered."Message_ID"
  AND ordered."Message_Role" = 'assistant'
  AND ordered.previous_role = 'user';

-- Migration-only partial uniqueness: at most one active answer version per
-- question. Prisma cannot express the predicate, so schema.prisma omits it.
CREATE UNIQUE INDEX "ChatMessage_active_version_key"
    ON "ChatMessage"("Message_ReplyTo_ID")
    WHERE "Message_IsActiveVersion" AND "Message_ReplyTo_ID" IS NOT NULL;
