import { effectiveCostType, needsCategory } from "../lib/expenseCostBehavior";
import { Prisma } from "@prisma/client";
import type { ExpenseCostBehavior, ExpenseRecord, ExpenseRecordSource, ReceiptScanItem } from "@prisma/client";
import { prisma } from "../config/prisma";
import { logRecordCreated, logRecordUpdated, logRecordsDeleted } from "./activity.service";
import { ApiError } from "../middleware/error.middleware";
import { assertNotFutureDate } from "../lib/transactionDate";
import { requireOwnedBusinessProfile } from "../lib/ownership";
import { DEFAULT_RECORD_SORT, recordCursorWhere, recordOrderBy, type RecordCursor, type RecordSort } from "../lib/recordSort";
import { expenseDuplicateKeysOf, sameExpenseDuplicateIdentity } from "../lib/expenseDuplicateIdentity";
import { lockDuplicateKey, lockExpenseDuplicateWriteGate } from "../lib/recordLock";
import { MANUAL_RECORD_CREATE_TRANSACTION_OPTIONS, findManualRecordReplay, manualRecordBaselineInstant, manualRecordRequestIdentity, persistManualRecordRequest } from "../lib/manualRecordCreate";
import { createNotification, NOTIFICATION_TYPES } from "./notification.service";
import { evaluateBudgetAlerts } from "./budgetAlerts.service";
import { signedReceiptImageUrl, signedCsvFileUrl } from "./storage.service";
import { logger } from "../config/logger";
import { enqueueExpenseAnalyses, enqueueExpenseAnalysis } from "./anomalyDetection/job.service";
import { enqueueCsvSourcePurgesIfOrphaned } from "./csvSourcePurge.service";
import { enqueueReceiptPurgeIfOrphaned } from "./receiptPurge.service";
import { lockReceiptCaptureBatchForMutation } from "./receiptCaptureBatch.service";
import {
  loadAvailableFundsBaseline,
  resolveAvailableFundsClassification,
  type AvailableFundsBaselineInput,
} from "./availableFundsBaseline.service";

interface CreateInput extends AvailableFundsBaselineInput {
  idempotencyKey?: string;
  businessProfileId: number;
  categoryId: number;
  date: string;
  description: string;
  vendor?: string;
  amount: number;
  source?: ExpenseRecordSource;
  receiptScanId?: number;
  importBatchId?: number;
  /**
   * This record's share of a receipt's tax, service charge or discount —
   * part of `amount`, not on top of it. Signed. See schema header note 13.
   */
  allocatedCharges?: number;
}

interface UpdateInput extends AvailableFundsBaselineInput {
  costBehaviorSnapshot?: "FIXED" | "VARIABLE" | "UNCLASSIFIED";
  categoryId?: number;
  date?: string;
  description?: string;
  vendor?: string | null;
  amount?: number;
  reviewStatus?: "Reviewed" | "Needs Review";
  duplicateStatus?: "Not a Duplicate" | "Flagged";
  /** Only `false` is accepted: the owner dismissing large-expense advice. */
  largeExpenseFlag?: false;
}

export interface SearchFilters {
  businessProfileId: number;
  categoryId?: number;
  costBehavior?: ExpenseCostBehavior;
  categoryIds?: number[];
  fallbackCostIds?: number[];
  dateFrom?: string;
  dateTo?: string;
  keyword?: string;
  source?: ExpenseRecordSource;
  importBatchId?: number;
  take?: number;
  /** Defaults to DEFAULT_RECORD_SORT, i.e. today's [date desc, id desc]. */
  sort?: RecordSort;
  cursor?: RecordCursor;
}

function toDTO(record: ExpenseRecord) {
  return {
    id: record.id,
    type: "expense" as const,
    businessProfileId: record.businessProfileId,
    categoryId: record.categoryId,
    costBehaviorSnapshot: record.costBehaviorSnapshot,
    receiptScanId: record.receiptScanId,
    importBatchId: record.importBatchId,
    duplicateOfRecordId: record.duplicateOfRecordId,
    date: record.date,
    description: record.description,
    vendor: record.vendor,
    amount: Number(record.amount),
    allocatedCharges: record.allocatedCharges === null ? null : Number(record.allocatedCharges),
    source: record.source,
    reviewStatus: record.reviewStatus,
    duplicateStatus: record.duplicateStatus,
    largeExpenseFlag: record.largeExpenseFlag,
    includedInAvailableFundsBaseline: record.includedInAvailableFundsBaseline,
    availableFundsDeltaBaselineAt: record.availableFundsDeltaBaselineAt,
    createdAt: record.createdAt,
  };
}

async function queueAnalysis(businessProfileId: number, expenseRecordId: number) {
  await enqueueExpenseAnalysis(businessProfileId, expenseRecordId);
}

function canonicalExpenseCandidate(records: ExpenseRecord[]): ExpenseRecord | undefined {
  return records.find((record) =>
    record.duplicateStatus === "Not a Duplicate" && record.duplicateOfRecordId === null)
    ?? records.find((record) => record.duplicateStatus === "Not a Duplicate")
    ?? records.find((record) => record.duplicateOfRecordId === null)
    ?? records[0];
}

function canonicalExpenseRank(record: Pick<ExpenseRecord, "duplicateStatus" | "duplicateOfRecordId">): number {
  if (record.duplicateStatus === "Not a Duplicate" && record.duplicateOfRecordId === null) return 0;
  if (record.duplicateStatus === "Not a Duplicate") return 1;
  if (record.duplicateOfRecordId === null) return 2;
  return 3;
}

/**
 * Runs one post-commit side effect of a create or update and swallows its
 * failure, so a notification that cannot be written never skips the analysis
 * enqueue after it, and a failed tail never turns a committed record into a 500.
 * Only identifiers reach the log; the description, vendor and amount do not.
 */
async function runSideEffect(
  effect: "notification" | "analysis",
  ids: { businessProfileId: number; expenseRecordId: number; receiptScanId: number | null },
  run: () => Promise<void>,
): Promise<void> {
  try {
    await run();
  } catch {
    logger.error(
      {
        ...ids,
        effect,
        failureKind: effect === "notification" ? "notification-write-failed" : "analysis-enqueue-failed",
        code: "EXPENSE_RECORD_SIDE_EFFECT_FAILED",
      },
      "expense record side effect failed",
    );
  }
}

async function findDuplicate(
  businessProfileId: number,
  date: Date,
  amount: Prisma.Decimal,
  description: string,
  vendor?: string | null,
  excludeIds?: number | number[],
  // Defaults to the shared client, so every existing caller is unchanged. A
  // caller inside an interactive transaction must pass its own client, or the
  // records it has already written in that transaction would be invisible here
  // and a real duplicate would be recorded as "Not a Duplicate".
  db: BulkDbClient = prisma,
  // Category splits of one receipt share its date and vendor, so two equal
  // splits would otherwise flag each other. Records from the same scan are
  // never duplicates of one another.
  excludeReceiptScanId?: number,
) {
  const candidates = await db.expenseRecord.findMany({
    where: {
      businessProfileId,
      date,
      amount,
      ...(excludeIds
        ? { id: { notIn: Array.isArray(excludeIds) ? excludeIds : [excludeIds] } }
        : {}),
      ...(excludeReceiptScanId
        ? { OR: [{ receiptScanId: null }, { receiptScanId: { not: excludeReceiptScanId } }] }
        : {}),
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  const matches = candidates.filter((candidate) => sameExpenseDuplicateIdentity(
    { date, amount, description, vendor },
    candidate,
  ));
  return canonicalExpenseCandidate(matches);
}

async function ensureExpenseDuplicateRoot(
  db: BulkDbClient,
  businessProfileId: number,
  candidate: ExpenseRecord | undefined,
): Promise<ExpenseRecord | undefined> {
  if (!candidate) return undefined;
  if (candidate.duplicateStatus === "Not a Duplicate" && candidate.duplicateOfRecordId === null) {
    return candidate;
  }
  await db.expenseRecord.updateMany({
    where: { id: candidate.id, businessProfileId },
    data: { duplicateStatus: "Not a Duplicate", duplicateOfRecordId: null },
  });
  return { ...candidate, duplicateStatus: "Not a Duplicate", duplicateOfRecordId: null };
}

async function ensureValidExpenseDuplicateTarget(
  db: BulkDbClient,
  businessProfileId: number,
  candidate: ExpenseRecord | undefined,
): Promise<ExpenseRecord | undefined> {
  if (!candidate) return undefined;
  const validRoot = candidate.duplicateStatus === "Not a Duplicate" && candidate.duplicateOfRecordId === null;
  const validFollower = candidate.duplicateStatus === "Flagged" && candidate.duplicateOfRecordId !== null;
  return validRoot || validFollower
    ? candidate
    : ensureExpenseDuplicateRoot(db, businessProfileId, candidate);
}

async function expenseDescendantIds(
  tx: Prisma.TransactionClient,
  businessProfileId: number,
  rootIds: number[],
): Promise<Set<number>> {
  if (rootIds.length === 0) return new Set();
  const descendants = await tx.$queryRaw<Array<{ id: number }>>`
    WITH RECURSIVE descendants(id) AS (
      SELECT "ExpenseRecord_ID"
      FROM "ExpenseRecord"
      WHERE "BusinessProfile_ID" = ${businessProfileId}
        AND "ExpenseRecord_ID" IN (${Prisma.join(rootIds)})
      UNION
      SELECT child."ExpenseRecord_ID"
      FROM "ExpenseRecord" child
      JOIN descendants parent ON child."DuplicateOf_RecordID" = parent.id
      WHERE child."BusinessProfile_ID" = ${businessProfileId}
    )
    SELECT id FROM descendants
  `;
  return new Set([...rootIds, ...descendants.map((record) => record.id)]);
}

/*
 * Expense matches are not equivalence classes: A can match B by vendor and B
 * can match C by description while A does not match C. Duplicate links may
 * therefore form an acyclic chain. Each edge must be a direct match between
 * different receipts, and the chain must end at an unflagged record. Repairs
 * touch only followers of the changed edge so unrelated valid links remain.
 */
async function repairExpenseFollowers(
  tx: Prisma.TransactionClient,
  businessProfileId: number,
  followers: ExpenseRecord[],
): Promise<void> {
  for (const stale of followers) {
    const follower = await tx.expenseRecord.findFirst({
      where: { id: stale.id, businessProfileId },
    });
    if (!follower) continue;
    if (follower.duplicateStatus === "Not a Duplicate") {
      if (follower.duplicateOfRecordId !== null) {
        await tx.expenseRecord.update({
          where: { id: follower.id },
          data: { duplicateOfRecordId: null },
        });
      }
      continue;
    }

    const excludedIds = await expenseDescendantIds(tx, businessProfileId, [follower.id]);
    if (follower.duplicateOfRecordId !== null && !excludedIds.has(follower.duplicateOfRecordId)) {
      const currentTarget = await tx.expenseRecord.findFirst({
        where: { id: follower.duplicateOfRecordId, businessProfileId },
      });
      if (
        currentTarget
        && sameExpenseDuplicateIdentity(follower, currentTarget)
        && (follower.receiptScanId === null || follower.receiptScanId !== currentTarget.receiptScanId)
      ) {
        continue;
      }
    }

    const candidates = await tx.expenseRecord.findMany({
      where: {
        businessProfileId,
        id: { notIn: [...excludedIds] },
        date: follower.date,
        amount: follower.amount,
        duplicateStatus: "Not a Duplicate",
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    const directRoots = candidates.filter((candidate) =>
      sameExpenseDuplicateIdentity(follower, candidate)
      && (follower.receiptScanId === null || follower.receiptScanId !== candidate.receiptScanId));
    const root = directRoots.find((candidate) => candidate.duplicateOfRecordId === null)
      ?? directRoots[0];
    if (root) {
      await ensureExpenseDuplicateRoot(tx, businessProfileId, root);
      await tx.expenseRecord.update({
        where: { id: follower.id },
        data: { duplicateStatus: "Flagged", duplicateOfRecordId: root.id },
      });
    } else {
      await ensureExpenseDuplicateRoot(tx, businessProfileId, follower);
    }
  }
}

// ============================================================
// The two flagging rules, extracted so there is one copy of each
// ============================================================
// CSV import can't afford findDuplicate-per-row or a profile fetch per row
// (see bulkCreateExpenseRecords), so it re-implements both decisions against
// an in-memory index. These helpers exist so that "re-implements" means
// "calls the same function", not "has a second copy of the arithmetic that
// can quietly disagree with this one".

export function largeExpenseThresholdFor(profile: {
  /** Null when the owner is not sure yet: no threshold, so nothing is flagged. */
  expectedMonthlyExpenses: Prisma.Decimal | number | null;
  largeExpenseThresholdPercent: Prisma.Decimal | number;
}): number {
  return Number(profile.expectedMonthlyExpenses) * (Number(profile.largeExpenseThresholdPercent) / 100);
}

/** Large-expense advice. No estimate means no threshold, so nothing is large. */
export function isLargeExpense(amount: Prisma.Decimal | number, threshold: number): boolean {
  return threshold > 0 && Number(amount) >= threshold;
}

/** Description-only identity retained for sales records, whose rule has not changed. */
export function duplicateKeyOf(date: Date, amount: Prisma.Decimal | number, description: string): string {
  return [
    date.toISOString().slice(0, 10),
    Number(amount).toFixed(2),
    description.toLowerCase(),
  ].join("|");
}

async function verifyCategoryBelongsToProfile(categoryId: number, businessProfileId: number, db: BulkDbClient = prisma) {
  const category = await db.expenseCategory.findFirst({ where: { id: categoryId, businessProfileId } });
  if (!category) {
    throw new ApiError(400, "Category does not belong to this business profile");
  }
  return category;
}

/**
 * The typed-in single expense create.
 *
 * THE DUPLICATE CHECK AND THE INSERT ARE ONE UNIT NOW. They used to be two
 * bare awaits on the shared client with nothing between them, so a double-tap
 * on Add Expense — one owner, one finger, two requests — had both requests
 * read "no duplicate" before either had written. Two identical records went
 * into the books and the duplicate detector flagged neither, which is the one
 * outcome it exists to prevent. See lib/recordLock.ts for why a transaction on
 * its own is not enough and what the advisory lock adds.
 *
 * The notifications and the queued analysis stay OUTSIDE the transaction, via
 * `runSideEffects` — a notification that fails to send must never roll back a
 * record the owner has already been told was saved, and the analysis job
 * carries a foreign key to a row that is not committed yet. `runSideEffects`
 * never throws: each effect is isolated, so the response is the committed
 * record whatever happened to the tail.
 */
export async function createExpenseRecord(userId: number, input: CreateInput) {
  const identity = input.idempotencyKey === undefined ? null : manualRecordRequestIdentity(
    userId,
    input.businessProfileId,
    "EXPENSE",
    input.idempotencyKey,
    [
      input.businessProfileId,
      input.categoryId,
      input.date,
      input.description,
      input.vendor ?? null,
      new Prisma.Decimal(input.amount).toString(),
      input.source ?? "MANUAL_ENTRY",
      input.receiptScanId ?? null,
      input.importBatchId ?? null,
      input.allocatedCharges === undefined ? null : new Prisma.Decimal(input.allocatedCharges).toString(),
      input.includedInAvailableFundsBaseline ?? null,
      manualRecordBaselineInstant(input.availableFundsBaselineAt),
    ],
  );
  const { record, runSideEffects } = await prisma.$transaction(async (tx) => {
    if (identity) {
      await requireOwnedBusinessProfile(userId, input.businessProfileId, tx);
      await lockExpenseDuplicateWriteGate(tx, input.businessProfileId);
      const replay = await findManualRecordReplay(tx, identity);
      if (replay?.kind === "EXPENSE") return { record: toDTO(replay.record), runSideEffects: null };
    }
    const created = await createExpenseRecordWithin(userId, input, tx, {
      serializeDuplicateCheck: true,
      ...(identity ? { recordGateHeld: true } : {}),
    });
    if (identity) await persistManualRecordRequest(tx, identity, created.record.id);
    return created;
  }, MANUAL_RECORD_CREATE_TRANSACTION_OPTIONS);
  if (runSideEffects) await runSideEffects();
  return record;
}

const budgetAlertOptIn = { budgetAlertPreference: { select: { businessProfileId: true } } } as const;

/**
 * The single-record create, with its non-transactional tail handed back to the
 * caller instead of run inline.
 *
 * WHY THIS SHAPE. Receipt confirmation writes a whole set of records and then
 * flips the scan to Confirmed; those writes have to commit or roll back as one
 * unit, or a failure mid-loop leaves records booked against a scan still
 * Pending and the owner books them a second time on the retry. That needs a
 * transaction client threaded down to the insert — the same threading
 * `bulkCreateExpenseRecords` already accepts for the CSV import.
 *
 * But two of the things createExpenseRecord does must NOT be inside that
 * transaction: the notifications are the owner's record of an event that has
 * happened (rolling one back is fine, but failing to send one must never undo
 * the books), and the queued analysis job carries a foreign key to a record
 * that is not committed yet, which would fail every time. So they are returned
 * as `runSideEffects` for the caller to run AFTER its commit.
 *
 * `createExpenseRecord` above runs them immediately, which is exactly the
 * previous behaviour for every other caller.
 *
 * Every caller takes the profile-wide expense gate so a balance reset cannot
 * interleave with classification. `serializeDuplicateCheck` adds the narrower
 * identity lock needed only by independent single-record creates.
 */
export async function createExpenseRecordWithin(
  userId: number,
  input: CreateInput,
  db: BulkDbClient,
  options: { serializeDuplicateCheck?: boolean; recordGateHeld?: boolean } = {},
) {
  // Keep every query on the caller's transaction connection. Using the shared
  // client here can deadlock a small pool when several interactive creates
  // are already holding all available connections.
  await requireOwnedBusinessProfile(userId, input.businessProfileId, db);
  const category = await verifyCategoryBelongsToProfile(input.categoryId, input.businessProfileId, db);

  const date = new Date(input.date);
  const amount = new Prisma.Decimal(input.amount);

  if (!options.recordGateHeld) {
    await lockExpenseDuplicateWriteGate(db, input.businessProfileId);
  }
  const profile = await db.businessProfile.findFirst({
    where: { id: input.businessProfileId, userId },
    include: { budgetAlertPreference: input.receiptScanId ? false : budgetAlertOptIn.budgetAlertPreference },
  });
  if (!profile) throw new ApiError(404, "Business profile not found");
  // Every create path (form, Quick add, receipt confirmation) comes through here.
  assertNotFutureDate(input.date, profile.timezone);
  if (options.serializeDuplicateCheck) {
    await lockDuplicateKey(db, input.businessProfileId, `expense:${duplicateKeyOf(date, amount, input.description)}`);
  }
  const classification = resolveAvailableFundsClassification(
    profile,
    date,
    input,
  );

  let duplicate = await findDuplicate(
    input.businessProfileId,
    date,
    amount,
    input.description,
    input.vendor,
    undefined,
    db,
    input.receiptScanId,
  );
  duplicate = await ensureValidExpenseDuplicateTarget(db, input.businessProfileId, duplicate);
  const largeExpenseFlag = isLargeExpense(input.amount, largeExpenseThresholdFor(profile));

  const record = await db.expenseRecord.create({
    data: {
      businessProfileId: input.businessProfileId,
      categoryId: input.categoryId,
      date,
      description: input.description,
      vendor: input.vendor,
      amount,
      allocatedCharges:
        input.allocatedCharges === undefined ? undefined : new Prisma.Decimal(input.allocatedCharges),
      source: input.source ?? "MANUAL_ENTRY",
      receiptScanId: input.receiptScanId,
      importBatchId: input.importBatchId,
      largeExpenseFlag,
      // Size is advice, not a hold: a large expense still counts.
      reviewStatus: "Reviewed",
      duplicateStatus: duplicate ? "Flagged" : "Not a Duplicate",
      duplicateOfRecordId: duplicate?.id,
      ...classification,
    },
  });
  await logRecordCreated(db, "EXPENSE", record);

  const ids = { businessProfileId: record.businessProfileId, expenseRecordId: record.id, receiptScanId: record.receiptScanId };
  const runSideEffects = async () => {
    if (!duplicate && needsCategory(category.name)) {
      await runSideEffect("notification", ids, () =>
        createNotification(userId, input.businessProfileId, NOTIFICATION_TYPES.NEEDS_CATEGORY,
          `Choose a category for "${input.description}" to include it in your break-even estimate.`, record.id));
    }
    if (duplicate) {
      await runSideEffect("notification", ids, () =>
        createNotification(
          userId,
          input.businessProfileId,
          NOTIFICATION_TYPES.POSSIBLE_DUPLICATE,
          `Possible duplicate: "${input.description}" (PHP ${input.amount}) on ${input.date}`,
          record.id,
        ));
    }
    if (largeExpenseFlag) {
      await runSideEffect("notification", ids, () =>
        createNotification(
          userId,
          input.businessProfileId,
          NOTIFICATION_TYPES.LARGE_EXPENSE_FLAG,
          `Large expense flagged: "${input.description}" (PHP ${input.amount}) on ${input.date}`,
          record.id,
        ));
    }

    await runSideEffect("analysis", ids, () => queueAnalysis(record.businessProfileId, record.id));
    if (!input.receiptScanId && profile.budgetAlertPreference) {
      await evaluateBudgetAlerts(userId, input.businessProfileId);
    }
  };

  return { record: toDTO(record), runSideEffects };
}

export interface BulkExpenseRow extends AvailableFundsBaselineInput {
  categoryId: number;
  /** YYYY-MM-DD. */
  date: string;
  description: string;
  amount: number;
  vendor?: string;
  /** The owner said on the import review that this row is not a duplicate. */
  notDuplicate?: boolean;
}

/**
 * Either the shared client or a transaction handed down by the CSV import's
 * chunked path, so a whole chunk (records + duplicate links + the batch's
 * resume checkpoint) commits or rolls back as one unit — the checkpoint must
 * never claim rows that did not land, or a retry would re-insert them.
 */
export type BulkDbClient = Prisma.TransactionClient | typeof prisma;

/**
 * Creates a whole CSV batch in a fixed number of queries instead of a
 * per-row handful.
 *
 * createExpenseRecord is right for one record and wrong for a hundred: it
 * re-fetches the business profile, re-verifies the category, and runs its own
 * findDuplicate SELECT every time it is called. Looping it over a 35-row file
 * measured at ~57 seconds against the hosted database — roughly 175 round
 * trips at ~300ms each — and it scales linearly, so a 200-row import would
 * have sat behind a spinner for five minutes and very likely tripped a
 * gateway timeout before it finished.
 *
 * This does the same work in four queries regardless of row count: one SELECT
 * for the existing records a row could possibly duplicate, one createMany,
 * one optional transaction to link within-batch duplicates, one createMany for
 * the notifications. The profile and the categories are resolved once by the
 * caller, which is also the only caller — everything here assumes the rows
 * have already been validated and their categories already belong to this
 * profile.
 *
 * A welcome side effect: the insert is now atomic. The old loop committed
 * every row before the one that threw, so a failure halfway through left a
 * half-imported batch behind and returned a 500 describing none of it.
 */
export async function bulkCreateExpenseRecords(
  userId: number,
  profile: { id: number; expectedMonthlyExpenses: Prisma.Decimal | null; largeExpenseThresholdPercent: Prisma.Decimal },
  importBatchId: number,
  rows: BulkExpenseRow[],
  db: BulkDbClient = prisma,
): Promise<ReturnType<typeof toDTO>[]> {
  if (rows.length === 0) return [];
  if (db === prisma) {
    await requireOwnedBusinessProfile(userId, profile.id);
    const saved = await prisma.$transaction((tx) =>
      bulkCreateExpenseRecords(userId, profile, importBatchId, rows, tx));
    await evaluateBudgetAlerts(userId, profile.id);
    return saved;
  }

  const businessProfileId = profile.id;
  const threshold = largeExpenseThresholdFor(profile);

  // Hold the shared receipt/manual/CSV gate from the candidate read through the insert.
  await lockExpenseDuplicateWriteGate(db, businessProfileId);
  const baseline = await loadAvailableFundsBaseline(db, businessProfileId);

  // Only records sharing a date with some row in the file can possibly be a
  // duplicate of one, so the candidate set is bounded by the file's date range
  // rather than by the business's whole history.
  const dates = [...new Set(rows.map((r) => r.date))].map((d) => new Date(d));
  const candidates = await db.expenseRecord.findMany({
    where: { businessProfileId, date: { in: dates } },
    // findDuplicate takes the OLDEST match; id breaks createdAt ties, which a
    // previous bulk import can now produce since its rows share a timestamp.
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: {
      id: true,
      date: true,
      amount: true,
      description: true,
      vendor: true,
      duplicateStatus: true,
      duplicateOfRecordId: true,
    },
  });

  const existingByKey = new Map<string, (typeof candidates)[number]>();
  const candidateRankById = new Map<number, number>();
  for (const [rank, candidate] of candidates.entries()) {
    candidateRankById.set(candidate.id, rank);
    for (const key of expenseDuplicateKeysOf(candidate)) {
      const current = existingByKey.get(key);
      if (!current || canonicalExpenseRank(candidate) < canonicalExpenseRank(current)) {
        existingByKey.set(key, candidate);
      }
    }
  }

  // A row can also duplicate an earlier row of the SAME file, which the old
  // loop caught for free because each insert was visible to the next one's
  // SELECT. Here the earlier row has no id until after the createMany, so the
  // link is recorded by row index and resolved below.
  const firstIndexByKey = new Map<string, number>();
  const duplicatesEarlierRow = new Map<number, number>();
  const repairedCandidateIds = new Set<number>();
  const data: Prisma.ExpenseRecordCreateManyInput[] = [];

  for (const [i, row] of rows.entries()) {
    const date = new Date(row.date);
    const amount = new Prisma.Decimal(row.amount);
    const classification = resolveAvailableFundsClassification(baseline, date, row);
    const keys = expenseDuplicateKeysOf({ date, amount, description: row.description, vendor: row.vendor });
    const existing = keys
      .flatMap((key) => existingByKey.get(key) ?? [])
      .sort((left, right) =>
        canonicalExpenseRank(left) - canonicalExpenseRank(right)
        || candidateRankById.get(left.id)! - candidateRankById.get(right.id)!)[0];
    if (existing) {
      const validRoot = existing.duplicateStatus === "Not a Duplicate" && existing.duplicateOfRecordId === null;
      const validFollower = existing.duplicateStatus === "Flagged" && existing.duplicateOfRecordId !== null;
      if (!validRoot && !validFollower) {
        existing.duplicateStatus = "Not a Duplicate";
        existing.duplicateOfRecordId = null;
        repairedCandidateIds.add(existing.id);
      }
    }
    const existingId = row.notDuplicate ? undefined : existing?.id;
    const earlierIndex = row.notDuplicate ? undefined : keys
      .flatMap((key) => firstIndexByKey.get(key) ?? [])
      .sort((left, right) => left - right)[0];
    if (existingId === undefined && earlierIndex !== undefined) {
      duplicatesEarlierRow.set(i, earlierIndex!);
    }
    for (const key of keys) {
      if (!firstIndexByKey.has(key)) firstIndexByKey.set(key, i);
    }

    const largeExpenseFlag = isLargeExpense(row.amount, threshold);
    data.push({
      businessProfileId,
      categoryId: row.categoryId,
      date,
      description: row.description,
      vendor: row.vendor,
      amount,
      source: "CSV_UPLOAD" as const,
      importBatchId,
      largeExpenseFlag,
      // Size is advice, not a hold: a large expense still counts.
      reviewStatus: "Reviewed",
      duplicateStatus: existingId !== undefined || earlierIndex !== undefined ? "Flagged" : "Not a Duplicate",
      duplicateOfRecordId: existingId ?? null,
      ...classification,
    });
  }

  if (repairedCandidateIds.size > 0) {
    await db.expenseRecord.updateMany({
      where: { id: { in: [...repairedCandidateIds] }, businessProfileId },
      data: { duplicateStatus: "Not a Duplicate", duplicateOfRecordId: null },
    });
  }

  // Postgres returns INSERT ... RETURNING rows in insertion order, so
  // created[i] is data[i]. The length check is cheap insurance on an
  // assumption the index-based links below depend on completely.
  const created = await db.expenseRecord.createManyAndReturn({ data });
  if (created.length !== rows.length) {
    throw new ApiError(500, "Import did not create the expected number of records");
  }

  if (duplicatesEarlierRow.size > 0) {
    /*
     * Grouped by TARGET, so this is one UPDATE per distinct original rather
     * than one per duplicate row.
     *
     * It used to be a statement each, which was fine at a 5,000-row cap and
     * became the only superlinear path in the import once that cap rose: a file
     * whose rows all repeat one another turns every row after the first into a
     * separate UPDATE in a single transaction. Measured at 30,000 such rows
     * that was 18s against a local database, versus ~5s for the same file
     * without the repetition — and it collapses to a handful of statements
     * here, because all those rows point at the same original.
     */
    const rowsByTarget = new Map<number, number[]>();
    for (const [rowIndex, earlierIndex] of duplicatesEarlierRow) {
      const targetId = created[earlierIndex]!.id;
      created[rowIndex]!.duplicateOfRecordId = targetId;
      const bucket = rowsByTarget.get(targetId);
      if (bucket) bucket.push(created[rowIndex]!.id);
      else rowsByTarget.set(targetId, [created[rowIndex]!.id]);
    }

    if (db === prisma) {
      await prisma.$transaction(
        [...rowsByTarget].map(([targetId, ids]) =>
          prisma.expenseRecord.updateMany({
            where: { id: { in: ids } },
            data: { duplicateOfRecordId: targetId },
          }),
        ),
      );
    } else {
      // Already inside the caller's transaction — a nested $transaction is
      // not a thing, and the outer one is what makes these atomic anyway.
      for (const [targetId, ids] of rowsByTarget) {
        await db.expenseRecord.updateMany({
          where: { id: { in: ids } },
          data: { duplicateOfRecordId: targetId },
        });
      }
    }
  }

  /*
   * NO PER-RECORD NOTIFICATIONS. This path is only ever reached by a CSV
   * import, and confirmImport already raises ONE notification summarising the
   * whole batch — how many rows were skipped, flagged as duplicates, and
   * flagged as large.
   *
   * A notification each was tolerable at a 5,000-row cap and is actively
   * harmful above it: a measured 30,000-row import produced 33,355 of them, on
   * top of the summary, which does not inform an owner of anything — it buries
   * every other notification they have and makes the bell useless for the one
   * job it exists to do.
   *
   * Nothing becomes unreachable. Every flagged row still carries its
   * duplicateStatus and largeExpenseFlag (a duplicate also gets reviewStatus
   * "Needs Review"), and still appears in the review queue — which is the screen built
   * for working through exactly this, and which handles thousands of rows in a
   * way a notification list never could. The single-record paths
   * (createExpenseRecord / updateExpenseRecord) keep their notifications,
   * because there one record IS the whole event.
   */
  /*
   * Skipped when running inside a caller's transaction: the analysis jobs
   * carry a foreign key to records that are not committed yet, so writing
   * them through the shared client here would hit an FK violation every
   * time. The CSV chunk loop enqueues the same ids itself, AFTER its
   * transaction commits — and the hourly reconcile in
   * enqueueDailyProfileAnalyses backstops the narrow crash window between
   * that commit and the enqueue.
   */
  if (db === prisma) {
    await enqueueExpenseAnalyses(businessProfileId, created.map((record) => record.id)).catch((error) => {
      logger.error({ err: error, importBatchId }, "failed to enqueue imported expense analysis");
    });
  }

  return created.map(toDTO);
}

/**
 * One record, with everything known about where it came from.
 *
 * WHY THE EXTRA QUERIES: a record created by a receipt scan is a summary of
 * something more detailed — "Inventory PHP 1,850" was really buns, patties
 * and a tray of eggs, read off a photo, sitting alongside an Equipment record
 * from the same receipt. Opening it to edit and seeing only the summary gives
 * the owner no way to check the figure against reality, or even to remember
 * what the purchase was. The detail already exists in the database; it simply
 * was never sent.
 *
 * The provenance is deliberately assembled here rather than left to the
 * client to stitch together from three endpoints, because "what is this
 * record" is one question.
 */
export async function getExpenseRecord(userId: number, id: number) {
  const record = await prisma.expenseRecord.findFirst({
    where: { id, businessProfile: { userId } },
    include: {
      receiptItems: {
        orderBy: { lineNumber: "asc" },
        include: { category: { select: { id: true, name: true } } },
      },
      receiptScan: {
        select: {
          id: true,
          imageFile: true,
          evidenceDeletionRequestedAt: true,
          extractedVendor: true,
          createdAt: true,
        },
      },
      importBatch: {
        select: { id: true, title: true, uploadDate: true, fileReference: true, status: true },
      },
    },
  });
  if (!record) {
    throw new ApiError(404, "Expense record not found");
  }

  return { ...toDTO(record), origin: await buildOrigin(record) };
}

type RecordWithOrigin = ExpenseRecord & {
  receiptItems: (ReceiptScanItem & { category: { id: number; name: string } | null })[];
  receiptScan: {
    id: number;
    imageFile: string | null;
    evidenceDeletionRequestedAt: Date | null;
    extractedVendor: string | null;
    createdAt: Date;
  } | null;
  importBatch: {
    id: number;
    title: string;
    uploadDate: Date;
    fileReference: string | null;
    status: string;
  } | null;
};

async function buildOrigin(record: RecordWithOrigin) {
  if (record.receiptScan) {
    /*
     * The other records this same receipt produced. A receipt covering
     * inventory and equipment becomes two records, and each one is only half
     * the story — without this, an owner looking at the Inventory record has
     * no way to see that the PHP 2,400 drinks chiller they remember buying is
     * filed separately rather than missing.
     */
    const siblings = await prisma.expenseRecord.findMany({
      where: { receiptScanId: record.receiptScan.id, id: { not: record.id } },
      select: { id: true, description: true, amount: true, category: { select: { id: true, name: true } } },
      orderBy: { id: "asc" },
    });

    // The rest of the receipt's lines, so the panel can show the whole receipt with this record's lines marked.
    const otherLines = await prisma.receiptScanItem.findMany({
      where: {
        receiptScanId: record.receiptScan.id,
        OR: [{ expenseRecordId: null }, { expenseRecordId: { not: record.id } }],
      },
      select: { lineNumber: true, name: true, quantity: true, unitPrice: true, amount: true, expenseRecordId: true },
      orderBy: { lineNumber: "asc" },
    });

    const itemsSubtotal = record.receiptItems.reduce((sum, i) => sum + Math.round(Number(i.amount) * 100), 0) / 100;

    return {
      kind: "receipt_scan" as const,
      scanId: record.receiptScan.id,
      scannedAt: record.receiptScan.createdAt,
      extractedVendor: record.receiptScan.extractedVendor,
      imageUrl: record.receiptScan.imageFile && !record.receiptScan.evidenceDeletionRequestedAt
        ? await signedReceiptImageUrl(record.receiptScan.imageFile)
        : null,
      items: record.receiptItems.map((i) => ({
        id: i.id,
        lineNumber: i.lineNumber,
        name: i.name,
        quantity: i.quantity === null ? null : Number(i.quantity),
        unitPrice: i.unitPrice === null ? null : Number(i.unitPrice),
        amount: Number(i.amount),
        categoryId: i.categoryId,
        categoryName: i.category?.name ?? null,
        addedByOwner: i.addedByOwner,
        // Survives onto the saved record, not just the confirm screen. Someone
        // reviewing this expense months later should still be able to tell
        // which lines were read off text and which a model inferred from a
        // photograph.
        extractedByVision: i.extractedByVision,
      })),
      /**
       * The items' own subtotal, kept separate from the record amount so the
       * panel can show the arithmetic — "1,000.00 of items + 120.00 tax" —
       * rather than presenting the total as though the items summed to it.
       */
      itemsSubtotal,
      otherLines: otherLines.map((l) => ({
        lineNumber: l.lineNumber,
        name: l.name,
        quantity: l.quantity === null ? null : Number(l.quantity),
        unitPrice: l.unitPrice === null ? null : Number(l.unitPrice),
        amount: Number(l.amount),
        recordId: l.expenseRecordId,
      })),
      siblings: siblings.map((s) => ({
        id: s.id,
        description: s.description,
        amount: Number(s.amount),
        categoryId: s.category.id,
        categoryName: s.category.name,
      })),
    };
  }

  if (record.importBatch) {
    /*
     * A CSV row has no line items — the spreadsheet row IS the record. So the
     * useful provenance is the batch: which file, when, and how many other
     * rows came in with it. A count rather than the rows themselves, since an
     * import is routinely hundreds of records and listing them here would
     * turn opening one record into a page-sized response.
     */
    const rowCount = await prisma.expenseRecord.count({
      where: { importBatchId: record.importBatch.id },
    });

    return {
      kind: "csv_import" as const,
      batchId: record.importBatch.id,
      title: record.importBatch.title,
      uploadDate: record.importBatch.uploadDate,
      fileReference: record.importBatch.fileReference,
      /*
       * The file itself, not just its stored path.
       *
       * A CSV row carries no evidence of its own the way a scanned receipt
       * does — there is no photo to compare against, so an owner who thinks a
       * figure looks wrong has nothing to check it against unless they still
       * have the spreadsheet they uploaded. This is that check. Null when the
       * link cannot be minted, which the panel reads as "no file to offer"
       * rather than as an error.
       */
      fileUrl: record.importBatch.fileReference ? await signedCsvFileUrl(record.importBatch.fileReference) : null,
      status: record.importBatch.status,
      rowCount,
    };
  }

  // Typed by hand, or a scan/import whose parent has since been deleted.
  return null;
}

export async function updateExpenseRecord(userId: number, id: number, input: UpdateInput) {
  const valueFieldsChanged = input.date !== undefined
    || input.amount !== undefined
    || input.description !== undefined
    || input.vendor !== undefined;
  const result = await prisma.$transaction(async (tx) => {
    const target = await tx.expenseRecord.findFirst({
      where: { id, businessProfile: { userId } },
      select: { businessProfileId: true },
    });
    if (!target) throw new ApiError(404, "Expense record not found");

    await lockExpenseDuplicateWriteGate(tx, target.businessProfileId);
    const existing = await tx.expenseRecord.findFirst({
      where: { id, businessProfile: { userId } },
      include: { businessProfile: { include: budgetAlertOptIn } },
    });
    if (!existing) throw new ApiError(404, "Expense record not found");

    if (input.categoryId || input.costBehaviorSnapshot) {
      const category = await verifyCategoryBelongsToProfile(input.categoryId ?? existing.categoryId, existing.businessProfileId, tx);
      if (input.costBehaviorSnapshot && (needsCategory(category.name) || category.id !== existing.categoryId)) {
        throw new ApiError(400, "Save the category first, then correct its cost type.");
      }
    }

    // Checked only when the date is being set: a review or duplicate decision
    // on a record that is already future-dated must not fail for a date the
    // request never touched.
    if (input.date !== undefined) assertNotFutureDate(input.date, existing.businessProfile.timezone);
    const nextDate = input.date ? new Date(input.date) : existing.date;
    const nextAmount = input.amount !== undefined ? new Prisma.Decimal(input.amount) : existing.amount;
    const nextDescription = input.description ?? existing.description;
    const nextVendor = input.vendor === undefined ? existing.vendor : input.vendor;
    const classification = resolveAvailableFundsClassification(
      existing.businessProfile,
      nextDate,
      input,
      existing,
    );
    let duplicateStatus = input.duplicateStatus ?? existing.duplicateStatus;
    let duplicateOfRecordId = input.duplicateStatus === "Not a Duplicate"
      ? null
      : existing.duplicateOfRecordId;
    let largeExpenseFlag = input.largeExpenseFlag ?? existing.largeExpenseFlag;
    const reviewStatus = input.reviewStatus ?? existing.reviewStatus;
    const repairsFollowers = valueFieldsChanged || input.duplicateStatus === "Flagged";
    const directFollowers = repairsFollowers
      ? await tx.expenseRecord.findMany({
          where: { businessProfileId: existing.businessProfileId, duplicateOfRecordId: existing.id },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        })
      : [];
    const excludedTargetIds = repairsFollowers
      ? [...await expenseDescendantIds(tx, existing.businessProfileId, [existing.id])]
      : [existing.id];
    let targetOriginal: ExpenseRecord | undefined;

    if (valueFieldsChanged) {
      targetOriginal = await findDuplicate(
        existing.businessProfileId,
        nextDate,
        nextAmount,
        nextDescription,
        nextVendor,
        excludedTargetIds,
        tx,
        existing.receiptScanId ?? undefined,
      );
      targetOriginal = await ensureValidExpenseDuplicateTarget(
        tx,
        existing.businessProfileId,
        targetOriginal,
      );
      duplicateStatus = targetOriginal ? "Flagged" : "Not a Duplicate";
      duplicateOfRecordId = targetOriginal?.id ?? null;
      // Only a new amount re-checks the advice; a dismissal survives other edits.
      // Review status is never reset here, so an edit cannot confirm a held record.
      if (input.amount !== undefined && !nextAmount.equals(existing.amount)) {
        largeExpenseFlag = isLargeExpense(nextAmount, largeExpenseThresholdFor(existing.businessProfile));
      }
    } else if (input.duplicateStatus === "Flagged") {
      targetOriginal = await findDuplicate(
        existing.businessProfileId,
        existing.date,
        existing.amount,
        existing.description,
        existing.vendor,
        excludedTargetIds,
        tx,
        existing.receiptScanId ?? undefined,
      );
      targetOriginal = await ensureValidExpenseDuplicateTarget(
        tx,
        existing.businessProfileId,
        targetOriginal,
      );
      duplicateStatus = targetOriginal ? "Flagged" : "Not a Duplicate";
      duplicateOfRecordId = targetOriginal?.id ?? null;
    }

    const record = await tx.expenseRecord.update({
      where: { id },
      data: {
        categoryId: input.categoryId,
        costBehaviorSnapshot: input.costBehaviorSnapshot,
        date: nextDate,
        description: nextDescription,
        vendor: input.vendor,
        amount: nextAmount,
        largeExpenseFlag,
        reviewStatus,
        duplicateStatus,
        duplicateOfRecordId,
        ...classification,
        // Content edits only; a review or duplicate answer is not the owner changing the record.
        ...(valueFieldsChanged || input.vendor !== undefined || input.categoryId !== undefined || input.costBehaviorSnapshot !== undefined ? { editedAt: new Date() } : {}),
      },
    });
    if (directFollowers.length > 0) {
      await repairExpenseFollowers(tx, existing.businessProfileId, directFollowers);
    }
    await logRecordUpdated(tx, "EXPENSE", existing, record);
    if (valueFieldsChanged || input.vendor !== undefined || input.categoryId !== undefined) {
      await enqueueExpenseAnalysis(record.businessProfileId, record.id, tx);
    }
    return {
      existing,
      record,
      nextDate,
      nextAmount,
      nextDescription,
      duplicateStatus: record.duplicateStatus,
      largeExpenseFlag,
    };
  });
  const { existing, record, nextDate, nextAmount, nextDescription, duplicateStatus, largeExpenseFlag } = result;

  // The edit is committed; from here on nothing may turn it into a 500. Same
  // per-effect isolation as the create path.
  const ids = { businessProfileId: record.businessProfileId, expenseRecordId: record.id, receiptScanId: record.receiptScanId };

  // Only alert on a fresh transition into the flagged state — not on
  // every edit to a record that was already flagged (or stays clear).
  if (duplicateStatus === "Flagged" && existing.duplicateStatus !== "Flagged") {
    await runSideEffect("notification", ids, () =>
      createNotification(
        userId,
        existing.businessProfileId,
        NOTIFICATION_TYPES.POSSIBLE_DUPLICATE,
        `Possible duplicate: "${nextDescription}" (PHP ${Number(nextAmount)}) on ${nextDate.toISOString().slice(0, 10)}`,
        record.id,
      ));
  }
  if (largeExpenseFlag && !existing.largeExpenseFlag) {
    await runSideEffect("notification", ids, () =>
      createNotification(
        userId,
        existing.businessProfileId,
        NOTIFICATION_TYPES.LARGE_EXPENSE_FLAG,
        `Large expense flagged: "${nextDescription}" (PHP ${Number(nextAmount)}) on ${nextDate.toISOString().slice(0, 10)}`,
        record.id,
      ));
  }

  if (existing.businessProfile.budgetAlertPreference) await evaluateBudgetAlerts(userId, record.businessProfileId);
  return toDTO(record);
}

export async function deleteExpenseRecord(userId: number, id: number) {
  const profileId = await prisma.$transaction(async (tx) => {
    const target = await tx.expenseRecord.findFirst({
      where: { id, businessProfile: { userId } },
      select: { businessProfileId: true, receiptScan: { select: { captureBatchId: true } } },
    });
    if (!target) throw new ApiError(404, "Expense record not found");

    const captureBatchId = target.receiptScan?.captureBatchId;
    if (captureBatchId !== null && captureBatchId !== undefined) {
      await lockReceiptCaptureBatchForMutation(tx, captureBatchId);
    }
    await lockExpenseDuplicateWriteGate(tx, target.businessProfileId);
    const record = await tx.expenseRecord.findFirst({
      where: { id, businessProfile: { userId } },
      include: { businessProfile: { select: budgetAlertOptIn }, category: { select: { name: true } } },
    });
    if (!record) throw new ApiError(404, "Expense record not found");

    const directFollowers = await tx.expenseRecord.findMany({
      where: { businessProfileId: record.businessProfileId, duplicateOfRecordId: record.id },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    const deleted = await tx.expenseRecord.deleteMany({ where: { id, businessProfile: { userId } } });
    if (deleted.count !== 1) throw new ApiError(404, "Expense record not found");
    await logRecordsDeleted(tx, "EXPENSE", [record]);
    await repairExpenseFollowers(tx, record.businessProfileId, directFollowers);
    await enqueueCsvSourcePurgesIfOrphaned(tx, [record.importBatchId]);
    await enqueueReceiptPurgeIfOrphaned(record.receiptScanId, tx);
    return record.businessProfile.budgetAlertPreference?.businessProfileId;
  });
  if (profileId) await evaluateBudgetAlerts(userId, profileId);
}

export async function deleteConfirmedReceiptRecords(
  userId: number,
  businessProfileId: number,
  receiptScanId: number,
): Promise<{ deleted: number }> {
  const outcome = await prisma.$transaction(async (tx) => {
    const scope = { id: receiptScanId, businessProfileId, businessProfile: { userId, archivedAt: null } };
    const target = await tx.receiptScan.findFirst({
      where: scope,
      select: { captureBatchId: true },
    });
    if (!target) throw new ApiError(404, "Receipt scan not found");
    if (target.captureBatchId !== null && !(await lockReceiptCaptureBatchForMutation(tx, target.captureBatchId))) {
      throw new ApiError(409, "This receipt batch is no longer available");
    }

    await lockExpenseDuplicateWriteGate(tx, businessProfileId);
    const [scan] = await tx.$queryRaw<{ confirmationStatus: string }[]>`
      SELECT scan."ReceiptScan_ConfirmationStatus" AS "confirmationStatus"
      FROM "ReceiptScan" scan
      INNER JOIN "BusinessProfile" profile ON profile."BusinessProfile_ID" = scan."BusinessProfile_ID"
      WHERE scan."ReceiptScan_ID" = ${receiptScanId}
        AND scan."BusinessProfile_ID" = ${businessProfileId}
        AND profile."User_ID" = ${userId}
        AND profile."BusinessProfile_ArchivedAt" IS NULL
      FOR UPDATE OF scan
    `;
    if (!scan) throw new ApiError(404, "Receipt scan not found");
    const records = await tx.expenseRecord.findMany({ where: { businessProfileId, receiptScanId } });
    if (scan.confirmationStatus === "Deletion Pending" && records.length === 0) return { deleted: 0 };
    if (scan.confirmationStatus !== "Confirmed") {
      throw new ApiError(409, "Only a confirmed receipt can be deleted with its expense records.");
    }

    const deleted = await deleteExpensesAndRepairFollowers(tx, businessProfileId, records.map(({ id }) => id));
    await logRecordsDeleted(tx, "EXPENSE", records, "receipt_deleted");
    const importBatchIds = records.flatMap(({ importBatchId }) => importBatchId === null ? [] : [importBatchId]);
    if (importBatchIds.length > 0) {
      const batches = await tx.cSVImportBatch.findMany({
        where: { id: { in: importBatchIds }, businessProfileId },
        select: { id: true },
      });
      await enqueueCsvSourcePurgesIfOrphaned(tx, batches.map(({ id }) => id));
    }
    await enqueueReceiptPurgeIfOrphaned(receiptScanId, tx);

    const remaining = await tx.receiptScan.findFirst({
      where: { id: receiptScanId, businessProfileId },
      select: { confirmationStatus: true },
    });
    // A photo-only purge already in flight can defer orphan cleanup. Roll
    // back the expenses until the entire receipt can be removed together.
    if (remaining && remaining.confirmationStatus !== "Deletion Pending") {
      throw new ApiError(409, "This receipt couldn't be queued for deletion. Try again in a moment.");
    }
    return { deleted };
  }, { timeout: 20_000, maxWait: 10_000 });
  if (outcome.deleted) await evaluateBudgetAlerts(userId, businessProfileId);
  return outcome;
}

/**
 * Settles a whole set of duplicate flags at once.
 *
 * WHY THIS EXISTS: a re-imported spreadsheet flags every row it repeats, so
 * "you have 3 possible duplicates" and "you have 300" are the same mistake made
 * once. Resolving them one at a time asks the owner to answer the same question
 * three hundred times, and the answer they give the first time is the answer
 * they will give every time.
 *
 * WHY DISCARDING A WHOLE GROUP IS SAFE. Only COPIES carry the flag — both
 * findDuplicate and bulkCreateExpenseRecords leave the oldest matching record
 * as "Not a Duplicate" and flag what came after it. So a set of flagged records
 * never contains the original, and discarding all of them cannot take the
 * owner's real record with it. The screen says so in those words, because
 * "discard 40 records" read on its own sounds like it might.
 *
 * Ids that are not this profile's are silently skipped rather than rejected —
 * the same rule requireOwnedBusinessProfile follows, so a list of ids cannot be
 * used to find out which of them exist.
 *
 * Returns how many records were actually affected, so the caller reports what
 * happened rather than what was asked for.
 */
export async function bulkResolveExpenseDuplicates(
  userId: number,
  businessProfileId: number,
  ids: number[],
  action: "keep" | "discard",
): Promise<number> {
  if (ids.length === 0) return 0;
  await requireOwnedBusinessProfile(userId, businessProfileId);

  if (action === "keep") {
    const updated = await prisma.$transaction(async (tx) => {
      await lockExpenseDuplicateWriteGate(tx, businessProfileId);
      const { count } = await tx.expenseRecord.updateMany({
        where: { id: { in: ids }, businessProfileId, duplicateStatus: "Flagged" },
        data: {
          duplicateStatus: "Not a Duplicate",
          duplicateOfRecordId: null,
          reviewStatus: "Reviewed",
        },
      });
      return count;
    });
    if (updated) await evaluateBudgetAlerts(userId, businessProfileId);
    return updated;
  }

  const owned = await prisma.$transaction(async (tx) => {
    const requested = await tx.expenseRecord.findMany({
      where: { id: { in: ids }, businessProfileId },
      include: { receiptScan: { select: { captureBatchId: true } } },
    });
    const captureBatchIds = [...new Set(requested
      .map((record) => record.receiptScan?.captureBatchId)
      .filter((batchId): batchId is number => batchId !== null && batchId !== undefined))]
      .sort((left, right) => left - right);
    for (const captureBatchId of captureBatchIds) {
      await lockReceiptCaptureBatchForMutation(tx, captureBatchId);
    }
    await lockExpenseDuplicateWriteGate(tx, businessProfileId);

    const records = await tx.expenseRecord.findMany({
      where: { id: { in: ids }, businessProfileId, duplicateStatus: "Flagged" },
    });
    if (records.length === 0) return records;
    const recordIds = records.map((record) => record.id);
    const affectedFollowers = await tx.expenseRecord.findMany({
      where: {
        businessProfileId,
        duplicateOfRecordId: { in: recordIds },
        id: { notIn: recordIds },
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    await tx.expenseRecord.deleteMany({
      where: { id: { in: recordIds }, businessProfileId, duplicateStatus: "Flagged" },
    });
    await logRecordsDeleted(tx, "EXPENSE", records, "duplicate_discarded");

    await repairExpenseFollowers(tx, businessProfileId, affectedFollowers);
    await enqueueCsvSourcePurgesIfOrphaned(tx, records.map((record) => record.importBatchId));
    const scanIds = [...new Set(records
      .map((record) => record.receiptScanId)
      .filter((scanId): scanId is number => scanId !== null))]
      .sort((left, right) => left - right);
    for (const scanId of scanIds) await enqueueReceiptPurgeIfOrphaned(scanId, tx);
    return records;
  });
  if (owned.length) await evaluateBudgetAlerts(userId, businessProfileId);
  return owned.length;
}

/**
 * Deletes one CSV import's expenses for "Undo this import", inside the
 * caller's transaction. Records the owner edited are kept unless
 * `includeEdited`. Same cleanup as discarding duplicates: records elsewhere
 * that pointed at a deleted original are re-pointed. The caller settles the
 * batch and its source file. CSV rows never carry a receipt scan.
 */
export async function deleteImportedExpenses(
  tx: Prisma.TransactionClient,
  businessProfileId: number,
  importBatchId: number,
  includeEdited: boolean,
): Promise<number> {
  await lockExpenseDuplicateWriteGate(tx, businessProfileId);
  const where = { businessProfileId, importBatchId, ...(includeEdited ? {} : { editedAt: null }) };
  const records = await tx.expenseRecord.findMany({ where, select: { id: true } });
  return deleteExpensesAndRepairFollowers(tx, businessProfileId, records.map(({ id }) => id));
}

async function deleteExpensesAndRepairFollowers(
  tx: Prisma.TransactionClient,
  businessProfileId: number,
  recordIds: number[],
): Promise<number> {
  if (recordIds.length === 0) return 0;
  const affectedFollowers = await tx.expenseRecord.findMany({
    where: { businessProfileId, duplicateOfRecordId: { in: recordIds }, id: { notIn: recordIds } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  const { count } = await tx.expenseRecord.deleteMany({ where: { id: { in: recordIds }, businessProfileId } });
  await repairExpenseFollowers(tx, businessProfileId, affectedFollowers);
  return count;
}

/**
 * Records saved before large expenses became advice: held only because of
 * their size, as far as the data can tell. A duplicate concern keeps a record
 * out, because confirming it would bury the duplicate question.
 */
const HELD_LARGE_EXPENSE_WHERE = {
  largeExpenseFlag: true,
  reviewStatus: "Needs Review",
  duplicateStatus: { not: "Flagged" },
} satisfies Prisma.ExpenseRecordWhereInput;

/** Ceiling on one preview; a business past it confirms in rounds. */
export const HELD_LARGE_EXPENSE_PREVIEW_MAX = 5000;

export async function previewHeldLargeExpenses(userId: number, businessProfileId: number) {
  await requireOwnedBusinessProfile(userId, businessProfileId);
  const where = { businessProfileId, ...HELD_LARGE_EXPENSE_WHERE };
  const [records, aggregate] = await Promise.all([
    prisma.expenseRecord.findMany({
      where,
      select: { id: true, date: true, description: true, amount: true },
      orderBy: [{ amount: "desc" }, { id: "asc" }],
      take: HELD_LARGE_EXPENSE_PREVIEW_MAX,
    }),
    prisma.expenseRecord.aggregate({ where, _count: { _all: true }, _sum: { amount: true } }),
  ]);
  return {
    count: aggregate._count._all,
    total: Number(aggregate._sum.amount ?? 0),
    ids: records.map((r) => r.id),
    sample: records.slice(0, 5).map((r) => ({
      id: r.id,
      date: r.date.toISOString().slice(0, 10),
      description: r.description,
      amount: Number(r.amount),
    })),
  };
}

/** Confirms only the previewed ids that are still held for size alone. */
export async function confirmHeldLargeExpenses(
  userId: number,
  businessProfileId: number,
  ids: number[],
): Promise<number> {
  if (ids.length === 0) return 0;
  await requireOwnedBusinessProfile(userId, businessProfileId);
  const updated = await prisma.$transaction(async (tx) => {
    // Same gate as duplicate writes, so a record cannot become a duplicate mid-confirm.
    await lockExpenseDuplicateWriteGate(tx, businessProfileId);
    const { count } = await tx.expenseRecord.updateMany({
      where: { id: { in: ids }, businessProfileId, ...HELD_LARGE_EXPENSE_WHERE },
      data: { reviewStatus: "Reviewed" },
    });
    return count;
  });
  if (updated) await evaluateBudgetAlerts(userId, businessProfileId);
  return updated;
}

/** Share category eligibility and pre-snapshot defaults across rows, totals, page jumps and exports. */
export async function expenseCategoryFilters(userId: number, filters: {
  businessProfileId: number;
  categoryStatus?: "determined" | "undetermined";
  costBehavior?: ExpenseCostBehavior;
}) {
  const { businessProfileId, categoryStatus, costBehavior } = filters;
  if (!categoryStatus && !costBehavior) return {};
  const profile = await requireOwnedBusinessProfile(userId, businessProfileId);
  const categories = await prisma.expenseCategory.findMany({
    where: { businessProfileId }, select: { id: true, name: true, costBehavior: true, costBehaviorIsManual: true },
  });
  const eligible = categories.filter(c => needsCategory(c.name)
    ? categoryStatus === "undetermined" && !costBehavior
    : categoryStatus !== "undetermined");
  const fallbackCostIds = costBehavior ? eligible.filter(c =>
    costBehavior !== "MIXED"
      ? effectiveCostType(c.costBehavior, c.name, profile.type, c.costBehaviorIsManual) === costBehavior
      : c.costBehavior === costBehavior
  ).map(c => c.id) : undefined;
  return { categoryIds: eligible.map(c => c.id), fallbackCostIds };
}

export function searchExpenseWhere(filters: SearchFilters): Prisma.ExpenseRecordWhereInput {
  const cursorWhere = recordCursorWhere(filters.cursor, filters.sort ?? DEFAULT_RECORD_SORT);
  return {
    businessProfileId: filters.businessProfileId,
    categoryId: filters.categoryId,
    source: filters.source,
    importBatchId: filters.importBatchId,
    AND: [
      {
        date: {
          gte: filters.dateFrom ? new Date(filters.dateFrom) : undefined,
          lte: filters.dateTo ? new Date(filters.dateTo) : undefined,
        },
      },
      ...(filters.categoryIds ? [{ categoryId: { in: filters.categoryIds } }] : []),
      ...(filters.costBehavior ? [{ OR: [
        { costBehaviorSnapshot: filters.costBehavior },
        { costBehaviorSnapshot: null, categoryId: { in: filters.fallbackCostIds ?? [] } },
      ] }] : []),
      ...(cursorWhere ? [cursorWhere] : []),
    ],
    description: filters.keyword ? { contains: filters.keyword, mode: "insensitive" } : undefined,
  };
}

export async function searchExpenseRecords(userId: number, filters: SearchFilters) {
  await requireOwnedBusinessProfile(userId, filters.businessProfileId);

  const records = await prisma.expenseRecord.findMany({
    where: searchExpenseWhere(filters),
    orderBy: recordOrderBy(filters.sort ?? DEFAULT_RECORD_SORT),
    take: filters.take,
  });

  return records.map(toDTO);
}

export async function countSearchExpenseRecords(
  userId: number,
  filters: Omit<SearchFilters, "cursor" | "take">,
): Promise<number> {
  await requireOwnedBusinessProfile(userId, filters.businessProfileId);
  return prisma.expenseRecord.count({ where: searchExpenseWhere({ ...filters, cursor: undefined }) });
}

/**
 * The one definition of "flagged", shared by the list and the count. Large-expense
 * advice is in the queue but is not a hold: the record already counts.
 */
async function flaggedExpenseScope(userId: number, businessProfileId: number) {
  // This checks ownership and uses the same named categories and legacy defaults
  // as Records. Cost review alone must never put an expense on a spending hold.
  const { categoryIds = [], fallbackCostIds = [] } = await expenseCategoryFilters(userId, {
    businessProfileId, costBehavior: "UNCLASSIFIED",
  });
  const where: Prisma.ExpenseRecordWhereInput = {
    businessProfileId,
    OR: [
      { reviewStatus: "Needs Review" },
      { duplicateStatus: "Flagged" },
      { largeExpenseFlag: true },
      { costBehaviorSnapshot: "UNCLASSIFIED", categoryId: { in: categoryIds } },
      { costBehaviorSnapshot: null, categoryId: { in: fallbackCostIds } },
    ],
  };
  return { where, categoryIds, fallbackCostIds };
}

export interface FlaggedListOptions {
  take?: number;
  cursor?: SearchFilters["cursor"];
}

/**
 * BOUNDED, where it used to return everything.
 *
 * This query had no `take` and no cursor, so a business that re-imported a
 * large spreadsheet — every row flagged as a duplicate — answered with tens of
 * thousands of records, megabytes of JSON, on every filter change. Same
 * keyset-pagination shape as searchExpenseRecords, so the two agree on order
 * and on what a cursor means; the tiebreaker on `id` is what makes the cursor
 * stable across records sharing a date.
 */
export async function listFlaggedExpenseRecords(
  userId: number,
  businessProfileId: number,
  options: FlaggedListOptions = {},
) {
  const { where, categoryIds, fallbackCostIds } = await flaggedExpenseScope(userId, businessProfileId);

  // The flagged list has no sort parameter; it stays on the default order.
  const cursorWhere = recordCursorWhere(options.cursor);

  const records = await prisma.expenseRecord.findMany({
    where: cursorWhere ? { ...where, AND: [cursorWhere] } : where,
    orderBy: [{ date: "desc" }, { id: "desc" }],
    take: options.take,
  });
  const named = new Set(categoryIds);
  const fallback = new Set(fallbackCostIds);
  return records.map(record => {
    const undeterminedCost = record.costBehaviorSnapshot === null
      ? fallback.has(record.categoryId)
      : record.costBehaviorSnapshot === "UNCLASSIFIED" && named.has(record.categoryId);
    return undeterminedCost ? { ...toDTO(record), undeterminedCost: true } : toDTO(record);
  });
}

/**
 * How many expense records need the owner's attention, without sending them.
 *
 * Both clients were downloading the entire flagged list purely to render the
 * number on a badge. This is that number.
 */
export async function countFlaggedExpenseRecords(userId: number, businessProfileId: number): Promise<number> {
  const { where } = await flaggedExpenseScope(userId, businessProfileId);
  return prisma.expenseRecord.count({ where });
}
