import { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";
import { ApiError } from "../lib/apiError";

function invalidSelection(): never {
  throw new ApiError(404, "Business profile not found", { code: "CHAT_SELECTION_INVALID" });
}

export async function selectChatBusiness(
  userId: number,
  clientKey: string,
  revision: number,
  businessProfileId: number | null,
): Promise<void> {
  // A deselection keeps its revision so an earlier, delayed switch cannot reopen the tab.
  const count = await prisma.$executeRaw`
    WITH expired AS (
      DELETE FROM "ChatSelection"
      WHERE "User_ID" = ${userId} AND "ChatSelection_ClientKey" <> ${clientKey}::uuid
        AND "ChatSelection_ExpiresAt" < CURRENT_TIMESTAMP - INTERVAL '1 day'
    )
    INSERT INTO "ChatSelection" AS s
      ("User_ID", "ChatSelection_ClientKey", "ChatSelection_Revision", "BusinessProfile_ID", "ChatSelection_ExpiresAt")
    SELECT ${userId}, ${clientKey}::uuid, ${revision}, ${businessProfileId}::int, CURRENT_TIMESTAMP + INTERVAL '1 day'
    WHERE ${businessProfileId}::int IS NULL OR EXISTS (
      SELECT 1 FROM "BusinessProfile"
      WHERE "BusinessProfile_ID" = ${businessProfileId}::int AND "User_ID" = ${userId}
        AND "BusinessProfile_ArchivedAt" IS NULL
    )
    ON CONFLICT ("User_ID", "ChatSelection_ClientKey") DO UPDATE
    SET "BusinessProfile_ID" = EXCLUDED."BusinessProfile_ID",
        "ChatSelection_Revision" = EXCLUDED."ChatSelection_Revision",
        "ChatSelection_ExpiresAt" = EXCLUDED."ChatSelection_ExpiresAt"
    WHERE s."ChatSelection_Revision" < EXCLUDED."ChatSelection_Revision"
      OR (s."ChatSelection_Revision" = EXCLUDED."ChatSelection_Revision"
          AND s."BusinessProfile_ID" IS NOT DISTINCT FROM EXCLUDED."BusinessProfile_ID")
  `;
  if (count !== 1) invalidSelection();
}

export async function assertChatBusiness(
  userId: number,
  clientKey: string,
  revision: number,
  businessProfileId: number,
  tx?: Prisma.TransactionClient,
): Promise<void> {
  // During message writes keep both the selection and archive status stable until commit.
  const rows = await (tx ?? prisma).$queryRaw<{ active: number }[]>`
    SELECT 1 AS active FROM "ChatSelection" s
    JOIN "BusinessProfile" p USING ("User_ID", "BusinessProfile_ID")
    WHERE s."User_ID" = ${userId} AND s."ChatSelection_ClientKey" = ${clientKey}::uuid
      AND s."ChatSelection_Revision" = ${revision} AND s."BusinessProfile_ID" = ${businessProfileId}
      AND s."ChatSelection_ExpiresAt" > statement_timestamp() AND p."BusinessProfile_ArchivedAt" IS NULL
    ${tx ? Prisma.sql`FOR SHARE OF s, p` : Prisma.empty}
  `;
  if (!rows.length) invalidSelection();
}

export async function chatDataVersion(userId: number, businessProfileId: number): Promise<string> {
  const row = await prisma.chatDataVersion.findFirst({
    where: { businessProfileId, businessProfile: { userId, archivedAt: null } },
    select: { revision: true },
  });
  if (!row) invalidSelection();
  return row.revision.toString();
}
