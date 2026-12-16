import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../../src/config/prisma";
import * as categories from "../../src/services/expenseCategory.service";
import { disconnectDb, makeOwnerWithProfile, resetDb } from "../setup/testDb";

// Owners pick categories from FinSight's list; they cannot type or rename them.

let owner: Awaited<ReturnType<typeof makeOwnerWithProfile>>;

beforeEach(async () => {
  await resetDb();
  owner = await makeOwnerWithProfile({ name: "Kape Corner" }, ["Inventory", "Utilities"]);
});

afterAll(disconnectDb);

describe("FinSight's category list", () => {
  it("refuses a name that is not on the list and creates nothing", async () => {
    await expect(
      categories.createCategory(owner.user.id, { businessProfileId: owner.profile.id, name: "asdfgh" }),
    ).rejects.toMatchObject({ status: 400, code: "CATEGORY_NOT_IN_LIST" });
    expect(await prisma.expenseCategory.count({ where: { businessProfileId: owner.profile.id } })).toBe(2);
  });

  it("turns on a list category under its standard name, once", async () => {
    const first = await categories.createCategory(owner.user.id, { businessProfileId: owner.profile.id, name: "lpg" });
    const again = await categories.createCategory(owner.user.id, { businessProfileId: owner.profile.id, name: "Cooking Gas (LPG)" });
    expect(first).toMatchObject({ name: "Cooking Gas (LPG)", group: "Utilities" });
    expect(again.id).toBe(first.id);
  });

  it("reuses the business's existing category under another of its names", async () => {
    const electricity = await categories.createCategory(owner.user.id, { businessProfileId: owner.profile.id, name: "Electricity" });
    expect(electricity.id).toBe(owner.categories.Utilities);
  });

  it("refuses a rename but still saves the owner's fixed or variable choice", async () => {
    const id = owner.categories.Inventory!;
    await expect(categories.updateCategory(owner.user.id, id, { name: "Gibberish" }))
      .rejects.toMatchObject({ status: 400, code: "CATEGORY_RENAME_NOT_ALLOWED" });
    // Older app builds resend the unchanged name alongside the cost type.
    const updated = await categories.updateCategory(owner.user.id, id, { name: "Inventory", costBehavior: "FIXED" });
    expect(updated).toMatchObject({ name: "Inventory", costBehavior: "FIXED", costBehaviorSetBy: "owner" });
  });

  it("serves the list with Utilities as its own group", () => {
    const catalog = categories.categoryCatalog();
    expect(catalog).toHaveLength(47);
    expect(catalog.filter((entry) => entry.group === "Utilities").map((entry) => entry.name))
      .toEqual(["Electricity", "Water Expenses", "Internet and Telecommunications", "Cooking Gas (LPG)"]);
    expect(catalog.find((entry) => entry.key === "platform_fees")).toMatchObject({ group: "Operating Expenses", kind: "business" });
  });

  it("lists each category with its report group, and none for Uncategorized", async () => {
    await prisma.expenseCategory.create({ data: { businessProfileId: owner.profile.id, name: "Uncategorized" } });
    const listed = await categories.listCategories(owner.user.id, owner.profile.id);
    expect(Object.fromEntries(listed.map((category) => [category.name, category.group]))).toEqual({
      Inventory: "Inventory and Products",
      Utilities: "Utilities",
      Uncategorized: null,
    });
  });
});
