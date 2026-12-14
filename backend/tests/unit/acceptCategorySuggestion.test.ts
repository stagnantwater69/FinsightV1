import { beforeEach, describe, expect, it, vi } from "vitest";

const { transaction, lock, findMany, create } = vi.hoisted(() => ({
  transaction: vi.fn(), lock: vi.fn(), findMany: vi.fn(), create: vi.fn(),
}));
vi.mock("../../src/config/prisma", () => ({ prisma: { $transaction: transaction } }));

import { acceptSuggestionSchema } from "../../src/controllers/expenseCategory.controller";
import { acceptCategorySuggestion } from "../../src/services/expenseCategory.service";

const input = { businessProfileId: 42, categoryKey: "water" };
const category = {
  id: 91, businessProfileId: 42, name: "Water Expenses", createdAt: new Date(),
  description: null, costBehavior: "VARIABLE", costBehaviorIsManual: false,
};

beforeEach(() => {
  vi.resetAllMocks();
  transaction.mockImplementation((run) => run({ $queryRaw: lock, expenseCategory: { findMany, create } }));
  lock.mockResolvedValue([{ type: "Laundry shop" }]);
  findMany.mockResolvedValue([]);
  create.mockResolvedValue(category);
});

describe("accepting a category proposal", () => {
  it("accepts only a profile ID and taxonomy key", () => {
    expect(acceptSuggestionSchema.parse(input)).toEqual(input);
    for (const invalid of [{ ...input, name: "Custom" }, { ...input, categoryKey: "" }, { ...input, businessProfileId: 0 }]) {
      expect(acceptSuggestionSchema.safeParse(invalid).success).toBe(false);
    }
  });

  it.each(["groceries", "not_a_category", "__proto__"])("rejects %s before any write", async (categoryKey) => {
    await expect(acceptCategorySuggestion(4, { ...input, categoryKey })).rejects.toMatchObject({ status: 400 });
    expect(create).not.toHaveBeenCalled();
  });

  it("stops before looking up categories when the owner cannot access the profile", async () => {
    lock.mockResolvedValue([]);
    await expect(acceptCategorySuggestion(4, input)).rejects.toMatchObject({ status: 404 });
    expect(findMany).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it("reuses an owner's alias without changing the chosen cost type", async () => {
    findMany.mockResolvedValue([{ ...category, name: "Water Bill", costBehavior: "FIXED", costBehaviorIsManual: true }]);
    expect(await acceptCategorySuggestion(4, input)).toMatchObject({
      id: 91, name: "Water Bill", costBehavior: "FIXED", costBehaviorSetBy: "owner",
    });
    expect(create).not.toHaveBeenCalled();
  });

  it("creates a dedicated category alongside a broader category in the same profile", async () => {
    findMany.mockResolvedValue([{ ...category, id: 43, name: "Electricity and Utilities" }]);
    expect(await acceptCategorySuggestion(4, input)).toMatchObject({
      id: 91, businessProfileId: 42, name: "Water Expenses", kind: "business", costBehaviorSetBy: "finsight",
    });
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { businessProfileId: 42 } }));
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ businessProfileId: 42, name: "Water Expenses", costBehaviorIsManual: false }),
    }));
  });
});
