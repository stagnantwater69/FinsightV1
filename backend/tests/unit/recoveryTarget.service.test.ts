import { beforeEach, describe, expect, it, vi } from "vitest";
import { getRecoveryTarget, setSalesTarget } from "../../src/services/recoveryTarget.service";

const mocks = vi.hoisted(() => ({
  owner: vi.fn(),
  bills: vi.fn(),
  db: {
    $queryRaw: vi.fn(),
    businessActivity: { create: vi.fn() },
    expenseCategory: { findMany: vi.fn() },
    salesTarget: { findUnique: vi.fn(), upsert: vi.fn(), deleteMany: vi.fn() },
    businessOperatingDay: { findMany: vi.fn(), upsert: vi.fn() },
    businessOperatingDayOverride: { findMany: vi.fn() },
    expenseRecord: { findMany: vi.fn(), groupBy: vi.fn() },
    salesReferenceRecord: { groupBy: vi.fn() },
  },
}));
vi.mock("../../src/services/ownedBusinessContext.service", () => ({ requireOwnedBusinessContext: mocks.owner }));
vi.mock("../../src/services/budgetAvailability.service", () => ({ loadBills: mocks.bills }));
vi.mock("../../src/services/anomalyDetection/config", () => ({ RUNTIME_DETECTION_CONFIG: { featureFlags: { recurring: true } } }));
vi.mock("../../src/config/prisma", () => ({ prisma: { salesTarget: mocks.db.salesTarget, $transaction: (fn: (db: typeof mocks.db) => unknown) => fn(mocks.db) } }));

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
  owner.mockResolvedValue({ profile: { id: 42, type: "Cafe", operatingDays: 25, timezone: "Asia/Manila" } });
  db.$queryRaw.mockResolvedValue([{ id: 42 }]);
  db.salesTarget.findUnique.mockResolvedValue(null);
  db.businessOperatingDay.findMany.mockResolvedValue([]);
  db.businessOperatingDayOverride.findMany.mockResolvedValue([]);
  db.expenseCategory.findMany.mockResolvedValue([
    { id: 5, name: "Uncategorized", costBehavior: "VARIABLE" },
    { id: 6, name: "Uncategorised", costBehavior: "FIXED" },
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

describe("Sales target writes", () => {
  it("keeps a zero goal and scopes removal to the business and local month", async () => {
    vi.setSystemTime(new Date("2026-11-30T16:00:00Z"));
    const key = { businessProfileId: 42, month: "2026-12" };
    await setSalesTarget(7, 42, key.month, 0);
    expect(owner).toHaveBeenCalledWith(7, 42);
    expect(db.salesTarget.upsert).toHaveBeenCalledWith({
      where: { businessProfileId_month: key }, create: { ...key, desiredProfit: 0 }, update: { desiredProfit: 0 },
    });
    expect(db.businessActivity.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      action: "SALES_TARGET_CREATED", entityType: "SALES_TARGET", businessProfileId: 42, entityId: 202612, amount: 0,
    }) });
    db.salesTarget.findUnique.mockResolvedValueOnce({ desiredProfit: 0 });
    await setSalesTarget(7, 42, key.month, null);
    expect(db.businessActivity.create).toHaveBeenLastCalledWith({ data: expect.objectContaining({
      action: "SALES_TARGET_DELETED", amount: 0,
    }) });
    expect(db.salesTarget.deleteMany).toHaveBeenCalledWith({ where: key });
  });

  it("logs the previous profit and weekdays, without logging unchanged saves or repeat removals", async () => {
    await setSalesTarget(7, 42, "2026-12", null);
    db.salesTarget.findUnique.mockResolvedValue({ desiredProfit: 500 });
    await setSalesTarget(7, 42, "2026-12", 500);
    expect(db.businessActivity.create).not.toHaveBeenCalled();
    await setSalesTarget(7, 42, "2026-12", 750, [1, 3]);
    expect(db.businessOperatingDay.upsert).toHaveBeenCalledTimes(7);
    expect(db.businessActivity.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      action: "SALES_TARGET_UPDATED", amount: 750, details: { month: "2026-12", changes: [
        { field: "desiredProfit", from: "500.00", to: "750.00" },
        { field: "operatingDays", from: "Monthly estimate", to: "Mon, Wed" },
      ] },
    }) });
  });

  it("rejects stale months, archived profiles and other owners before writing", async () => {
    await expect(setSalesTarget(7, 42, "2026-11", 6000)).rejects.toThrow(/month has changed/);
    owner.mockResolvedValueOnce({ profile: { archivedAt: date } });
    await expect(setSalesTarget(7, 42, "2026-12", null)).rejects.toThrow(/not found/);
    owner.mockRejectedValueOnce(new Error("Not owned"));
    await expect(setSalesTarget(7, 43, "2026-12", 6000)).rejects.toThrow("Not owned");
    expect(db.salesTarget.upsert).not.toHaveBeenCalled();
    expect(db.salesTarget.deleteMany).not.toHaveBeenCalled();
  });
});

describe("Recovery Target service", () => {
  it("keeps unknown categories out of both months even when wording looks like rent", async () => {
    db.expenseRecord.findMany.mockResolvedValue([...costs, item(5, "Monthly rent", 1000),
      item(6, "Coffee", 12.50), item(5, "Cleaning supplies", 500, last)]);
    db.salesTarget.findUnique.mockResolvedValue({ desiredProfit: 6000 });
    const r = await getRecoveryTarget(7, 42);
    expect(r).toMatchObject({ status: "needs_review", target: 50000, progress: null,
      undetermined: { count: 2, amount: 1012.50 }, costs: { fixed: 30000, variable: 13000 },
      salesTarget: { monthly: 60000, daily: 2400, provisional: true } });
    expect(r.history.slice(-2)).toEqual([
      { month: "2026-11", sales: 0, target: null, status: "needs_review" },
      { month: "2026-12", sales: 32500, target: null, status: "needs_review" },
    ]);
  });

  it("holds undetermined types out of break-even, separate from missing categories", async () => {
    const saved = { ...item(1, "Uncertain cost", 900), costBehaviorSnapshot: "UNCLASSIFIED" };
    db.expenseRecord.findMany.mockResolvedValue([...costs, saved, item(5, "Needs category", 75), { ...saved, date: last }]);
    const r = await getRecoveryTarget(7, 42);
    expect(r).toMatchObject({
      status: "needs_review", target: 50000, progress: null, remaining: null,
      costs: { fixed: 30000, variable: 13000 },
      undetermined: { count: 1, amount: 75 }, undeterminedCost: { count: 1, amount: 900 },
    });
    expect(r.history.at(-2)).toMatchObject({ target: null, status: "needs_review" });
    expect(r.categories).toHaveLength(2);
    db.expenseRecord.findMany.mockResolvedValue([...costs, { ...saved, costBehaviorSnapshot: "FIXED" }]);
    expect(await getRecoveryTarget(7, 42)).toMatchObject({
      costs: { fixed: 30900, variable: 13000 }, undeterminedCost: { count: 0, amount: 0 }, status: "below_target",
    });
  });

  it("keeps separate cost types within a category after a default changes", async () => {
    db.expenseRecord.findMany.mockResolvedValue([...costs, { ...item(1, "Water", 1000), costBehaviorSnapshot: "FIXED" }]);
    const r = await getRecoveryTarget(7, 42);
    expect(r.costs).toMatchObject({ fixed: 31000, variable: 13000 });
    expect(r.categories.filter(c => c.categoryId === 1)).toHaveLength(2);
  });

  it("uses the open dates with exceptions for a goal without changing break-even", async () => {
    db.salesTarget.findUnique.mockResolvedValue({ desiredProfit: 0 });
    db.businessOperatingDay.findMany.mockResolvedValue([{ weekday: 2, isOpen: true }]);
    db.businessOperatingDayOverride.findMany.mockResolvedValue([{ date, type: "CLOSED" }]);
    const r = await getRecoveryTarget(7, 42);
    expect(r.salesTarget.week).toEqual({ openWeekdays: [2], weekdayCounts: [4, 4, 5, 5, 4, 4, 4], specialOpenDays: 0 });
    expect(r).toMatchObject({ target: 50000, salesTarget: { desiredProfit: 0, monthly: 50000,
      daily: 12500, dayBasis: "schedule", operatingDays: 4, provisional: false } });
  });

  it("does not invent open days for a closed month or goals without a positive margin", async () => {
    db.salesTarget.findUnique.mockResolvedValue({ desiredProfit: 500 });
    db.businessOperatingDay.findMany.mockResolvedValue([{ weekday: 1, isOpen: false }]);
    const result = await getRecoveryTarget(7, 42);
    expect(result.salesTarget).toMatchObject({ daily: null, monthly: 50833.33 });
    db.salesReferenceRecord.groupBy.mockResolvedValue([total(13000)]);
    expect((await getRecoveryTarget(7, 42)).salesTarget).toMatchObject({ monthly: null, daily: null });
  });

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
