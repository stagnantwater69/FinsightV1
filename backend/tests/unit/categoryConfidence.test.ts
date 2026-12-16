import { describe, expect, it } from "vitest";
import { categoriseReceiptLines } from "../../src/lib/itemCategoriser";
import { createImportCategoriser } from "../../src/lib/importCategoriser";
import { taxonomyKeyForName } from "../../src/lib/expenseTaxonomy";

describe("evidence for a purchase", () => {
  it.each([
    ["Law office", "Monthly office rent", "rent"],
    ["Retail", "Annual office lease payment", "rent"],
    ["Salon", "Office internet monthly plan", "telecom"],
    ["Retail", "Receipt paper rolls for counter", "store_supplies"],
    ["Grocery", "Receipt printer for cashier", "office_equipment"],
    ["Auto service", "Monthly rent of office", "rent"],
    ["Pharmacy", "Personal care items for resale", "inventory"],
    ["Cake shop", "OrionMix 500g pang frosting", "raw_materials"],
    ["Pet grooming shop", "K9 Cloud ear wipes pang grooming", "store_supplies"],
    ["Dressmaker", "Rico zipper para sa damit", "raw_materials"],
    ["Tailoring service", "Mesa sa pagputol ng tela", "furniture"],
    ["Restaurant", "Dish degreaser for oven trays", "cleaning_supplies"],
    ["Sari sari store", "Dish soap para sa shop", "cleaning_supplies"],
    ["Retailer", "QF9 Box 20 pang retail", "inventory"],
    ["Online seller", "USB camera para sa live selling", "electronics"],
    ["Repair shop", "Compressor for tire service", "equipment"],
    ["Bakery", "Paayos ng oven door hinge", "repairs"],
    ["Laundry", "Front load washer 8 kg", "equipment"],
    ["Salon", "Gel ang shampoo pang retail", "inventory"],
    ["Grocery store", "Pambalot na papel para sa bigas", "packaging_materials"],
    ["Sari sari store", "Fuel diesel para sa delivery ng bigas", "fuel"],
    ["Vegetable farm", "Binhi ng sitaw", "raw_materials"],
    ["Coffee shop", "Tall stools para sa coffee bar", "furniture"],
    ["Photography studio", "Freelance retoucher service fee", "professional_services"],
    ["Pet grooming", "Training seminar for assistants", "training"],
    ["Salon", "Sarili kong shampoo", "personal_care"],
    ["Grocery", "SSS share ng employer", "employee_benefits"],
    ["Online tutoring", "Drawing tablet for classes", "electronics"],
  ])("%s buying %s", (businessType, name, key) => {
    const receipt = categoriseReceiptLines([{ name, quantity: 1 }], { businessType, vendor: null });
    expect(receipt[0]?.key).toBe(key);
    const importer = createImportCategoriser({ businessType, history: [], categories: [] });
    expect(taxonomyKeyForName(importer.decide(null, name).name)).toBe(key);
  });

  it.each(["Acct no 3194", "COD remittance", "Return of cash advance", "Trust account deposit", "Tuition proceeds",
    "Balance ni Ana", "Collection received", "Sukat ni Joan 36", "Spot Labrador 10am", "T-shirt nakolekta na",
    "POS terminal #321", "Card ending 7301", "Order ID AB-22", "Transaction ref 62", "Please pay exact amount", "Cashier: Jane", "Total items: 24", "Sales invoice no. A1139", "Customer: Joy",
    "Customer payment", "Money transfer to own account", "Sales revenue", "Bank transfer reference 5472", "Opening stock",
    "Closing inventory", "Order cancelled", "Paid via GCash", "GCash cash-in", "Customer refund", "Cash on hand 320",
    "Total discount 20", "Void transaction", "Points earned: 12", "Change due P120.00", "POS #7", "Order no 9",
    "Delivery receipt #584", "Service income", "Daily sales 1200", "Cash collection", "Reimbursement received"])(
    "skips %s even with a recognizable vendor", (name) => {
      const businessType = "Grocery store", vendor = "Metro Supermarket";
      expect(categoriseReceiptLines([{ name, quantity: 1 }], { businessType, vendor })[0]).toBeNull();
      const importer = createImportCategoriser({ businessType, history: [], categories: [] });
      expect(importer.decide(null, name, vendor).source).toBe("none");
      expect(importer.decide("Store Supplies", name, vendor).source).toBe("file");
    },
  );

  it("reserves conflicting confidence for review when using a broad category on import", () => {
    const importer = createImportCategoriser({ businessType: "Clinic", history: [], categories: [{id: 5, name: "Equipment"}] });
    expect(importer.decide(null, "Office chair")).toMatchObject({ name: "Equipment", confidence: "low" });
    expect(importer.read("Office chair")).toMatchObject({ specificKey: "furniture", confidence: "medium" });
  });

  it("uses the vendor when a similar purchase has conflicting corrections", () => {
    const categories = [{ id: 1, name: "Kitchen" }, { id: 2, name: "Retail" }];
    const history = [1, 1, 1, 2].map((categoryId, index) => ({
      description: "Fern " + (index + 1) + "kg", categoryId, categoryName: categories[categoryId - 1]!.name,
      vendor: index === 3 ? "B" : "A",
    }));
    const importer = createImportCategoriser({ businessType: "Other", history, categories });
    expect(importer.decide(null, "Fern 12kg", "A")).toMatchObject({ source: "history", name: "Kitchen", confidence: "low" });
    expect(importer.decide(null, "Fern 12kg", "B").source).not.toBe("history");
  });

  it.each(["Bank transfer fee", "Account maintenance fee", "Cash deposit fee", "Delivery charge", "COD service fee"])(
    "keeps actual charges for %s", (name) => {
      const importer = createImportCategoriser({ businessType: "Online seller", history: [], categories: [] });
      expect(importer.decide(null, name).source).toBe("suggested");
    },
  );
});
