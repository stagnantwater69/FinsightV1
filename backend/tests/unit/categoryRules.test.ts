import { describe, expect, it } from "vitest";
import { categoryFromRules, ruleMatchKey, type LoadedCategoryRule } from "../../src/lib/categoryRules";
import { createImportCategoriser } from "../../src/lib/importCategoriser";

const rule = (kind: "item" | "vendor", text: string, categoryId: number, categoryName: string): LoadedCategoryRule => ({
  kind,
  matchKey: ruleMatchKey(kind, text),
  categoryId,
  categoryName,
});

describe("owner category rules", () => {
  const rules = [rule("item", "COKE 1.5L", 1, "Inventory"), rule("vendor", "Puregold", 2, "Store Supplies")];

  it("matches an item with the same size written differently", () => {
    expect(categoryFromRules(rules, "coke 1.50 l", null)).toEqual({ categoryId: 1, categoryName: "Inventory" });
  });

  it("does not match the same item in another size", () => {
    expect(categoryFromRules(rules, "COKE 500ML", null)).toBeNull();
  });

  it("an item rule beats the shop rule", () => {
    expect(categoryFromRules(rules, "Coke 1.5L", "PUREGOLD")?.categoryId).toBe(1);
  });

  it("falls back to the shop rule", () => {
    expect(categoryFromRules(rules, "Tape", " puregold ")?.categoryId).toBe(2);
    expect(categoryFromRules(rules, "Tape", "SM")).toBeNull();
  });

  it("is the import categoriser's first, high-confidence answer", () => {
    const categoriser = createImportCategoriser({
      categories: [{ id: 1, name: "Inventory" }, { id: 3, name: "Utilities" }],
      businessType: null,
      history: [],
      rules: [rule("item", "Meralco bill", 1, "Inventory")],
    });
    expect(categoriser.decide(null, "Meralco bill", null)).toMatchObject({ name: "Inventory", source: "rule", confidence: "high" });
  });
});
