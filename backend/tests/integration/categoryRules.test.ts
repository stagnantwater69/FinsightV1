import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../../src/config/prisma";
import { deleteCategoryRule, listCategoryRules, saveCategoryRules } from "../../src/services/categoryRule.service";
import { suggestCategoryForDescription } from "../../src/services/ai.service";
import { previewCsvForProfile } from "../../src/services/csvImport.service";
import { persistCategorisedItems } from "../../src/services/receiptScan/categorisation";
import { disconnectDb, makeOwnerWithProfile, resetDb } from "../setup/testDb";

let owner: Awaited<ReturnType<typeof makeOwnerWithProfile>>;
beforeEach(async () => { await resetDb(); owner = await makeOwnerWithProfile(); });
afterEach(() => vi.unstubAllGlobals());
afterAll(disconnectDb);

describe("owner category rules", () => {
  it("saves one rule per item, replacing the old category, and lists it", async () => {
    await saveCategoryRules(owner.user.id, owner.profile.id, [{ kind: "item", text: " Coke 1.5L ", categoryId: owner.categories.Inventory! }]);
    await saveCategoryRules(owner.user.id, owner.profile.id, [{ kind: "item", text: "COKE 1.50 l", categoryId: owner.categories.Utilities! }]);

    const rules = await listCategoryRules(owner.user.id, owner.profile.id);
    expect(rules).toEqual([expect.objectContaining({ kind: "item", label: "COKE 1.50 l", categoryName: "Utilities" })]);
  });

  it("refuses another business's profile, categories and rules", async () => {
    const other = await makeOwnerWithProfile();
    const [rule] = await saveCategoryRules(owner.user.id, owner.profile.id, [{ kind: "vendor", text: "Meralco", categoryId: owner.categories.Utilities! }]);

    await expect(listCategoryRules(other.user.id, owner.profile.id)).rejects.toMatchObject({ status: 404 });
    await expect(saveCategoryRules(other.user.id, other.profile.id, [{ kind: "vendor", text: "Meralco", categoryId: owner.categories.Utilities! }]))
      .rejects.toMatchObject({ status: 404 });
    await expect(deleteCategoryRule(other.user.id, other.profile.id, rule!.id)).rejects.toMatchObject({ status: 404 });
    expect(await prisma.categoryRule.count()).toBe(1);

    await deleteCategoryRule(owner.user.id, owner.profile.id, rule!.id);
    expect(await prisma.categoryRule.count()).toBe(0);
  });

  it("refuses a rule with nothing to match, or a key too long to store", async () => {
    await expect(saveCategoryRules(owner.user.id, owner.profile.id, [{ kind: "item", text: "--", categoryId: owner.categories.Inventory! }]))
      .rejects.toMatchObject({ status: 400 });
    await expect(saveCategoryRules(owner.user.id, owner.profile.id, [{ kind: "item", text: "a1".repeat(127), categoryId: owner.categories.Inventory! }]))
      .rejects.toMatchObject({ status: 400 });
  });

  it("answers Suggest from a rule without asking the model", async () => {
    const fetchMock = vi.fn(async () => { throw new Error("must not call out"); });
    vi.stubGlobal("fetch", fetchMock);
    await saveCategoryRules(owner.user.id, owner.profile.id, [{ kind: "vendor", text: "ZX Trading", categoryId: owner.categories.Utilities! }]);

    expect(await suggestCategoryForDescription(owner.user.id, owner.profile.id, "ZX-9 gizmo kit", "zx trading"))
      .toMatchObject({ categoryId: owner.categories.Utilities, source: "rule", alternatives: [] });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fills a blank CSV category from a rule", async () => {
    await saveCategoryRules(owner.user.id, owner.profile.id, [{ kind: "item", text: "ZX-9 gizmo kit", categoryId: owner.categories.Utilities! }]);
    const result = await previewCsvForProfile(owner.user.id, owner.profile.id, Buffer.from("Date,Description,Amount\n2026-09-01,ZX-9 Gizmo Kit,100"), {
      recordType: "expense", columnMapping: { date: "Date", description: "Description", amount: "Amount" },
    });

    expect(result.categorySuggestions).toEqual([{ row: 2, categoryId: owner.categories.Utilities, categoryName: "Utilities", source: "rule" }]);
  });

  it("matches an item and vendor rule only when both inputs match", async () => {
    const fetchMock = vi.fn(async () => { throw new Error("must not call out"); });
    vi.stubGlobal("fetch", fetchMock);
    const [scoped] = await saveCategoryRules(owner.user.id, owner.profile.id, [
      { kind: "itemVendor", text: "Coke 1.5L", vendor: "Puregold", categoryId: owner.categories.Inventory! },
      { kind: "item", text: "Coke 1.5L", categoryId: owner.categories.Utilities! },
    ]);
    expect(scoped).toMatchObject({ kind: "itemVendor", label: "Coke 1.5L from Puregold" });
    expect(await suggestCategoryForDescription(owner.user.id, owner.profile.id, "COKE 1.50 l", " puregold "))
      .toMatchObject({ categoryId: owner.categories.Inventory, source: "rule" });
    expect(await suggestCategoryForDescription(owner.user.id, owner.profile.id, "COKE 1.50 l", "Other store"))
      .toMatchObject({ categoryId: owner.categories.Utilities, source: "rule" });
    const preview = await previewCsvForProfile(owner.user.id, owner.profile.id, Buffer.from(
      "Date,Description,Amount,Vendor\n2026-09-01,Coke 1.5L,100,Puregold\n2026-09-02,Coke 1.5L,100,Other store",
    ), { recordType: "expense", columnMapping: { date: "Date", description: "Description", amount: "Amount", vendor: "Vendor" } });
    expect(preview.categorySuggestions).toEqual([
      { row: 2, categoryId: owner.categories.Inventory, categoryName: "Inventory", source: "rule" },
      { row: 3, categoryId: owner.categories.Utilities, categoryName: "Utilities", source: "rule" },
    ]);

    const scan = await prisma.receiptScan.create({ data: {
      businessProfileId: owner.profile.id, imageFile: "private/category-rule-receipt.jpg",
    } });
    const receiptItem = { name: "Coke 1.5L", quantity: 1, unitPrice: 100, amount: 100 };
    const sameVendor = await persistCategorisedItems(owner.profile.id, scan.id, [receiptItem], "Puregold");
    expect(sameVendor).toEqual([expect.objectContaining({
      categoryId: owner.categories.Inventory,
      evidence: expect.objectContaining({ categorisation: expect.objectContaining({ source: "rule" }) }),
    })]);
    const differentVendor = await persistCategorisedItems(owner.profile.id, scan.id, [receiptItem], "Other store");
    expect(differentVendor[0]?.categoryId).toBe(owner.categories.Utilities);
    expect(await prisma.expenseRecord.count({ where: { businessProfileId: owner.profile.id } })).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("offers the owner's other choice for the item as an alternative to Suggest's pick", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("must not call out"); }));
    const saved = (categoryId: number) => prisma.expenseRecord.create({ data: {
      businessProfileId: owner.profile.id, categoryId, description: "ZX-9 gizmo kit", date: new Date("2026-09-01"), amount: 100, source: "MANUAL_ENTRY",
    } });
    await saved(owner.categories.Inventory!);
    await saved(owner.categories.Utilities!);

    expect(await suggestCategoryForDescription(owner.user.id, owner.profile.id, "ZX-9 gizmo kit")).toEqual({
      categoryId: owner.categories.Utilities, categoryName: "Utilities", source: "history",
      alternatives: [{ categoryId: owner.categories.Inventory, categoryName: "Inventory", reason: "You filed this item here before." }],
    });
  });

  it("offers what the words say beside a pick from history", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("must not call out"); }));
    const owned = await makeOwnerWithProfile({}, ["Utilities", "Internet"]);
    await prisma.expenseRecord.create({ data: {
      businessProfileId: owned.profile.id, categoryId: owned.categories.Utilities!, description: "PLDT internet subscription",
      date: new Date("2026-09-01"), amount: 1699, source: "MANUAL_ENTRY",
    } });

    expect(await suggestCategoryForDescription(owned.user.id, owned.profile.id, "PLDT internet subscription")).toEqual({
      categoryId: owned.categories.Utilities, categoryName: "Utilities", source: "history",
      alternatives: [{ categoryId: owned.categories.Internet, categoryName: "Internet", reason: "Fits what this item is." }],
    });
  });
});
