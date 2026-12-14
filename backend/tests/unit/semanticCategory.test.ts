import { describe, expect, it, vi } from "vitest";
import { categoryFeatures } from "../../src/lib/categoryModelFeatures";
import { categoryFromMeaning, predictCategory } from "../../src/lib/categoryModel";
import { categoryFromSemanticHistory } from "../../src/lib/categoryHistory";
import { createImportCategoriser } from "../../src/lib/importCategoriser";
import { businessUseOf, categoriseReceiptLines } from "../../src/lib/itemCategoriser";
import { taxonomyKeyForName } from "../../src/lib/expenseTaxonomy";
import { persistCategorisedItems, type ReceiptCategorisationDb } from "../../src/services/receiptScan/categorisation";

const cafe = businessUseOf("Cafe");
const vendor = "Depot A";
const categories = [{ id: 11, name: "Inventory" }, { id: 12, name: "Ingredients" }];
const history = ["IslaFresh fresh milk 1L", "IslaFresh sariwang gatas 1L", "IslaFresh fresh milk 500ml"]
  .map((description) => ({ description, categoryId: 11, categoryName: "Inventory", vendor }));
const next = "IslaFresh preskong gatas 250ml";

describe("local concept model", () => {
  it("shares a dairy feature across different labels without assuming a universal use", () => {
    for (const name of ["Bituin fresh milk", "Bituin gatas", "Bituin barista blend"]) {
      expect(categoryFeatures(name, cafe).tags.has("dairy")).toBe(true);
    }
    const name = "MilkoPro Barista Blend 1L";
    const pick = (businessType: string) => categoriseReceiptLines([{ name, quantity: 1 }], { businessType, vendor: null })[0];
    expect(pick("Coffee kiosk")?.key).toBe("raw_materials");
    expect(pick("Mini grocery")?.key).toBe("inventory");
    expect(pick("Accounting firm")?.confidence).toBe("low");
    expect(categoryFromMeaning(name, businessUseOf("Accounting firm"))).toBeNull();
  });

  it("distinguishes a ledger category from a generic mention of equipment", () => {
    const importer = createImportCategoriser({
      categories: [{ id: 5, name: "Tools and Machinery" }], history: [], businessType: "Handicrafts maker",
    });
    expect(importer.decide(null, "Tools and Machinery").confidence).toBe("medium");
    expect(importer.decide(null, "Machinery on site").confidence).toBe("low");
    expect(importer.decide(null, "Workshop tools log").source).toBe("none");
    expect(categoriseReceiptLines([{ name: "Workshop tools log", quantity: 1 }],
      { businessType: "Handicrafts maker", vendor: null })[0]).toBeNull();
    expect(importer.decide("Tools", "Workshop tools log").confidence).toBe("high");
  });

  it("never treats the size of stationery as a legal service", () => {
    const pick = categoriseReceiptLines([{ name: "Yellow pad legal size", quantity: 1 }],
      { businessType: "Legal office", vendor: null })[0];
    expect(pick).toMatchObject({ key: "office_supplies", confidence: "medium" });
  });

  it.each(["Parcel delivery status", "Equipment serial 209", "Printer page counter reading",
    "Opening stock count", "Shipping address for pickup", "Free delivery today"])(
    "does not infer a purchase from %s", (description) => {
      expect(categoryFromMeaning(description, businessUseOf("Grocery"), "Courier Services")).toBeNull();
    },
  );

  it("makes a close contest abstain even when a supplier agrees", () => {
    const features = categoryFeatures("Mainspring milk", cafe, "Dairy Depot");
    const weights = { "c:dairy": [0, 250, 1, 245], "v:dairy": [1, 12] };
    expect(predictCategory(features, { classes: ["inventory", "raw_materials"], weights })).toBeNull();
  });

  it.each(["Unknown 800", "Large blue", "XQ-73", "Green medium", "Assorted supplies", "Utan", "12 PCS", "Item #31"])(
    "requires actual product evidence for %s", (name) => {
      expect(categoryFromMeaning(name, cafe, "Milk Coffee Dairy Ingredients")).toBeNull();
    },
  );

  it.each([
    ["Quickship parcel to customer", "transport"],
    ["Midyear renewal sa lisensya para sa cafe", "licenses"],
    ["Promote video chili crisp launch", "advertising"],
    ["Milkopro almond oat drink 1L", "raw_materials"],
  ])("uses the model locally for %s", (name, expected) => {
    const received = categoriseReceiptLines([{ name, quantity: 1 }], { businessType: "Cafe", vendor: null })[0];
    expect(received).toMatchObject({ semantic: true, key: expected });
    const importer = createImportCategoriser({ categories: [], history: [], businessType: "Cafe" });
    const decision = importer.decide(null, name);
    expect(taxonomyKeyForName(decision.name)).toBe(expected);
    expect(decision.confidence).not.toBe("high");
    expect(importer.decide("Owner category", name).source).toBe("file");
  });

  it.each(["NO WARRANTY FOR WATER DAMAGE", "Processed by: Nena", "Training mode no sale",
    "TOTAL SALE INCLUSIVE OF VAT", "Claim stub 002844", "FREE WIFI FOR CUSTOMERS"])("ignores %s", (name) => {
    const read = createImportCategoriser({ categories, history: [], businessType: "Grocery" });
    expect(read.decide(null, name, "Water Station").source).toBe("none");
  });

  it("preserves conflicting purpose and household wording", () => {
    const read = createImportCategoriser({ categories, history: [], businessType: "Cafe" });
    expect(read.decide(null, "Milk for staff and for resale").source).toBe("none");
    expect(read.decide(null, "Fresh milk for my family").name).not.toBe("Ingredients");
    expect(read.decide(null, "Coffee beans for resale").name).toBe("Inventory");
  });
});

describe("confirmed descriptions across languages", () => {
  it("requires three consistent, accessible, vendor-specific confirmations", () => {
    const reader = createImportCategoriser({ categories, history, businessType: "Cafe" });
    expect(reader.decide(null, next, vendor)).toMatchObject({ source: "history", confidence: "low", name: "Inventory" });
    expect(reader.decide(null, next, "Elsewhere").source).not.toBe("history");
    expect(createImportCategoriser({ categories: categories.slice(1), history, businessType: "Cafe" })
      .decide(null, next, vendor).source).not.toBe("history");
    expect(categoryFromSemanticHistory(history.slice(0, 2), next, vendor)).toBeNull();
    expect(categoryFromSemanticHistory([...history, { ...history[0]!, categoryId: 12 }], next, vendor)).toBeNull();
    expect(categoryFromSemanticHistory(history, next)).toBeNull();
    expect(categoryFromSemanticHistory(history, "Mira preskong gatas", vendor)).toBeNull();
    expect(categoryFromSemanticHistory(history, next + " for staff", vendor)).toBeNull();
    expect(categoryFromSemanticHistory(history.map((row) => ({ ...row, categoryName: "Groceries" })), next, vendor)).toBeNull();
  });

  it("recognizes equivalent bills without extending the match to a different service", () => {
    const records = ["Electric bill", "Bayad sa kuryente", "Bill ng kuryente"].map((description) =>
      ({ description, categoryName: "Operating costs", categoryId: 41, vendor }));
    expect(categoryFromSemanticHistory(records, "Bayad sa kurente", vendor)?.categoryId).toBe(41);
    expect(categoryFromSemanticHistory(records, "Bayad sa tubig", vendor)).toBeNull();
  });

  it("preserves the tentative choice and the competing role for receipt review", async () => {
    const owned = categories.map((category) => ({ ...category, businessProfileId: 6 }));
    const createMany = vi.fn();
    const db = {
      businessProfile: { findUnique: vi.fn().mockResolvedValue({ type: "Cafe" }) },
      expenseCategory: { findMany: vi.fn().mockResolvedValue(owned) },
      categoryRule: { findMany: vi.fn().mockResolvedValue([]) },
      receiptScanItem: {
        deleteMany: vi.fn(), createMany,
        findMany: vi.fn().mockResolvedValueOnce(history.map(({ description }) => ({
          name: description, category: owned[0], receiptScan: { extractedVendor: vendor }, expenseRecord: null,
        }))).mockResolvedValueOnce([]),
      },
    } as unknown as ReceiptCategorisationDb;
    await persistCategorisedItems(6, 101, [{ name: next, quantity: 1, amount: 15, unitPrice: 15 }], vendor, false, [], [], db);
    expect(createMany.mock.calls[0]?.[0].data[0]).toMatchObject({
      categoryId: 11, evidence: { categorisation: {
        confidence: "low", source: "history", alternatives: [expect.objectContaining({ categoryId: 12 })],
      } },
    });
  });
});
