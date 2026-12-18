import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";
import { prisma } from "../../src/config/prisma";
import { countFlaggedExpenseRecords, expenseCategoryFilters, listFlaggedExpenseRecords, searchExpenseWhere } from "../../src/services/expenseRecord.service";
import { recordChanges } from "../../src/services/activity.service";

const { owned, categories, list, count } = vi.hoisted(() => ({
  owned: vi.fn(), categories: vi.fn(), list: vi.fn(), count: vi.fn(),
}));
vi.mock("../../src/config/prisma", () => ({ prisma: { expenseCategory: { findMany: categories }, expenseRecord: { findMany: list, count } } }));
vi.mock("../../src/lib/ownership", () => ({ requireOwnedBusinessProfile: owned }));

beforeEach(() => {
  vi.clearAllMocks();
  owned.mockResolvedValue({ type: "Cafe" });
  categories.mockResolvedValue([
    { id: 1, name: "Uncategorized", costBehavior: "VARIABLE" },
    { id: 2, name: " Uncategorised ", costBehavior: "FIXED" },
    { id: 3, name: "Rent", costBehavior: "MIXED" },
    { id: 4, name: "Inventory", costBehavior: "VARIABLE" },
  ]);
});

describe("Record cost and category filters", () => {
  it("shares the cost predicate across the badge and queue, using defaults only for unsaved costs", async () => {
    categories.mockResolvedValue([
      { id: 1, name: "Uncategorized", costBehavior: "UNCLASSIFIED" },
      { id: 2, name: "Rent", costBehavior: "UNCLASSIFIED", costBehaviorIsManual: true },
      { id: 3, name: "Inventory", costBehavior: "VARIABLE" },
    ]);
    list.mockResolvedValueOnce([
      { categoryId: 2, costBehaviorSnapshot: null },
      { categoryId: 3, costBehaviorSnapshot: "UNCLASSIFIED", reviewStatus: "Reviewed" },
      { categoryId: 2, costBehaviorSnapshot: "FIXED", largeExpenseFlag: true },
      { categoryId: 1, costBehaviorSnapshot: "UNCLASSIFIED", duplicateStatus: "Flagged" },
    ]);
    const rows = await listFlaggedExpenseRecords(7, 19, { take: 10 });
    await countFlaggedExpenseRecords(7, 19);
    expect(owned).toHaveBeenCalledWith(7, 19);
    const where = list.mock.calls[0]![0].where;
    expect(where.businessProfileId).toBe(19);
    expect(where.OR).toEqual(expect.arrayContaining([
      { costBehaviorSnapshot: "UNCLASSIFIED", categoryId: { in: [2, 3] } },
      { costBehaviorSnapshot: null, categoryId: { in: [2] } },
    ]));
    expect(count).toHaveBeenCalledWith({ where });
    expect(rows.map(r => "undeterminedCost" in r)).toEqual([true, true, false, false]);
    expect(rows[1]?.reviewStatus).toBe("Reviewed");
  });

  it("checks ownership before reading categories", async () => {
    owned.mockRejectedValueOnce(new Error("Not owned"));
    await expect(expenseCategoryFilters(7, { businessProfileId: 19, categoryStatus: "determined" })).rejects.toThrow("Not owned");
    expect(categories).not.toHaveBeenCalled();
  });

  it("keeps both spellings of the placeholder out of cost filters", async () => {
    const scope = { businessProfileId: 19 };
    expect((await expenseCategoryFilters(7, { ...scope, categoryStatus: "undetermined" })).categoryIds).toEqual([1, 2]);
    expect((await expenseCategoryFilters(7, { ...scope, categoryStatus: "determined" })).categoryIds).toEqual([3, 4]);
    expect((await expenseCategoryFilters(7, { ...scope, costBehavior: "VARIABLE" })).fallbackCostIds).toEqual([4]);
    expect(categories).toHaveBeenCalledWith(expect.objectContaining({ where: scope }));
  });

  it("uses a legacy default only when the transaction has no saved cost type", async () => {
    const filters = { businessProfileId: 19, costBehavior: "FIXED" as const };
    const where = searchExpenseWhere({ ...filters, ...await expenseCategoryFilters(7, filters) });
    expect(where.AND).toEqual(expect.arrayContaining([
      { categoryId: { in: [3, 4] } },
      { OR: [{ costBehaviorSnapshot: "FIXED" }, { costBehaviorSnapshot: null, categoryId: { in: [3] } }] },
    ]));
  });

  it("finds undetermined costs without including missing categories or overriding a saved decision", async () => {
    categories.mockResolvedValueOnce([
      { id: 1, name: "Uncategorized", costBehavior: "UNCLASSIFIED" },
      { id: 2, name: "Rent", costBehavior: "UNCLASSIFIED", costBehaviorIsManual: true },
      { id: 3, name: "Electricity", costBehavior: "UNCLASSIFIED", costBehaviorIsManual: false },
    ]);
    const filters = { businessProfileId: 19, costBehavior: "UNCLASSIFIED" as const };
    const where = searchExpenseWhere({ ...filters, ...await expenseCategoryFilters(7, filters) });
    expect(where.AND).toEqual(expect.arrayContaining([
      { categoryId: { in: [2, 3] } },
      { OR: [{ costBehaviorSnapshot: "UNCLASSIFIED" }, { costBehaviorSnapshot: null, categoryId: { in: [2] } }] },
    ]));
  });

  it("records a single cost correction in history without changing the category", async () => {
    const row = { date: new Date("2026-12-01"), description: "Rent", categoryId: 3,
      amount: new Prisma.Decimal(500), costBehaviorSnapshot: "FIXED" };
    expect(await recordChanges(prisma, 19, row, { ...row, costBehaviorSnapshot: "VARIABLE" }))
      .toEqual([{ field: "costType", from: "Fixed", to: "Variable" }]);
    expect(await recordChanges(prisma, 19, row, { ...row, costBehaviorSnapshot: "UNCLASSIFIED" }))
      .toEqual([{ field: "costType", from: "Fixed", to: "Undetermined" }]);
    expect(await recordChanges(prisma, 19, row, row)).toEqual([]);
  });
});
