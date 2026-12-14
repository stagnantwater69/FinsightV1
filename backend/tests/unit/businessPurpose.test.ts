import { describe, expect, it, vi } from "vitest";
import { createImportCategoriser } from "../../src/lib/importCategoriser";
import { businessContextOf, categoriseReceiptLines } from "../../src/lib/itemCategoriser";
import { starterCategoriesFor } from "../../src/lib/starterCategories";
import { persistCategorisedItems, type ReceiptCategorisationDb } from "../../src/services/receiptScan/categorisation";

describe("the business type entered during setup", () => {
  it.each([
    ["Café", "food"],
    ["Laundry shop", "services"],
    ["Printing shop", "services"],
    ["Barber shop", "services"],
    ["Food wholesale distributor", "reseller"],
    ["Online tutoring", "services"],
  ])("recognises %s as %s", (type, context) => {
    expect(businessContextOf(type)).toBe(context);
  });

  it.each([
    ["Laundry shop", "Laundry detergent", "cleaning_supplies"],
    ["Hair salon", "Shampoo", "store_supplies"],
    ["Printing shop", "Bond paper A4", "printing_supplies"],
  ])("recognises the supplies a %s uses for its work", (businessType, name, key) => {
    const [pick] = categoriseReceiptLines([{ name, quantity: 1 }], { businessType, vendor: null });
    expect(pick).toMatchObject({ key, kind: "business", confidence: "medium" });
    expect(starterCategoriesFor(businessType).map((entry) => entry.key)).toContain(key);
  });

  it.each([
    ["Hair salon", "Toothpaste", "personal_care"],
    ["Clothing boutique", "T-shirt", "inventory"],
    ["Services", "T-shirt", "clothing"],
    ["Hardware store", "Hammer", "inventory"],
    ["Repair shop", "Hammer", "tools"],
    ["Online selling", "Courier pouches", "packaging_materials"],
    ["School supplies store", "Ballpen", "inventory"],
    ["Agri supply store", "Urea fertilizer 50kg", "inventory"],
    ["Farm", "Urea fertilizer 50kg", "raw_materials"],
  ])("files %s purchases of %s under %s", (businessType, name, key) => {
    const [pick] = categoriseReceiptLines([{ name, quantity: 12 }], { businessType, vendor: null });
    expect(pick?.key).toBe(key);
  });

  it("distinguishes a coffee supplier from a restaurant", () => {
    const [beans] = categoriseReceiptLines([{ name: "Coffee Beans 1kg", quantity: 1 }], {
      businessType: "Café", vendor: "Cebu Coffee Supplies",
    });
    const [lunch] = categoriseReceiptLines([{ name: "Chicken with rice", quantity: 1 }], {
      businessType: "Café", vendor: "Jollibee Banilad",
    });
    expect(beans).toMatchObject({ key: "raw_materials", confidence: "medium" });
    expect(lunch?.key).toBe("business_meals");
  });
});

describe("purpose on individual lines", () => {
  it.each([
    ["Fresh milk pangbenta", "inventory"],
    ["Rice para sa bahay", "groceries"],
    ["Fresh milk para sa staff", "business_meals"],
    ["Fresh milk not for staff", "raw_materials"],
  ])("reads %s as %s", (name, key) => {
    const [pick] = categoriseReceiptLines([{ name, quantity: 1 }], { businessType: "Food business", vendor: null });
    expect(pick?.key).toBe(key);
  });

  it("keeps a home office distinct from personal groceries", () => {
    const [pick] = categoriseReceiptLines([{ name: "Coffee for home office", quantity: 1 }], {
      businessType: "Food business", vendor: null,
    });
    expect(pick?.key).not.toBe("groceries");
  });

  it("leaves contradictory purposes for review", () => {
    const [pick] = categoriseReceiptLines([{ name: "Fresh milk for staff and for resale", quantity: 1 }], {
      businessType: "Food business", vendor: null,
    });
    expect(pick === null || pick?.confidence === "low").toBe(true);
  });

  it("leaves imported rows with conflicting purposes for review", () => {
    const categories = ["Inventory", "Business Meals"].map((name, i) => ({ id: i + 1, name }));
    const imports = createImportCategoriser({ businessType: "Food business", categories, history: [] });
    expect(imports.decide(null, "Fresh milk for staff and for resale")).toMatchObject({
      source: "none", confidence: "low",
    });
  });

  it("does not read a negated resale instruction as an inventory label on an unknown product", () => {
    const categories = [{ id: 1, name: "Inventory" }];
    const imports = createImportCategoriser({ businessType: "Food business", categories, history: [] });
    expect(imports.decide(null, "ZX-8 not for resale").name).not.toBe("Inventory");
  });

  it("distinguishes purchases of the same product on a single receipt", () => {
    const lines = ["Fresh milk", "Fresh milk for resale", "Fresh milk for staff", "Fresh milk not for resale"]
      .map((name) => ({ name, quantity: 1 }));
    const decisions = categoriseReceiptLines(lines, { businessType: "Food business", vendor: "Metro Supermarket" });
    expect(decisions.map((pick) => pick?.key)).toEqual(["raw_materials", "inventory", "business_meals", "raw_materials"]);
  });

  it("keeps personal and operating expenses separate from a store's bulk restock", () => {
    const lines = ["Rice for home", "Detergent for store use", "Coke 1.5L"].map((name) => ({ name, quantity: 6 }));
    const decisions = categoriseReceiptLines(lines, { businessType: "Sari-sari store", vendor: "Gaisano" });
    expect(decisions.map((pick) => pick?.key)).toEqual(["groceries", "cleaning_supplies", "inventory"]);
  });

  it("reuses the café's starter category for imported ingredients", () => {
    const categories = starterCategoriesFor("Café").map(({ name }, id) => ({ id: id + 1, name }));
    const imports = createImportCategoriser({ businessType: "Café", categories, history: [] });
    expect(imports.decide(null, "Coffee Beans 1kg", "Cebu Coffee Supplies")).toMatchObject({
      name: "Ingredients", isNew: false, source: "suggested", confidence: "medium",
    });
  });

  it("keeps file, owner rule and confirmed history ahead of inferred purpose, in that order", () => {
    const description = "Fresh milk for resale";
    const categories = ["Promotions", "Kitchen", "Cold drinks", "Inventory"].map((name, i) => ({ id: i + 1, name }));
    const history = [{ description, vendor: "Market", categoryId: 3, categoryName: "Cold drinks" }];
    const input = { businessType: "Food business", categories, history };
    const rules = [{ kind: "item", matchKey: "fresh milk for resale", categoryId: 2, categoryName: "Kitchen" }];
    const imports = createImportCategoriser({ ...input, rules });
    expect(imports.decide("Promotions", description, "Market")).toMatchObject({ source: "file", name: "Promotions" });
    expect(imports.decide(null, description, "Market")).toMatchObject({ source: "rule", name: "Kitchen" });
    expect(createImportCategoriser(input).decide(null, description, "Market")).toMatchObject({
      source: "history", name: "Cold drinks",
    });
  });
});

describe("stock patterns by product class", () => {
  it("stores both possible purposes on an undecided receipt line alongside ingredient and staff purchases", async () => {
    const businessProfileId = 7;
    const categories = ["Ingredients", "Inventory", "Business Meals", "Uncategorized"]
      .map((name, i) => ({ id: i + 1, name, businessProfileId }));
    const history = Array.from({ length: 10 }, () => ({
      name: "Coke 1.5L", category: categories[1], receiptScan: { extractedVendor: "Metro" }, expenseRecord: null,
    }));
    const createMany = vi.fn();
    const db = {
      businessProfile: { findUnique: vi.fn().mockResolvedValue({ type: "Food business" }) },
      expenseCategory: { findMany: vi.fn().mockResolvedValue(categories), findFirst: vi.fn().mockResolvedValue(categories[3]) },
      categoryRule: { findMany: vi.fn().mockResolvedValue([]) },
      receiptScanItem: {
        deleteMany: vi.fn(), createMany,
        findMany: vi.fn().mockResolvedValueOnce(history).mockResolvedValueOnce([]),
      },
    } as unknown as ReceiptCategorisationDb;
    const items = ["Fresh milk", "Fresh milk for staff and for resale", "Fresh milk for staff"]
      .map((name) => ({ name, quantity: 1, unitPrice: 90, amount: 90 }));
    await persistCategorisedItems(businessProfileId, 12, items, "Metro", false, [], [], db);
    expect(createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({ categoryId: 1 }),
        expect.objectContaining({
          categoryId: 4,
          evidence: expect.objectContaining({
            categorisation: expect.objectContaining({
              alternatives: expect.arrayContaining([
                expect.objectContaining({ categoryId: 2, categoryName: "Inventory" }),
                expect.objectContaining({ categoryId: 3, categoryName: "Business Meals" }),
              ]),
            }),
          }),
        }),
        expect.objectContaining({ categoryId: 3 }),
      ],
    });
  });

  function forStock(description: string) {
    const categories = ["Inventory", "Ingredients", "Cleaning Supplies"].map((name, i) => ({ id: i + 1, name }));
    const history = Array.from({ length: 10 }, () => ({ description, vendor: "Metro", categoryId: 1, categoryName: "Inventory" }));
    return createImportCategoriser({ businessType: "Food business", categories, history });
  }

  it("keeps ingredients and operating costs separate from bottled drinks sold as stock", () => {
    const imports = forStock("Coke 1.5L");
    expect(imports.decide(null, "Flour 1kg")).toMatchObject({ name: "Ingredients", isNew: false });
    expect(imports.decide(null, "Dishwashing liquid")).toMatchObject({ name: "Cleaning Supplies", isNew: false });
  });

  it("suggests stock cautiously for an unfamiliar staple when the business resells other staples", () => {
    expect(forStock("Rice 5kg").decide(null, "Flour 1kg")).toMatchObject({
      name: "Inventory", confidence: "low", source: "suggested",
    });
  });
});
