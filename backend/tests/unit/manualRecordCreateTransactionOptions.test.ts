import { beforeEach, describe, expect, it, vi } from "vitest";

// The interactive transaction is never entered: the mock records its options and stops.
const state = vi.hoisted(() => ({ transaction: vi.fn() }));
vi.mock("../../src/config/prisma", () => ({ prisma: { $transaction: state.transaction } }));
vi.mock("../../src/lib/ownership", () => ({
  requireOwnedBusinessProfile: vi.fn(async () => ({ id: 7, userId: 1, timezone: "Asia/Manila" })),
}));

import * as manualRecordCreate from "../../src/lib/manualRecordCreate";
import { createExpenseRecord } from "../../src/services/expenseRecord.service";
import { createSalesRecord } from "../../src/services/salesRecord.service";

// Namespace access so the gate's typecheck stays green until the export lands.
const options = (manualRecordCreate as Record<string, unknown>).MANUAL_RECORD_CREATE_TRANSACTION_OPTIONS;
const stop = new Error("synthetic stop before the transaction body");
const base = { businessProfileId: 7, date: "2026-10-10", description: "Synthetic purchase", amount: 1234.56, idempotencyKey: "synthetic-save-0001" };

beforeEach(() => { state.transaction.mockReset().mockRejectedValue(stop); });

describe("manual record create transaction options", () => {
  it("exports a 15 s interactive-transaction timeout for manual creates only", () => {
    expect(options).toEqual({ timeout: 15_000 });
  });

  it.each([
    ["createExpenseRecord", () => createExpenseRecord(1, { ...base, categoryId: 12 })],
    ["createSalesRecord", () => createSalesRecord(1, base)],
  ])("%s passes the shared options to prisma.$transaction", async (_name, create) => {
    await expect(create()).rejects.toBe(stop);
    expect(state.transaction).toHaveBeenCalledTimes(1);
    expect(state.transaction.mock.calls[0]![0]).toBeTypeOf("function");
    expect(state.transaction.mock.calls[0]![1]).toEqual({ timeout: 15_000 });
    expect(state.transaction.mock.calls[0]![1]).toBe(options);
  });
});
