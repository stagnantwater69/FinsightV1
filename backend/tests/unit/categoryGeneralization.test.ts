import { describe, expect, it } from "vitest";
import { categoriseReceiptLines } from "../../src/lib/itemCategoriser";
import { createImportCategoriser } from "../../src/lib/importCategoriser";
import { starterCategoriesFor } from "../../src/lib/starterCategories";
import { taxonomyEntry, taxonomyKeyForName } from "../../src/lib/expenseTaxonomy";

describe("optional categories at setup", () => {
  it.each([
    ["Laundry shop", ["water", "equipment", "repairs", "cleaning_supplies"]],
    ["Online clothing store", ["inventory", "packaging_materials", "software", "advertising"]],
    ["Garment manufacturing", ["raw_materials", "equipment", "tools"]],
    ["Panaderya", ["raw_materials", "cleaning_supplies", "equipment"]],
    ["Courier service", ["fuel", "repairs", "insurance"]],
    ["Bookkeeping office", ["professional_services", "office_equipment", "software"]],
    ["Dental clinic", ["store_supplies", "equipment", "cleaning_supplies"]],
    ["Rice farm", ["raw_materials", "equipment", "water", "tools"]],
    ["Beauty salon", ["store_supplies", "furniture", "water"]],
    ["Other", ["bank_fees", "rent", "telecom"]],
  ] as const)("keeps the %s list distinct, optional and within the API limit", (type, expected) => {
    const entries = starterCategoriesFor(type);
    const keys = entries.map((entry) => entry.key);
    expect(entries.length).toBeLessThanOrEqual(20);
    expect(new Set(keys).size).toBe(keys.length);
    for (const entry of entries) {
      expect(taxonomyEntry(entry.key).kind).toBe("business");
      expect(taxonomyKeyForName(entry.name)).toBe(entry.key);
    }
    expect(keys).toEqual(expect.arrayContaining([...expected]));
  });

  it.each([
    ["Photography studio", "electronics"],
    ["Pet clinic", "store_supplies"],
    ["Construction contractor", "raw_materials"],
    ["Freight delivery", "fuel"],
    ["Architectural firm", "office_equipment"],
    ["Online seller", "electronics"],
    ["Print shop", "printing_supplies"],
    ["Pharmacy", "inventory"],
    ["Hardware store", "tools"],
    ["Auto repair shop", "tools"],
  ])("offers a usable list for %s", (type, expected) => {
    const keys = starterCategoriesFor(type).map((entry) => entry.key);
    expect(keys).toContain(expected);
    expect(keys.length).toBeLessThanOrEqual(20);
  });

  it("keeps a maker's inputs distinct from a clothing retailer's stock", () => {
    expect(starterCategoriesFor("Clothing retailer").map((entry) => entry.key)).not.toContain("raw_materials");
  });
});

describe("purchase descriptions across receipts and imports", () => {
  it.each([
    ["Laundry shop", "Bayad sa tubig para sa laundry", "water"],
    ["Dental clinic", "Kuryente ng klinika", "electricity"],
    ["Online seller", "Courier poly mailers 100 pcs", "packaging_materials"],
    ["Grocery", "Courier service fee", "transport"],
    ["Coffee shop", "Descaling service for espresso maker", "repairs"],
    ["Repair shop", "Interest on small business loan", "interest"],
    ["Farm", "Annual truck insurance policy", "insurance"],
    ["Catering", "Barista course registration fee", "training"],
    ["Restaurant", "SSS employer contribution", "employee_benefits"],
    ["Accounting firm", "M365 subscription renewal", "software"],
    ["Accounting firm", "Retainer ng CPA", "professional_services"],
    ["Law office", "Lunch with client", "business_meals"],
    ["Clothing manufacturer", "Denim fabric for jeans", "raw_materials"],
    ["Sari-sari store", "Shampoo para sa pamilya", "personal_care"],
    ["Printing shop", "Facebook advertising for print shop", "advertising"],
    ["Coffee shop", "QZ-742 pang benta", "inventory"],
    ["Vet clinic", "Single use syringes for patients", "store_supplies"],
    ["Photography studio", "Tripod for client shoots", "equipment"],
    ["Construction contractor", "Portland cement bags for project", "raw_materials"],
    ["Pharmacy", "Paracetamol 500mg", "inventory"],
    ["Pharmacy", "Paracetamol 500mg for my family", "healthcare"],
    ["Grocery", "Coffee for resale to customers", "inventory"],
    ["Laundry", "Replacement brushes for preventive maintenance", "tools"],
  ])("understands %s buying %s", (businessType, name, expected) => {
    const vendor = null;
    const [receipt] = categoriseReceiptLines([{ name, quantity: 1 }], { businessType, vendor });
    const csv = createImportCategoriser({ categories: [], businessType, history: [] }).decide(null, name);
    expect(receipt?.key).toBe(expected);
    expect(taxonomyKeyForName(csv.name)).toBe(expected);
  });

  it.each([
    ["Interest on bank loan", "Bank and Transaction Fees", "interest"],
    ["SSS employer contribution", "Salaries and Wages", "employee_benefits"],
    ["Water bill", "Electricity", "water"],
  ])("keeps %s separate from %s", (description, name, expected) => {
    const importer = createImportCategoriser({ businessType: "Laundry", history: [], categories: [{ id: 1, name }] });
    const match = importer.decide(null, description);
    expect(match.isNew).toBe(true);
    expect(taxonomyKeyForName(match.name)).toBe(expected);
  });

  it.each(["Replacement drill bit", "Replacement saw blade", "Welding rod for workshop"])(
    "does not treat a purchased part as repair labor for %s", (name) => {
      expect(categoriseReceiptLines([{ name, quantity: 1 }], { businessType: "Carpentry", vendor: null })[0]?.key).not.toBe("repairs");
    },
  );

  it.each(["Terminal ID 7539", "Account Number", "Customer copy", "Others", "Cashier: 21", "Item 00837", "N/A", "Miscellaneous item", "VAT exempt sales 123.40", "For resale", "Receipt no. ABC-832",
    "Cash withdrawal", "Deposit to business account", "Transfer between accounts", "Opening balance", "Cash in", "Payment received",
    "Loan proceeds", "Owner's draw", "Cash advance repayment", "Stock transfer", "Not for resale", "Item code #Q52", "Unknown item 22"])(
    "does not infer from the vendor for %s", (name) => {
      const businessType = "Retail store";
      const vendor = "Gaisano Supermarket";
      expect(categoriseReceiptLines([{ name, quantity: 1 }], { businessType, vendor })).toEqual([null]);
      expect(createImportCategoriser({ businessType, history: [], categories: [] }).decide(null, name, vendor).source).toBe("none");
    },
  );
});
