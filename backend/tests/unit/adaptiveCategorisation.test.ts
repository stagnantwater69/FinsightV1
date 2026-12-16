import { describe, expect, it, vi } from "vitest";
import { categoriseReceiptLines } from "../../src/lib/itemCategoriser";
import { createImportCategoriser } from "../../src/lib/importCategoriser";
import { taxonomyKeyForName } from "../../src/lib/expenseTaxonomy";
import { persistCategorisedItems, type ReceiptCategorisationDb } from "../../src/services/receiptScan/categorisation";

const vendor = "Market A";
const products = ["IslaMix mango syrup 1L", "IslaMix vanilla syrup 500ml", "IslaMix peach syrup 1L"];
const history = products.map((description) => ({ description, vendor, categoryId: 8, categoryName: "Drink mixes" }));
const name = "IslaMix caramel syrup 250ml";
const categories = [{ id: 8, name: "Drink mixes" }, { id: 9, name: "Ingredients" }];

describe("profile-specific evidence", () => {
  it("uses the same vendor for a recurring variant, without overriding explicit input", () => {
    const importer = createImportCategoriser({ categories, history, businessType: "Cafe" });
    expect(importer.decide(null, name, vendor)).toMatchObject({ source: "history", confidence: "low", name: "Drink mixes" });
    expect(importer.decide(null, name, "Market B").source).not.toBe("history");
    expect(importer.decide(null, name + " for staff", vendor).source).not.toBe("history");
    expect(importer.decide("Store Supplies", name, vendor).source).toBe("file");
    const other = createImportCategoriser({ categories: categories.slice(1), history, businessType: "Cafe" });
    expect(other.decide(null, name, vendor).source).not.toBe("history");
  });

  it("stores a recurring match as tentative with the independent receipt alternative", async () => {
    const owned = categories.map((c) => ({ ...c, businessProfileId: 6 }));
    const past = products.map((name) => ({
      name, category: owned[0], receiptScan: { extractedVendor: vendor }, expenseRecord: null,
    }));
    const createMany = vi.fn();
    const db = {
      businessProfile: { findUnique: vi.fn().mockResolvedValue({ type: "Cafe" }) },
      expenseCategory: { findMany: vi.fn().mockResolvedValue(owned) },
      categoryRule: { findMany: vi.fn().mockResolvedValue([]) },
      receiptScanItem: {
        deleteMany: vi.fn(), createMany,
        findMany: vi.fn().mockResolvedValueOnce(past).mockResolvedValueOnce([]),
      },
    } as unknown as ReceiptCategorisationDb;
    await persistCategorisedItems(6, 11, [{ name, quantity: 1, amount: 5, unitPrice: 5 }], vendor, false, [], [], db);
    expect(createMany.mock.calls[0]?.[0].data[0]).toMatchObject({
      categoryId: 8, evidence: { categorisation: {
        confidence: "low", source: "history", alternatives: [expect.objectContaining({ categoryId: 9 })],
      } },
    });
  });
});

describe("purchase evidence before shop guesses", () => {
  it.each([
    ["Pump No. 6", "Petron"], ["Odometer 17342 km", "Shell"], ["Discount total 100.50", "Watsons"],
    ["Points earned on this purchase 20", "Metro Supermarket"], ["Balance carried forward 10.00", "Globe Telecom"],
    ["Previous balance forwarded 203.45", "MCWD"], ["Employee ID 0007", "Mercury Drug"],
    ["Meter reading 0442", "Meralco"], ["Vehicle plate no ABC 501", "Petron"],
    ["Reward points balance 100", "National Book Store"], ["Student ID: 1700", null],
    ["Uli sa customer 2 ka empty bottles", null], ["Timbang sa ani 250kg", null],
    ["Receipt No 5578", "Ace Hardware"], ["Wallet balance 315.20", "Smart Communications"],
    ["Reprint of receipt", "Jollibee"], ["GCash ref #984248120", "Globe Telecom"],
  ])("ignores %s", (name, vendor) => {
    const businessType = "Grocery";
    expect(categoriseReceiptLines([{ name, quantity: 1 }], { businessType, vendor })[0]).toBeNull();
    const importer = createImportCategoriser({ history: [], categories, businessType });
    expect(importer.decide(null, name, vendor).source).toBe("none");
    expect(importer.decide("Store Supplies", name, vendor).source).toBe("file");
  });

  it.each([
    ["Patisserie", "KoraSol premix 2kg", "Central Baking Supplies", "raw_materials"],
    ["Grocery store", "Zuno Citrus 12x500ml", "Luzon Beverage Distributor", "inventory"],
    ["Grocery store", "Zuno Citrus", "Luzon Beverage Distributor", null],
    ["Farm", "AgroMix starter mash 25kg", "Abad Feed Supply", "raw_materials"],
    ["Online boutique", "Fresco resealable 10x16 100pcs", "Jco Packaging Supplies", "packaging_materials"],
    ["Bakery", "TeliMix Ground 500g", "Alba Coffee Roasters", "raw_materials"],
    ["Services", "Data pack 30 days", "Globe Telecom", "telecom"],
    ["Kitchen", "Supplies", "Globe Telecom", null],
    ["Salon", "Wages", "Beauty Supply Center", "salaries"],
  ])("requires useful product or purpose evidence at %s for %s", (businessType, name, vendor, expected) => {
    const receipt = categoriseReceiptLines([{ name, quantity: 1 }], { businessType, vendor })[0];
    if (!expected) {
      expect(receipt === null || receipt?.confidence === "low").toBe(true);
      return;
    }
    expect(receipt?.key).toBe(expected);
    const importer = createImportCategoriser({ history: [], categories: [], businessType });
    expect(taxonomyKeyForName(importer.decide(null, name, vendor).name)).toBe(expected);
  });

  it.each([
    ["Bakery", "Replacement of burner with labor", "repairs"],
    ["Coffee shop", "Gasul refill pangluto", "cooking_gas"],
    ["Catering", "Brand new LPG oven", "equipment"],
    ["Salon", "Blade sharpening service", "repairs"],
    ["T-shirt shop", "Sandals for my son", "clothing"],
    ["Computer rental", "Lunch for night shift staff", "business_meals"],
    ["Hardware store", "Pliers ipambenta", "inventory"],
    ["Education center", "Tuition fee for my daughter", "education"],
    ["Furniture workshop", "Hardwood planks para sa mesa", "raw_materials"],
    ["Furniture workshop", "Wood glue for cabinet production", "raw_materials"],
    ["Restaurant", "Snapper fillet pang kinilaw", "raw_materials"],
    ["Dental clinic", "Sterile cotton rolls for patients", "store_supplies"],
    ["Lodging house", "Guest shampoo for rooms", "store_supplies"],
    ["Water station", "Bottle shrink seals 100pc", "packaging_materials"],
    ["Online seller", "Air pillows for packing orders", "packaging_materials"],
    ["Café", "XRays laptop for accounting", "electronics"],
    ["Farm", "Fuel pump repair service", "repairs"],
    ["Farm", "Transfer fee GCash", "bank_fees"],
    ["Store", "Personal electric bill sa bahay", "personal_bills"],
  ])("resolves %s buying %s", (businessType, name, expected) => {
    const receipt = categoriseReceiptLines([{ name, quantity: 1 }], { businessType, vendor: null })[0];
    expect(receipt?.key).toBe(expected);
    const importer = createImportCategoriser({ history: [], categories: [], businessType });
    expect(taxonomyKeyForName(importer.decide(null, name).name)).toBe(expected);
  });
});
