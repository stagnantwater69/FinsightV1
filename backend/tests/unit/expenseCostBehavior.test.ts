import { describe, expect, it } from "vitest";
import { defaultCostBehavior, effectiveCostType } from "../../src/lib/expenseCostBehavior";
import { EXPENSE_TAXONOMY } from "../../src/lib/expenseTaxonomy";
import { starterCategoriesFor } from "../../src/lib/starterCategories";

describe("defaultCostBehavior", () => {
  it.each([
    ["Rent", "Sari-sari store", "FIXED"],
    ["Salaries", "Carinderia", "FIXED"],
    ["Insurance", null, "FIXED"],
    ["Inventory / Stock", "Sari-sari store", "VARIABLE"],
    ["Ingredients", "Coffee shop", "VARIABLE"],
    ["Packaging Materials", "Milk tea shop", "VARIABLE"],
    ["Fuel", "Food business", "VARIABLE"],
    ["Electricity", "Services", "VARIABLE"],
    ["Uncategorized", "Bakery", "UNCLASSIFIED"],
    ["My own odd category", null, "UNCLASSIFIED"],
  ])("%s for %s is %s", (name, business, expected) => {
    expect(defaultCostBehavior(name, business)).toBe(expected);
  });

  it("files water by whether the work uses it", () => {
    for (const business of ["Laundry shop", "Car wash", "Carinderia", "Water refilling station", "Agriculture"]) {
      expect(defaultCostBehavior("Water", business)).toBe("VARIABLE");
    }
    expect(defaultCostBehavior("Water", "Printing shop")).toBe("FIXED");
    expect(defaultCostBehavior("Water", "Sari-sari store")).toBe("FIXED");
  });

  it("tells a phone plan from prepaid load, and piece-rate pay from wages", () => {
    expect(defaultCostBehavior("Internet", "Services")).toBe("FIXED");
    expect(defaultCostBehavior("Phone load", "Online selling")).toBe("VARIABLE");
    expect(defaultCostBehavior("Salaries", "Tailoring shop")).toBe("FIXED");
    expect(defaultCostBehavior("Salaries (pakyaw)", "Tailoring shop")).toBe("VARIABLE");
  });

  it("follows the business for repairs and printing supplies", () => {
    expect(defaultCostBehavior("Repairs", "Laundry shop")).toBe("VARIABLE");
    expect(defaultCostBehavior("Repairs", "Bakery")).toBe("FIXED");
    expect(defaultCostBehavior("Printing Supplies", "Printing shop")).toBe("VARIABLE");
    expect(defaultCostBehavior("Printing Supplies", "Sari-sari store")).toBe("FIXED");
  });

  it("leaves broad operating costs undetermined and classifies specific categories", () => {
    for (const entry of EXPENSE_TAXONOMY) {
      const type = defaultCostBehavior(entry.name, "Bakery");
      if (entry.key === "other_operating") expect(type).toBe("UNCLASSIFIED");
      else expect(["FIXED", "VARIABLE"], entry.name).toContain(type);
    }
    for (const starter of starterCategoriesFor("Coffee shop")) {
      expect(["FIXED", "VARIABLE", "UNCLASSIFIED"]).toContain(defaultCostBehavior(starter.name, "Coffee shop"));
    }
  });
});

describe("effectiveCostType", () => {
  it("keeps a stored Fixed or Variable and reads old Mixed or Not set rows as FinSight would set them", () => {
    expect(effectiveCostType("UNCLASSIFIED", "Rent", null, true)).toBe("UNCLASSIFIED");
    expect(effectiveCostType("VARIABLE", "Rent", null)).toBe("VARIABLE");
    expect(effectiveCostType("MIXED", "Rent", null)).toBe("FIXED");
    expect(effectiveCostType("UNCLASSIFIED", "Electricity", null)).toBe("VARIABLE");
  });
});
