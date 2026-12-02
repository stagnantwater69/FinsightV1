import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Reproduces P2028 on POST /records/expenses: at hosted-database latency the
 * manual create transaction outlived Prisma's default 5 s interactive timeout.
 * Measured on 2026-11-28: the keyed expense create makes 10 operations, all
 * inside the transaction; the keyed sales create makes 7, six inside. At 1 s
 * each both exceed 5 s and stay well inside the 15 s the fix allows.
 *
 * PERF_SIMULATED_ROUND_TRIP_MS is read once when src/config/prisma loads, so it
 * is set here before any import. The vitest forks pool isolates each file in
 * its own process, and afterAll restores the variable regardless.
 */
const state = vi.hoisted(() => {
  const previous = process.env.PERF_SIMULATED_ROUND_TRIP_MS;
  process.env.PERF_SIMULATED_ROUND_TRIP_MS = "1000";
  return { previous, notifications: vi.fn(), analysis: vi.fn() };
});
vi.mock("../../src/services/notification.service", async (original) => ({
  ...await original<typeof import("../../src/services/notification.service")>(),
  createNotification: state.notifications,
}));
vi.mock("../../src/services/anomalyDetection/job.service", async (original) => ({
  ...await original<typeof import("../../src/services/anomalyDetection/job.service")>(),
  enqueueExpenseAnalysis: state.analysis,
}));

import { prisma } from "../../src/config/prisma";
import { countDbOperations } from "../../src/lib/requestTiming";
import { createExpenseRecord } from "../../src/services/expenseRecord.service";
import { createSalesRecord } from "../../src/services/salesRecord.service";
import { disconnectDb, makeOwnerWithProfile, resetDb, utcDayString } from "../setup/testDb";

const ROUND_TRIP_MS = Number(process.env.PERF_SIMULATED_ROUND_TRIP_MS);

const TEST_TIMEOUT_MS = 90_000;
const KEY = "synthetic-slow-save-0001";
let ctx: Awaited<ReturnType<typeof makeOwnerWithProfile>>;

function expenseInput(owner = ctx) {
  return { businessProfileId: owner.profile.id, categoryId: owner.categories.Inventory!, date: utcDayString(-1),
    description: "Synthetic slow stock purchase", vendor: "Synthetic supplier", amount: 1234.56, idempotencyKey: KEY };
}
function salesInput(owner = ctx) {
  return { businessProfileId: owner.profile.id, date: utcDayString(-1), description: "Synthetic slow sales day", amount: 2345.67, idempotencyKey: KEY };
}
async function timed<T>(work: () => Promise<T>) {
  const startedAt = Date.now();
  const { result, dbOperations } = await countDbOperations(work);
  return { result, dbOperations, elapsedMs: Date.now() - startedAt };
}
// A failed create must leave nothing behind; the test then fails on the error itself.
async function expectCommitted<T>(work: () => Promise<T>, model: "expenseRecord" | "salesReferenceRecord") {
  try {
    return await timed(work);
  } catch (error) {
    expect(await (model === "expenseRecord" ? prisma.expenseRecord.count() : prisma.salesReferenceRecord.count())).toBe(0);
    expect(await prisma.manualRecordCreateRequest.count()).toBe(0);
    // Surfaces the Prisma code (P2028 before the fix) as the failure message.
    expect((error as { code?: unknown }).code ?? error).toBeUndefined();
    throw error;
  }
}
// The profile baseline plus the trigger-maintained daily totals the balance is read from.
async function fundsState(id: number) {
  const p = await prisma.businessProfile.findUniqueOrThrow({ where: { id } });
  const totals = await prisma.availableFundsDailyTotal.findMany({ where: { businessProfileId: id }, orderBy: { date: "asc" } });
  return {
    profile: { availableFunds: p.availableFunds.toString(), at: p.availableFundsBaselineAt.toISOString(), date: p.availableFundsBaselineDate.toISOString() },
    totals: totals.map((t) => ({ date: t.date.toISOString(), sales: t.salesAmount.toString(), salesCount: t.salesCount, expense: t.expenseAmount.toString(), expenseCount: t.expenseCount })),
  };
}

beforeEach(async () => {
  await resetDb();
  ctx = await makeOwnerWithProfile({}, ["Inventory"]);
  state.notifications.mockReset().mockResolvedValue(undefined);
  state.analysis.mockReset().mockResolvedValue(undefined);
});
afterAll(async () => {
  if (state.previous === undefined) delete process.env.PERF_SIMULATED_ROUND_TRIP_MS;
  else process.env.PERF_SIMULATED_ROUND_TRIP_MS = state.previous;
  await disconnectDb();
});

describe(`manual record create at ${ROUND_TRIP_MS} ms per round trip`, () => {
  it("commits a keyed expense whose transaction outlives Prisma's 5 s default, then replays it once", async () => {
    const fundsBefore = await fundsState(ctx.profile.id);
    const first = await expectCommitted(() => createExpenseRecord(ctx.user.id, expenseInput()), "expenseRecord");
    // Precondition: the path really is slower than the default it must survive.
    expect(first.dbOperations * ROUND_TRIP_MS).toBeGreaterThan(5_000);
    expect(first.elapsedMs).toBeGreaterThan(5_000);
    expect(await prisma.expenseRecord.count()).toBe(1);
    expect(await prisma.manualRecordCreateRequest.count()).toBe(1);
    const stored = await prisma.expenseRecord.findUniqueOrThrow({ where: { id: first.result.id } });
    const fundsAfterCreate = await fundsState(ctx.profile.id);
    expect(fundsAfterCreate.profile).toEqual(fundsBefore.profile);

    const replay = await timed(() => createExpenseRecord(ctx.user.id, expenseInput()));
    expect(replay.result.id).toBe(first.result.id);
    expect(await prisma.expenseRecord.count()).toBe(1);
    expect(await prisma.manualRecordCreateRequest.count()).toBe(1);
    const after = await prisma.expenseRecord.findUniqueOrThrow({ where: { id: first.result.id } });
    expect(after.includedInAvailableFundsBaseline).toBe(stored.includedInAvailableFundsBaseline);
    expect(after.availableFundsDeltaBaselineAt?.toISOString()).toBe(stored.availableFundsDeltaBaselineAt?.toISOString());
    expect(replay.result.includedInAvailableFundsBaseline).toBe(first.result.includedInAvailableFundsBaseline);
    expect(await fundsState(ctx.profile.id)).toEqual(fundsAfterCreate);
    expect(state.analysis).toHaveBeenCalledTimes(1);
  }, TEST_TIMEOUT_MS);

  it("commits a keyed sales record past the 5 s default, then replays it once", async () => {
    const fundsBefore = await fundsState(ctx.profile.id);
    const first = await expectCommitted(() => createSalesRecord(ctx.user.id, salesInput()), "salesReferenceRecord");
    // One ownership read runs before the transaction opens.
    expect((first.dbOperations - 1) * ROUND_TRIP_MS).toBeGreaterThan(5_000);
    expect(first.elapsedMs).toBeGreaterThan(5_000);
    expect(await prisma.salesReferenceRecord.count()).toBe(1);
    expect(await prisma.manualRecordCreateRequest.count()).toBe(1);
    const stored = await prisma.salesReferenceRecord.findUniqueOrThrow({ where: { id: first.result.id } });
    const fundsAfterCreate = await fundsState(ctx.profile.id);
    expect(fundsAfterCreate.profile).toEqual(fundsBefore.profile);

    const replay = await timed(() => createSalesRecord(ctx.user.id, salesInput()));
    expect(replay.result.id).toBe(first.result.id);
    expect(await prisma.salesReferenceRecord.count()).toBe(1);
    expect(await prisma.manualRecordCreateRequest.count()).toBe(1);
    const after = await prisma.salesReferenceRecord.findUniqueOrThrow({ where: { id: first.result.id } });
    expect(after.includedInAvailableFundsBaseline).toBe(stored.includedInAvailableFundsBaseline);
    expect(after.availableFundsDeltaBaselineAt?.toISOString()).toBe(stored.availableFundsDeltaBaselineAt?.toISOString());
    expect(await fundsState(ctx.profile.id)).toEqual(fundsAfterCreate);
  }, TEST_TIMEOUT_MS);

  it("does not let another owner create or read through a profile or category they do not own", async () => {
    const other = await makeOwnerWithProfile({}, ["Inventory"]);
    await expect(createExpenseRecord(other.user.id, expenseInput())).rejects.toMatchObject({ status: 404 });
    await expect(createSalesRecord(other.user.id, salesInput())).rejects.toMatchObject({ status: 404 });
    await expect(createExpenseRecord(other.user.id, { ...expenseInput(other), categoryId: ctx.categories.Inventory! }))
      .rejects.toMatchObject({ status: 400 });
    expect(await prisma.expenseRecord.count()).toBe(0);
    expect(await prisma.salesReferenceRecord.count()).toBe(0);
    expect(await prisma.manualRecordCreateRequest.count()).toBe(0);
  }, TEST_TIMEOUT_MS);
});
