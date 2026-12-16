import { beforeEach, describe, expect, it, vi } from "vitest";
import { getRecoveryTarget } from "../../src/services/recoveryTarget.service";

const mocks = vi.hoisted(() => ({
  owner: vi.fn(),
  bills: vi.fn(),
  db: {
    expenseCategory: { findMany: vi.fn() },
    expenseRecord: { findMany: vi.fn(), groupBy: vi.fn() },
    salesReferenceRecord: { groupBy: vi.fn() },
  },
}));
vi.mock("../../src/services/ownedBusinessContext.service", () => ({ requireOwnedBusinessContext: mocks.owner }));
vi.mock("../../src/services/budgetAvailability.service", () => ({ loadBills: mocks.bills }));
vi.mock("../../src/services/anomalyDetection/config", () => ({ RUNTIME_DETECTION_CONFIG: { featureFlags: { recurring: true } } }));
vi.mock("../../src/config/prisma", () => ({ prisma: { $transaction: (fn: (db: typeof mocks.db) => unknown) => fn(mocks.db) } }));

const { db, owner, bills } = mocks;
const date = new Date("2026-12-01");
const last = new Date("2026-11-01");
const item = (categoryId: number, description: string, amount: number, day = date) =>
  ({ categoryId, description, amount, date: day });
const total = (amount: number, day = date) => ({ date: day, _sum: { amount }, _count: 1 });
const costs = [item(1, "Coffee beans", 13_000), item(2, "Shop rent", 30_000)];

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-03T02:00:00Z"));
  owner.mockResolvedValue({ profile: { id: 42, type: "Cafe", timezone: "Asia/Manila" } });
  db.expenseCategory.findMany.mockResolvedValue([
    { id: 1, name: "Inventory", costBehavior: "VARIABLE" },
    { id: 2, name: "Rent", costBehavior: "FIXED" },
    { id: 3, name: "Equipment", costBehavior: "FIXED" },
    { id: 4, name: "Other", costBehavior: "VARIABLE" },
  ]);
  db.expenseRecord.findMany.mockResolvedValue(costs);
  db.expenseRecord.groupBy.mockResolvedValue([]);
  db.salesReferenceRecord.groupBy.mockResolvedValue([total(32_500)]);
  bills.mockResolvedValue([]);
  return () => { vi.useRealTimers(); };
});

describe("Recovery Target service", () => {
  it("keeps capital, owner draws and principal out of the target and its breakdown", async () => {
    db.expenseRecord.findMany.mockResolvedValue([...costs, item(3, "Espresso machine", 60_000),
      item(4, "Owner withdrawal", 2_000), item(4, "Loan principal", 8_000)]);
    const result = await getRecoveryTarget(7, 42);
    expect(result).toMatchObject({
      target: 50_000, progress: 65, remaining: 17_500, estimatedProfit: -10_500,
      excluded: { count: 3, amount: 70_000 }, basis: { expenseRecords: 2, salesRecords: 1 },
    });
    expect(result.categories.map(c => c.name)).toEqual(["Rent", "Inventory"]);
    expect(owner).toHaveBeenCalledWith(7, 42);
    for (const query of [db.expenseRecord.findMany, db.expenseRecord.groupBy, db.salesReferenceRecord.groupBy]) {
      expect(query.mock.calls[0]![0].where).toMatchObject({
        businessProfileId: 42, duplicateStatus: "Not a Duplicate", duplicateOfRecordId: null,
        AND: [{ OR: [{ date: { lt: new Date("2026-12-04") } }, { date: { lt: new Date("2026-12-04") } }] }],
      });
    }
  });

  it("includes only reliable unpaid operating bills and flags uncertain matches", async () => {
    bills.mockResolvedValue([
      { categoryId: 3, label: "New equipment", amount: 60_000 },
      { categoryId: 2, label: "Storage", amount: 3_000 },
      { categoryId: 2, label: "Lease", amount: 30_000, needsReview: true },
    ]);
    const result = await getRecoveryTarget(7, 42);
    expect(result).toMatchObject({ target: 55_000, status: "needs_review", costs: { expectedBills: 3_000 } });
    expect(result.expectedBills).toHaveLength(1);
  });

  it("keeps a multi-month stock payment in full while withholding a success verdict", async () => {
    db.expenseRecord.findMany.mockResolvedValue([...costs, item(1, "Coffee beans for three months", 7_000)]);
    db.salesReferenceRecord.groupBy.mockResolvedValue([total(100_000)]);
    const result = await getRecoveryTarget(7, 42);
    expect(result).toMatchObject({ status: "needs_review", progress: null, costs: { variable: 20_000 } });
    expect(result.reviewReasons.join(" ")).toContain("stock");
  });

  it("separates custom historical months from the live summary and excludes equipment in both", async () => {
    db.expenseRecord.findMany.mockResolvedValue([...costs, ...costs.map(c => ({ ...c, date: last })),
      item(3, "Espresso machine", 60_000, last)]);
    db.salesReferenceRecord.groupBy.mockResolvedValue([total(32_500), total(32_500, last)]);
    const result = await getRecoveryTarget(7, 42, { startMonth: "2026-10", endMonth: "2026-11" });
    expect(result).toMatchObject({ month: "2026-12", target: 50_000, excluded: { count: 0 } });
    expect(result.history).toEqual([
      { month: "2026-10", status: "no_data", target: null, sales: 0 },
      { month: "2026-11", status: "below_target", target: 50_000, sales: 32_500 },
    ]);
  });

  it("blocks estimates based on incomplete prior data", async () => {
    db.expenseRecord.findMany.mockResolvedValue([costs[1], ...costs.map(c => ({ ...c, date: last }))]);
    db.salesReferenceRecord.groupBy.mockResolvedValue([total(100_000, last)]);
    db.expenseRecord.groupBy.mockResolvedValue([total(7_000, last)]);
    const result = await getRecoveryTarget(7, 42);
    expect(result.target).toBeNull();
    expect(result.history.at(-2)?.status).toBe("needs_review");
  });

  it.each([["2027-01", "2027-01"], ["2026-11", "2026-10"], ["2023-12", "2026-12"]])(
    "rejects invalid history from %s through %s", async (startMonth, endMonth) => {
      await expect(getRecoveryTarget(7, 42, { startMonth, endMonth })).rejects.toThrow(/36 consecutive months/);
      expect(db.expenseRecord.findMany).not.toHaveBeenCalled();
    });

  it("does not query records when ownership fails", async () => {
    owner.mockRejectedValueOnce(new Error("Business profile not found"));
    await expect(getRecoveryTarget(7, 42)).rejects.toThrow(/not found/);
    expect(db.expenseRecord.findMany).not.toHaveBeenCalled();
  });
});
