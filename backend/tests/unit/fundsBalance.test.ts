import { Prisma } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import { calculateAvailableFundsForOwnedBusiness, calculateAvailableFundsFromRecords } from "../../src/services/financialPosition.service";
import { listActivity } from "../../src/services/activity.service";
import type { OwnedBusinessContext } from "../../src/services/ownedBusinessContext.service";

vi.mock("../../src/lib/ownership", () => ({ requireOwnedBusinessProfile: vi.fn() }));
vi.mock("../../src/config/prisma", () => ({
  prisma: { businessActivity: {
    count: async () => 1,
    findMany: vi.fn(async () => [{
      id: 40, businessProfileId: 21, action: "FUNDS_ADDED", entityType: "FUND", entityId: 21,
      amount: "2500.05", label: "Business funds", source: "MANUAL_ENTRY", createdAt: new Date(),
      details: { date: "2026-12-17", clientRequestId: "internal", baselineAt: "private" },
    }]),
  } },
}));

const day = new Date("2026-12-17");
const context = {
  userId: 4,
  profile: {
    id: 21, availableFunds: new Prisma.Decimal("200.15"),
    availableFundsBaselineDate: day, availableFundsBaselineAt: new Date("2026-12-17T05:30:00Z"),
  },
} as OwnedBusinessContext;

describe("Owner allocations", () => {
  for (const calculate of [calculateAvailableFundsForOwnedBusiness, calculateAvailableFundsFromRecords]) {
    it(`${calculate.name} adds only this business's deposits under the current opening balance`, async () => {
      const aggregate = vi.fn().mockResolvedValueOnce({ _sum: { amount: new Prisma.Decimal("2500.05") } })
        .mockResolvedValueOnce({ _sum: { amount: null } });
      const records = (amount: string) => ({
        aggregate: async () => ({ _sum: { amount: new Prisma.Decimal(amount) }, _count: { _all: 1 } }),
      });
      const db = {
        businessActivity: { aggregate },
        availableFundsDailyTotal: { aggregate: async () => ({ _sum: {} }) },
        salesReferenceRecord: records("100.10"), expenseRecord: records("50.25"),
      } as unknown as Prisma.TransactionClient;
      const result = await calculate(context, day, db);
      expect(result).toMatchObject({
        calculatedAmount: 2750.05, baselineAmount: 200.15, ownerFundsAdded: 2500.05,
        confirmedSalesAdded: 100.1, confirmedExpensesDeducted: 50.25,
        confirmedSalesRecordCount: 1, confirmedExpenseRecordCount: 1,
      });
      expect(aggregate).toHaveBeenCalledWith({
        where: {
          businessProfileId: 21, entityType: "FUND", entityId: 21, action: "FUNDS_ADDED",
          AND: [
            { details: { path: ["baselineAt"], equals: "2026-12-17T05:30:00.000Z" } },
            { details: { path: ["date"], lte: "2026-12-17" } },
          ],
        },
        _sum: { amount: true },
      });
      const reset = new Date("2026-12-17T07:00:00Z");
      const updated = { ...context, profile: { ...context.profile, availableFundsBaselineAt: reset } };
      const afterReset = await calculate(updated, day, db);
      expect(aggregate).toHaveBeenNthCalledWith(2, expect.objectContaining({
        where: expect.objectContaining({
          AND: expect.arrayContaining([{ details: { path: ["baselineAt"], equals: reset.toISOString() } }]),
        }),
      }));
      expect(afterReset.calculatedAmount).toBe(250);
      expect(afterReset.ownerFundsAdded ?? 0).toBe(0);
    });
  }

  it("includes funds in Records history without exposing internal identifiers", async () => {
    const { prisma } = await import("../../src/config/prisma");
    const result = await listActivity(4, { businessProfileId: 21, tab: "records", page: 1, pageSize: 10 });
    expect(prisma.businessActivity.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { businessProfileId: 21, entityType: { in: expect.arrayContaining(["SALE", "EXPENSE", "FUND"]) } },
    }));
    expect(result.items[0]?.details).toEqual({ date: "2026-12-17" });
    expect(result.items[0]?.amount).toBe(2500.05);
  });
});
