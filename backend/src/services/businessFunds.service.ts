import { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";
import { ApiError } from "../lib/apiError";
import { resolveBusinessToday, utcDateKey } from "../lib/dates";

function fundActivity(businessProfileId: number) {
  return { businessProfileId, entityId: businessProfileId, entityType: "FUND", action: "FUNDS_ADDED" };
}

const select = { id: true, amount: true, createdAt: true, details: true } as const;

function publicEntry(row: Prisma.BusinessActivityGetPayload<{ select: typeof select }>) {
  const { id, amount, createdAt, details } = row;
  if (!amount || !details || typeof details !== "object" || Array.isArray(details) || typeof details.date !== "string") {
    throw new ApiError(500, "Could not read a business funds entry.");
  }
  return { id, amount: amount.toNumber(), date: details.date, createdAt: createdAt.toISOString() };
}

type AddFundsInput = { businessProfileId: number; amount: number; clientRequestId: string };

export async function addFunds(userId: number, { businessProfileId, amount, clientRequestId }: AddFundsInput) {
  return prisma.$transaction(async tx => {
    // Serialize retries and balance resets before reading either the request ID or the baseline.
    const [profile] = await tx.$queryRaw<{ timezone: string; availableFundsBaselineAt: Date }[]>`
      SELECT "BusinessProfile_Timezone" AS timezone, "BusinessProfile_AvailableFundsBaselineAt" AS "availableFundsBaselineAt"
      FROM "BusinessProfile"
      WHERE "BusinessProfile_ID" = ${businessProfileId} AND "User_ID" = ${userId} AND "BusinessProfile_ArchivedAt" IS NULL
      FOR UPDATE`;
    if (!profile) throw new ApiError(404, "Business profile not found");

    const existing = await tx.businessActivity.findFirst({
      where: { ...fundActivity(businessProfileId), details: { path: ["clientRequestId"], equals: clientRequestId } },
      select,
    });
    if (existing) {
      if (!existing.amount?.equals(amount)) throw new ApiError(409, "This request already added a different amount.");
      return publicEntry(existing);
    }

    const entry = await tx.businessActivity.create({
      data: {
        ...fundActivity(businessProfileId),
        source: "MANUAL_ENTRY", label: "Business funds", amount: new Prisma.Decimal(amount),
        details: {
          date: utcDateKey(resolveBusinessToday(profile.timezone)),
          baselineAt: profile.availableFundsBaselineAt.toISOString(),
          clientRequestId,
        },
      },
      select,
    });
    return publicEntry(entry);
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
}

type ListFundsInput = { businessProfileId: number; page: number; pageSize: number };

export async function listFunds(userId: number, { businessProfileId, page, pageSize }: ListFundsInput) {
  return prisma.$transaction(async tx => {
    const profile = await tx.businessProfile.findFirst({
      where: { id: businessProfileId, userId, archivedAt: null }, select: { id: true },
    });
    if (!profile) throw new ApiError(404, "Business profile not found");
    const where = fundActivity(businessProfileId);
    const rows = await tx.businessActivity.findMany({
      where, select, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: (page - 1) * pageSize, take: pageSize,
    });
    const totalCount = await tx.businessActivity.count({ where });
    return { items: rows.map(publicEntry), totalCount, page, pageSize };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
}
