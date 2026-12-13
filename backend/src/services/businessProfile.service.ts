import { prisma } from "../config/prisma";
import { ApiError } from "../middleware/error.middleware";
import {
  deletePublicImageUrl,
  deleteSupersededPublicImages,
  PUBLIC_IMAGE_UPLOAD_TRANSACTION_TIMEOUT_MS,
  publicImagePathFromUrl,
  uploadBusinessLogo,
  validatePublicImageUpload,
} from "./storage.service";
import { AccountStatus, CsvImportProcessingStatus, Prisma, type BusinessProfile } from "@prisma/client";
import { resolveBusinessToday, utcStartOfMonth } from "../lib/dates";
import { lockExpenseDuplicateWriteGate, lockSalesDuplicateWriteGate } from "../lib/recordLock";
import { largeExpenseThresholdFor } from "./expenseRecord.service";
import { assertBusinessProfileCapacity } from "./usage.service";
import { COUNTED_EXPENSE, heldExpenseWhere, monthExpenseFacts, nextMonthStart } from "./financialPosition.service";
import { starterCategoriesFor } from "../lib/starterCategories";
import { defaultCostBehavior } from "../lib/expenseCostBehavior";

interface CreateInput {
  name: string;
  type: string;
  availableFunds: number;
  expectedMonthlyExpenses: number | null;
  operatingDays: number;
  largeExpenseThresholdPercent?: number;
  timezone?: string;
  starterCategoryKeys?: string[];
}

interface UpdateInput {
  name?: string;
  type?: string;
  availableFunds?: number;
  expectedMonthlyExpenses?: number | null;
  operatingDays?: number;
  largeExpenseThresholdPercent?: number;
  timezone?: string;
}

// Every read/write path below includes this so the card grid in the web UI
// can show a "Records" figure without a second round trip per business.
const withRecordCount = {
  _count: { select: { expenseRecords: true, salesReferenceRecords: true } },
} as const;

type ProfileWithCount = BusinessProfile & {
  _count: { expenseRecords: number; salesReferenceRecords: number };
};

type BusinessProfileDb = Prisma.TransactionClient | typeof prisma;

function toDTO(profile: ProfileWithCount) {
  return {
    id: profile.id,
    name: profile.name,
    type: profile.type,
    availableFunds: Number(profile.availableFunds),
    availableFundsBaselineAt: profile.availableFundsBaselineAt,
    availableFundsBaselineDate: profile.availableFundsBaselineDate.toISOString().slice(0, 10),
    expectedMonthlyExpenses:
      profile.expectedMonthlyExpenses === null ? null : Number(profile.expectedMonthlyExpenses),
    expectedMonthlyExpensesSourceMonth:
      profile.expectedMonthlyExpensesSourceMonth?.toISOString().slice(0, 7) ?? null,
    expenseRecordsCompleteThroughMonth:
      profile.expenseRecordsCompleteThroughMonth?.toISOString().slice(0, 7) ?? null,
    expenseRecordsCompleteThroughConfirmedAt: profile.expenseRecordsCompleteThroughConfirmedAt,
    operatingDays: profile.operatingDays,
    largeExpenseThresholdPercent: Number(profile.largeExpenseThresholdPercent),
    timezone: profile.timezone,
    logoUrl: profile.logoUrl,
    createdAt: profile.createdAt,
    archivedAt: profile.archivedAt,
    isArchived: profile.archivedAt !== null,
    recordCount: profile._count.expenseRecords + profile._count.salesReferenceRecords,
  };
}

// Never distinguish "doesn't exist" from "exists but belongs to someone
// else" in the error — both return 404, so ownership can't be probed.
async function findOwned(
  userId: number,
  id: number,
  db: BusinessProfileDb = prisma,
): Promise<ProfileWithCount> {
  const profile = await db.businessProfile.findFirst({ where: { id, userId }, include: withRecordCount });
  if (!profile) {
    throw new ApiError(404, "Business profile not found");
  }
  return profile;
}

async function findActiveCsvImport(db: BusinessProfileDb, businessProfileId: number) {
  return db.cSVImportBatch.findFirst({
    where: {
      businessProfileId,
      processingStatus: {
        in: [CsvImportProcessingStatus.PENDING, CsvImportProcessingStatus.PROCESSING],
      },
    },
    select: { id: true },
  });
}

export async function createBusinessProfile(userId: number, input: CreateInput) {
  const availableFundsBaselineAt = new Date();
  const timezone = input.timezone ?? "Asia/Manila";
  const { starterCategoryKeys, ...fields } = input;
  const selectedKeys = new Set(starterCategoryKeys);
  const categories = starterCategoriesFor(input.type)
    .filter(({ key }) => selectedKeys.has(key))
    .map(({ name, description }) => ({ name, description, costBehavior: defaultCostBehavior(name, input.type) }));
  if (categories.length !== selectedKeys.size) {
    throw new ApiError(400, "Choose starter categories for this business type");
  }
  const profile = await prisma.$transaction(async (tx) => {
    await assertBusinessProfileCapacity(tx, userId, "create");
    return tx.businessProfile.create({
      data: {
        userId,
        ...fields,
        timezone,
        categories: categories.length > 0 ? { create: categories } : undefined,
        availableFundsBaselineAt,
        availableFundsBaselineDate: resolveBusinessToday(timezone, availableFundsBaselineAt),
      },
      include: withRecordCount,
    });
  });
  return toDTO(profile);
}

export async function listBusinessProfiles(userId: number, includeArchived = false) {
  const profiles = await prisma.businessProfile.findMany({
    where: { userId, ...(includeArchived ? {} : { archivedAt: null }) },
    orderBy: { createdAt: "asc" },
    include: withRecordCount,
  });
  return profiles.map(toDTO);
}

/**
 * Soft delete. The profile and every record, insight and AI conversation
 * attached to it are left completely intact — only its visibility changes.
 *
 * There is deliberately no hard delete anywhere in this app. Every child
 * relation cascades from BusinessProfile, so a real delete would wipe an
 * owner's entire financial history for that business in one irreversible
 * click. For a tool whose value IS that history, archive is the correct
 * destructive-action ceiling.
 */
export async function archiveBusinessProfile(userId: number, id: number) {
  const existing = await findOwned(userId, id);
  if (existing.archivedAt) {
    return toDTO(existing); // already archived — idempotent, not an error
  }
  const profile = await prisma.businessProfile.update({
    where: { id },
    data: { archivedAt: new Date() },
    include: withRecordCount,
  });
  return toDTO(profile);
}

export async function restoreBusinessProfile(userId: number, id: number) {
  const existing = await findOwned(userId, id);
  if (!existing.archivedAt) {
    return toDTO(existing); // already active — idempotent
  }
  const profile = await prisma.$transaction(async (tx) => {
    // Archived profiles already count, so a restore is refused only for an account over its plan's total.
    await assertBusinessProfileCapacity(tx, userId, "restore");
    return tx.businessProfile.update({
      where: { id },
      data: { archivedAt: null },
      include: withRecordCount,
    });
  });
  return toDTO(profile);
}

export async function getBusinessProfile(userId: number, id: number) {
  const profile = await findOwned(userId, id);
  return toDTO(profile);
}

/**
 * Large-expense advice after the owner changes the estimate or threshold %.
 * Only clears flags that no longer apply; a lower threshold never adds flags
 * to records saved before it.
 */
async function recheckLargeExpenseFlags(
  tx: Prisma.TransactionClient,
  profile: Pick<BusinessProfile, "id" | "expectedMonthlyExpenses" | "largeExpenseThresholdPercent">,
) {
  const threshold = largeExpenseThresholdFor(profile);
  await tx.expenseRecord.updateMany({
    where: {
      businessProfileId: profile.id,
      largeExpenseFlag: true,
      ...(threshold > 0 ? { amount: { lt: new Prisma.Decimal(threshold) } } : {}),
    },
    data: { largeExpenseFlag: false },
  });
}

export async function updateBusinessProfile(userId: number, id: number, input: UpdateInput) {
  const profile = await prisma.$transaction(async (tx) => {
    const updated = await updateBusinessProfileInTx(tx, userId, id, input);
    if (input.expectedMonthlyExpenses !== undefined || input.largeExpenseThresholdPercent !== undefined) {
      await recheckLargeExpenseFlags(tx, updated);
    }
    return updated;
  });
  return toDTO(profile);
}

async function updateBusinessProfileInTx(tx: Prisma.TransactionClient, userId: number, id: number, rawInput: UpdateInput) {
  let existing = await findOwned(userId, id, tx);
  // A typed estimate replaces one taken from a month's records; resaving the same amount does not.
  const estimateChanged = rawInput.expectedMonthlyExpenses !== undefined
    && (rawInput.expectedMonthlyExpenses === null || existing.expectedMonthlyExpenses === null
      ? rawInput.expectedMonthlyExpenses !== existing.expectedMonthlyExpenses
      : !existing.expectedMonthlyExpenses.equals(new Prisma.Decimal(rawInput.expectedMonthlyExpenses)));
  const input = estimateChanged ? { ...rawInput, expectedMonthlyExpensesSourceMonth: null } : rawInput;
  const changesFunds = input.availableFunds !== undefined
    && !existing.availableFunds.equals(new Prisma.Decimal(input.availableFunds));

  if (!changesFunds) {
    const profile = await tx.businessProfile.update({ where: { id }, data: input, include: withRecordCount });
    return profile;
  }

  const activeImport = await findActiveCsvImport(tx, id);
  if (activeImport) {
    throw new ApiError(409, "Wait for the active CSV import to finish before updating available funds", {
      code: "AVAILABLE_FUNDS_IMPORT_IN_PROGRESS",
    });
  }

  // The same lock order is used by mixed CSV chunks, preventing an anchor
  // from landing between an expense write and a sales write.
  await lockExpenseDuplicateWriteGate(tx, id);
  await lockSalesDuplicateWriteGate(tx, id);

  existing = await findOwned(userId, id, tx);
  if (existing.availableFunds.equals(new Prisma.Decimal(input.availableFunds!))) {
    const profile = await tx.businessProfile.update({ where: { id }, data: input, include: withRecordCount });
    return profile;
  }
  const importAfterLock = await findActiveCsvImport(tx, id);
  if (importAfterLock) {
    throw new ApiError(409, "Wait for the active CSV import to finish before updating available funds", {
      code: "AVAILABLE_FUNDS_IMPORT_IN_PROGRESS",
    });
  }

  const availableFundsBaselineAt = new Date(Math.max(
    Date.now(),
    existing.availableFundsBaselineAt.getTime() + 1,
  ));
  const timezone = input.timezone ?? existing.timezone;
  const profile = await tx.businessProfile.update({
    where: { id },
    data: {
      ...input,
      availableFundsBaselineAt,
      availableFundsBaselineDate: resolveBusinessToday(timezone, availableFundsBaselineAt),
    },
    include: withRecordCount,
  });
  const classification = {
    includedInAvailableFundsBaseline: true,
    availableFundsDeltaBaselineAt: availableFundsBaselineAt,
  } as const;
  await tx.expenseRecord.updateMany({
    where: { businessProfileId: id, date: profile.availableFundsBaselineDate },
    data: classification,
  });
  await tx.salesReferenceRecord.updateMany({
    where: { businessProfileId: id, date: profile.availableFundsBaselineDate },
    data: classification,
  });
  return profile;
}

function monthKeyToDate(monthKey: string): Date {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(monthKey)) {
    throw new ApiError(400, "completeThroughMonth must be in YYYY-MM format");
  }
  return new Date(`${monthKey}-01T00:00:00.000Z`);
}

export interface CompletenessOptions {
  /** The owner's separate acknowledgement that a month with no expense records had none. */
  noExpensesConfirmed?: boolean;
  /** Undo: the marker this request replaces. Applied only if it is still the saved one. */
  replacing?: string;
  /** Undo: when the restored marker was first confirmed. */
  restoreConfirmedAt?: string;
}

export async function updateExpenseRecordsCompleteness(
  userId: number,
  id: number,
  completeThroughMonth: string | null,
  options: CompletenessOptions = {},
) {
  return prisma.$transaction(async (tx) => {
    const existing = await findOwned(userId, id, tx);
    const month = completeThroughMonth === null ? null : monthKeyToDate(completeThroughMonth);

    if (options.replacing !== undefined) {
      // Undo restores the earlier marker exactly, and never overwrites a later confirmation.
      const replacing = monthKeyToDate(options.replacing);
      if (existing.expenseRecordsCompleteThroughMonth?.getTime() !== replacing.getTime()) {
        throw new ApiError(409, "This month's complete mark has already changed", {
          code: "EXPENSE_RECORDS_MARKER_CHANGED",
        });
      }
      if (month && month >= replacing) {
        throw new ApiError(400, "Undo can only restore an earlier month");
      }
      const profile = await tx.businessProfile.update({
        where: { id },
        data: {
          expenseRecordsCompleteThroughMonth: month,
          expenseRecordsCompleteThroughConfirmedAt: month
            ? (options.restoreConfirmedAt ? new Date(options.restoreConfirmedAt) : new Date())
            : null,
        },
        include: withRecordCount,
      });
      return toDTO(profile);
    }

    if (month) {
      const currentMonth = utcStartOfMonth(resolveBusinessToday(existing.timezone));
      if (month >= currentMonth) {
        throw new ApiError(400, "Only a completed month can be marked as having complete expense records", {
          code: "EXPENSE_RECORDS_MONTH_NOT_COMPLETE",
        });
      }
      if (await findActiveCsvImport(tx, id)) {
        throw new ApiError(409, "Wait for the active CSV import to finish before confirming expense records", {
          code: "EXPENSE_RECORDS_IMPORT_IN_PROGRESS",
        });
      }
      // Same rules as the panel, checked again here so a stale panel cannot skip them.
      const monthEnd = nextMonthStart(month);
      const held = await tx.expenseRecord.count({ where: heldExpenseWhere(id, month, monthEnd) });
      if (held > 0) {
        throw new ApiError(409, "Review this month's held expenses before marking it complete", {
          code: "EXPENSE_RECORDS_MONTH_HAS_HOLDS",
          responseDetails: { held },
        });
      }
      const counted = await tx.expenseRecord.count({
        where: { businessProfileId: id, date: { gte: month, lt: monthEnd }, ...COUNTED_EXPENSE },
      });
      if (counted === 0 && options.noExpensesConfirmed !== true) {
        throw new ApiError(409, "This month has no expense records. Confirm there were none, or add them first", {
          code: "EXPENSE_RECORDS_MONTH_EMPTY",
        });
      }
    }

    const profile = await tx.businessProfile.update({
      where: { id },
      data: {
        expenseRecordsCompleteThroughMonth: month,
        expenseRecordsCompleteThroughConfirmedAt: month ? new Date() : null,
      },
      include: withRecordCount,
    });
    return toDTO(profile);
  });
}

/** What the owner saw before saying "use it": the server refuses if the month has changed since. */
export interface AdoptEstimateInput {
  month: string;
  /** The answer to "Does this include all of <month>'s expenses?". Must be true. */
  includesAllExpenses: true;
  /** The total the owner was shown. */
  expectedAmount: number;
  /** Needed when the month has no expense records, as for marking a month complete. */
  noExpensesConfirmed?: boolean;
}

/**
 * Uses one finished month's confirmed expenses as the monthly estimate.
 * Never sets the "complete through" marker: this is about the named month only.
 */
export async function adoptEstimateFromMonth(userId: number, id: number, input: AdoptEstimateInput) {
  return prisma.$transaction(async (tx) => {
    const existing = await findOwned(userId, id, tx);
    const month = monthKeyToDate(input.month);
    if (month >= utcStartOfMonth(resolveBusinessToday(existing.timezone))) {
      throw new ApiError(400, "Only a finished month can become your estimate", { code: "ESTIMATE_MONTH_NOT_FINISHED" });
    }
    if (await findActiveCsvImport(tx, id)) {
      throw new ApiError(409, "Wait for the active CSV import to finish first", { code: "ESTIMATE_IMPORT_IN_PROGRESS" });
    }
    const facts = await monthExpenseFacts(id, month, tx);
    if (facts.heldCount > 0) {
      throw new ApiError(409, "Settle this month's held expenses first", {
        code: "ESTIMATE_MONTH_HAS_HOLDS",
        responseDetails: { held: facts.heldCount },
      });
    }
    if (facts.recordCount === 0 && input.noExpensesConfirmed !== true) {
      throw new ApiError(409, "This month has no expense records. Confirm there were none first", {
        code: "ESTIMATE_MONTH_EMPTY",
      });
    }
    if (!new Prisma.Decimal(facts.amount).equals(new Prisma.Decimal(input.expectedAmount))) {
      throw new ApiError(409, "This month's expenses changed. Check the new total", {
        code: "ESTIMATE_MONTH_CHANGED",
        responseDetails: { amount: facts.amount },
      });
    }
    const profile = await tx.businessProfile.update({
      where: { id },
      data: { expectedMonthlyExpenses: new Prisma.Decimal(facts.amount), expectedMonthlyExpensesSourceMonth: month },
      include: withRecordCount,
    });
    await recheckLargeExpenseFlags(tx, profile);
    return toDTO(profile);
  });
}

/** Undo: puts back the estimate an adoption replaced, only if that adoption is still the saved one. */
export async function restoreEstimate(
  userId: number,
  id: number,
  input: { replacingSourceMonth: string; amount: number | null; sourceMonth: string | null },
) {
  return prisma.$transaction(async (tx) => {
    const existing = await findOwned(userId, id, tx);
    if (existing.expectedMonthlyExpensesSourceMonth?.getTime() !== monthKeyToDate(input.replacingSourceMonth).getTime()) {
      throw new ApiError(409, "Your estimate has already changed", { code: "ESTIMATE_CHANGED" });
    }
    const profile = await tx.businessProfile.update({
      where: { id },
      data: {
        expectedMonthlyExpenses: input.amount === null ? null : new Prisma.Decimal(input.amount),
        expectedMonthlyExpensesSourceMonth: input.sourceMonth === null ? null : monthKeyToDate(input.sourceMonth),
      },
      include: withRecordCount,
    });
    await recheckLargeExpenseFlags(tx, profile);
    return toDTO(profile);
  });
}

export async function updateBusinessLogo(
  userId: number,
  id: number,
  buffer: Buffer,
  mimetype: string,
  originalname: string,
) {
  const validatedImage = await validatePublicImageUpload(buffer, mimetype);
  const result = await prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<Array<{ status: AccountStatus }>>(Prisma.sql`
      SELECT "User_Status" AS status
      FROM "User"
      WHERE "User_ID" = ${userId}
      FOR UPDATE
    `);
    const owner = rows[0];
    if (!owner) throw new ApiError(404, "Business profile not found");
    if (owner.status !== AccountStatus.ACTIVE) {
      throw new ApiError(403, "This account is not active.", { code: "ACCOUNT_NOT_ACTIVE" });
    }

    const existing = await findOwned(userId, id, tx);
    const logoUrl = await uploadBusinessLogo(id, buffer, mimetype, originalname, validatedImage);
    const profile = await tx.businessProfile.update({ where: { id }, data: { logoUrl }, include: withRecordCount });
    return { profile, previousUrl: existing.logoUrl, logoUrl };
  }, { timeout: PUBLIC_IMAGE_UPLOAD_TRANSACTION_TIMEOUT_MS });

  const previousPath = result.previousUrl ? publicImagePathFromUrl(result.previousUrl) : null;
  const currentPath = publicImagePathFromUrl(result.logoUrl);
  if (result.previousUrl && previousPath && previousPath !== currentPath) {
    await deletePublicImageUrl(result.previousUrl);
  }
  // Keep whatever a later upload has since committed, too.
  const latest = await prisma.businessProfile.findUnique({ where: { id }, select: { logoUrl: true } });
  await deleteSupersededPublicImages(`businesses/${id}`, [
    currentPath,
    latest?.logoUrl ? publicImagePathFromUrl(latest.logoUrl) : null,
  ]);
  const { profile } = result;
  return toDTO(profile);
}
