import { describe, expect, it } from "vitest";
import { categoriseReceiptLines } from "../../src/lib/itemCategoriser";

function classify(businessType: string, name: string, quantity = 1, vendor: string | null = null) {
  return categoriseReceiptLines([{ name, quantity }], { businessType, vendor })[0];
}

describe("purchase purpose and business context", () => {
  it.each([
    ["Sari-sari store", "Coffee beans for baking", "raw_materials"],
    ["Retail store", "Fresh milk para sa pamilya", "groceries"],
    ["Appliance store", "Electric fan para sa bahay", "household"],
    ["Laundry shop", "Bleach ibaligya", "inventory"],
    ["Appliance store", "Refrigerator for our break room", "equipment"],
    ["Farm", "Seedlings para ibenta", "inventory"],
    ["Restaurant", "Bottled water para sa mga empleyado", "business_meals"],
  ])("respects explicit purposes for %s buying %s", (businessType, description, expected) => {
    expect(classify(businessType, description, 12, "Central Wholesale")?.key).toBe(expected);
  });

  it("does not call a single retail multipack a wholesale purchase", () => {
    expect(classify("Grocery store", "Crackers 20g x 12", 1, "Supermarket")).toMatchObject({ key: "inventory", confidence: "low" });
  });

  it("does not treat negated resale as a reason to suggest inventory", () => {
    expect(classify("Appliance store", "Blender not for resale")?.key).not.toBe("inventory");
  });

  it.each([
    ["Home appliance store", "Rice cooker 1.8L", "inventory"],
    ["Restaurant", "Rice cooker 1.8L", "equipment"],
    ["Appliance repair shop", "Rice cooker 1.8L", "equipment"],
    ["Restaurant", "Rice cooker for resale", "inventory"],
    ["Carinderia", "Rice cooker pang baligya", "inventory"],
    ["Appliance store", "Rice cooker for shop use, not for resale", "equipment"],
    ["Grocery store", "Detergent para sa balay", "household"],
    ["Grocery store", "Detergent for shop cleaning", "cleaning_supplies"],
    ["Restaurant", "Commercial gas stove", "equipment"],
    ["Restaurant", "LPG refill for kitchen", "cooking_gas"],
    ["Laundry shop", "Annual payroll software subscription", "software"],
    ["Laundry shop", "Staff wages for November", "salaries"],
  ])("%s files %s under %s", (businessType, description, expected) => {
    expect(classify(businessType, description)?.key).toBe(expected);
  });

  it.each([
    [1, "Cebu Supermarket", "low"],
    [12, "Cebu Supermarket", "medium"],
    [1, "Mandaue Wholesale", "medium"],
  ] as const)("uses quantity %i and vendor %s for a %s confidence stock suggestion", (quantity, vendor, confidence) => {
    expect(classify("Sari-sari store", "Shampoo 200ml", quantity, vendor)).toMatchObject({ key: "inventory", confidence });
  });

  it("does not override an explicit personal purchase with restock signals", () => {
    expect(classify("Sari-sari store", "Shampoo for home", 12, "Mandaue Wholesale"))
      .toMatchObject({ key: "personal_care", kind: "personal" });
  });

  it("leaves contradictory purposes for the owner to resolve", () => {
    expect(classify("Appliance store", "Electric fan for resale and for shop use")).toBeNull();
  });

  it("does not turn a reference number into an appliance", () => {
    expect(classify("Appliance store", "REF NO. 732649", 1, "Mandaue Wholesale")).toBeNull();
  });

  it("requires more than a large order from a wholesaler for an unrecognised item", () => {
    const result = classify("Sari-sari store", "ZQ443B", 12, "Mandaue Wholesale");
    expect(result === null || result?.confidence === "low").toBe(true);
  });
});
