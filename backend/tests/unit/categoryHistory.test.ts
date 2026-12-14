import { describe, expect, it } from "vitest";
import { categoryAlternatives, categoryFromHistory, categoryFromRecurringHistory, categoryFromSimilarHistory, type ConfirmedCategoryChoice } from "../../src/lib/categoryHistory";

const choice = (description: string, categoryId: number, vendor: string | null = null): ConfirmedCategoryChoice =>
  ({ description, vendor, categoryId, categoryName: `Category ${categoryId}` });

describe("the owner's earlier choice for the same item", () => {
  it.each(["Coke 1.5 LTR", "coke 1.50-liter", "COKE-1.5L", "Coke 1.5 Litres"])("reads %s as COKE 1.5L", (description) => {
    expect(categoryFromHistory([choice("COKE 1.5L", 7)], description)?.categoryId).toBe(7);
  });

  it.each(["COKE 1L", "COKE ZERO 1.5L", "COKE 15L", "COKE"])("keeps %s apart from COKE 1.5L", (description) => {
    expect(categoryFromHistory([choice("COKE 1.5L", 7)], description)).toBeNull();
  });

  it("keeps product codes and leading decimal points as written", () => {
    expect(categoryFromHistory([choice("Widget 001", 7)], "Widget 1")).toBeNull();
    expect(categoryFromHistory([choice("Milk .5L", 7)], "Milk 5L")).toBeNull();
    expect(categoryFromHistory([choice("Milk .5L", 7)], "Milk 0.50 LTR")?.categoryId).toBe(7);
  });

  it("prefers the same shop, and reuses another shop's choice only when every shop agrees", () => {
    const split = [choice("Rice", 2, "Store B"), choice("Rice", 1, "Store A")];
    expect(categoryFromHistory(split, "Rice", "Store A")?.categoryId).toBe(1);
    expect(categoryFromHistory(split, "Rice", "Store C")).toBeNull();
    expect(categoryFromHistory(split, "Rice")).toBeNull();

    const agreeing = [choice("Rice", 1, "Store B"), choice("Rice", 1, "Store A")];
    expect(categoryFromHistory(agreeing, "Rice", "Store C")?.categoryId).toBe(1);

    // One shop's changing answer is the owner changing their mind.
    const changed = [choice("Rice", 2, "Store A"), choice("Rice", 1, "Store A")];
    expect(categoryFromHistory(changed, "Rice", "Store C")?.categoryId).toBe(2);
    expect(categoryFromHistory(changed, "Rice")?.categoryId).toBe(2);
  });
});

describe("the same product in other sizes", () => {
  it.each([
    ["Printer cartridge 65", "Printer cartridge 67"],
    ["Vitamin B6 60pcs", "Vitamin B12 100pcs"],
    ["Paracetamol 250mg", "Paracetamol 500mg"],
    ["Coffee 3-in-1 20g", "Coffee 2-in-1 25g"],
    ["Filter X-001", "Filter X-1"],
    ["Milk 1L for staff", "Milk 500ml for resale"],
  ])("does not transfer corrections from %s to %s", (before, after) => {
    const history = [choice(before, 7), choice(before, 7)];
    expect(categoryFromSimilarHistory(history, after)).toBeNull();
    expect(categoryAlternatives(history, after, { pickedId: null, assignableIds: new Set([7]) })).toEqual([]);
  });

  it("applies three recent matching corrections only at the same vendor", () => {
    const history = [
      choice("Milk 1L", 2, "  MARKET A "),
      choice("Milk 1L", 3, "Market B"),
      choice("Milk 500ml", 2, "Market A"),
      choice("Milk 2 liters", 2, "Market A"),
      choice("Milk 500ml", 1, "Market A"),
    ];
    expect(categoryFromSimilarHistory(history, "Milk 250ml", "market a")).toEqual({
      categoryId: 2, categoryName: "Category 2", source: "history",
    });
    for (const vendor of ["Market B", "Market C", null, " "]) {
      expect(categoryFromSimilarHistory(history, "Milk 250ml", vendor)).toBeNull();
    }
    expect(categoryFromSimilarHistory([choice("Milk 1L", 1, "Market A"), ...history], "Milk 250ml", "Market A")).toBeNull();
    expect(categoryFromSimilarHistory(history.slice(1), "Milk 250ml", "Market A")).toBeNull();
  });

  it("preserves a product number when learning from different pack counts", () => {
    const history = [choice("Size 8 gloves 10 pieces", 7), choice("Size 8 gloves 20pcs", 7)];
    expect(categoryFromSimilarHistory(history, "Size 8 gloves 100 pc")?.categoryId).toBe(7);
    expect(categoryFromSimilarHistory(history, "Size 9 gloves 100 pc")).toBeNull();
  });

  it("ignores size and unit words however they are written", () => {
    const history = [choice("SAFEGUARD BAR 60 G", 7), choice("SAFEGUARD BAR 135GMS", 7)];
    expect(categoryFromSimilarHistory(history, "SAFEGUARD BAR 175 GRAMS")?.categoryId).toBe(7);
    expect(categoryFromSimilarHistory(history, "SAFEGUARD LIQUID 175ML")).toBeNull();
  });
});

describe("recurring product variants", () => {
  const vendor = "Depot A";
  const target = "IslaMix caramel syrup 250ml";
  const history = [
    choice("IslaMix mango syrup 1L", 7, vendor),
    choice("IslaMix vanilla syrup 500ml", 7, vendor),
    choice("IslaMix syrup peach 1L", 7, vendor),
  ];
  const suggestion = { categoryId: 7, categoryName: "Category 7", source: "history", confidence: "low" };

  it("offers a new flavor only after three confirmed purchases at this vendor", () => {
    expect(categoryFromRecurringHistory(history, target, "  DEPOT   A ")).toEqual(suggestion);
    expect(categoryFromRecurringHistory(history.slice(0, 2), target, vendor)).toBeNull();
    for (const other of ["Depot B", null, " "]) {
      expect(categoryFromRecurringHistory(history, target, other)).toBeNull();
      const split = [...history.slice(0, 2), choice("IslaMix melon syrup", 7, other)];
      expect(categoryFromRecurringHistory(split, target, vendor)).toBeNull();
    }
  });

  it("learns color variants at the same shop independently of other shops", () => {
    const ink = [
      choice("PrintJoy ink black 50ml", 7, vendor),
      choice("PrintJoy yellow ink 50 ml", 7, vendor),
      choice("PrintJoy magenta ink 50ml", 7, vendor),
      choice("PrintJoy magenta ink 50ml", 1, "Other store"),
    ];
    expect(categoryFromRecurringHistory(ink, "PrintJoy cyan ink", vendor)).toEqual(suggestion);
    expect(categoryFromRecurringHistory(ink, "PrintJoy cyan ink", "Other store")).toBeNull();
    expect(categoryFromRecurringHistory(ink, "PrintJoy cyan toner", vendor)).toBeNull();
  });

  it("does not count repeated sizes as evidence of a family", () => {
    const sizes = ["1l", "500ml", "750ml"].map((size) => choice("IslaMix mango syrup " + size, 7, vendor));
    expect(categoryFromRecurringHistory(sizes, target, vendor)).toBeNull();
    expect(categoryFromRecurringHistory(history, "IslaMix mango syrup 500ml", vendor)).toBeNull();
  });

  it("withholds a family when an earlier variant contradicts it", () => {
    const different = choice("IslaMix blueberry syrup", 8, vendor);
    expect(categoryFromRecurringHistory([...history, different], target, vendor)).toBeNull();
    expect(categoryFromRecurringHistory([...history, choice("IslaMix syrup", 8, vendor)], target, vendor)).toBeNull();
  });

  it.each(["Mango syrup", "Fresh mango syrup", "Premium syrup peach", "Office supplies lemon", "IslaMix syrup",
    "Rival caramel syrup", "IslaMix caramel juice", "IslaMix caramel syrup 200mg", "IslaMix caramel syrup 003",
    "IslaMix caramel syrup for staff", "IslaMix caramel syrup for resale", "IslaMix caramel syrup pangbahay",
    "IslaMix caramel syrup para sa pamilya", "IslaMix caramel syrup delivery fee"])("ignores weak or changed evidence for %s", (name) => {
    expect(categoryFromRecurringHistory(history, name, vendor)).toBeNull();
  });

  it.each(["Fresh", "Premium", "Generic", "Personal", "Retail", "Store", "Fruit", "Stock"])(
    "rejects a generic shared word such as %s in place of a brand", (prefix) => {
      const generic = history.map((h) => ({ ...h, description: h.description.replace("IslaMix", prefix) }));
      expect(categoryFromRecurringHistory(generic, target.replace("IslaMix", prefix), vendor)).toBeNull();
    },
  );
});

describe("next-best categories behind the pick", () => {
  const all = new Set([1, 2, 3, 4, 5]);
  const categoriser = { categoryId: 4, categoryName: "Category 4", reason: "Fits what this item is." };

  it("ranks this item's history first, two at most", () => {
    const history = [choice("COKE 1.5L", 2), choice("COKE 1.5 LTR", 3), choice("COKE 1.5L", 5)];
    expect(categoryAlternatives(history, "Coke 1.5 L", { pickedId: 1, assignableIds: all, categoriser })).toEqual([
      { categoryId: 2, categoryName: "Category 2", reason: "You filed this item here before." },
      { categoryId: 3, categoryName: "Category 3", reason: "You filed this item here before." },
    ]);
  });

  it("offers agreeing other sizes ahead of the categoriser", () => {
    const history = [choice("COKE 500ML", 3), choice("COKE 1L", 3)];
    expect(categoryAlternatives(history, "Coke 2L", { pickedId: 1, assignableIds: all, categoriser })).toEqual([
      { categoryId: 3, categoryName: "Category 3", reason: "You filed this item here in other sizes." },
      { categoryId: 4, categoryName: "Category 4", reason: "Fits what this item is." },
    ]);
  });

  it("lets one stray or disagreeing size match yield to the categoriser", () => {
    const history = [choice("COKE 500ML", 3), choice("COKE 1L", 5)];
    expect(categoryAlternatives(history, "Coke 1.5 L", { pickedId: 1, assignableIds: all, categoriser })).toEqual([
      { categoryId: 4, categoryName: "Category 4", reason: "Fits what this item is." },
    ]);
  });

  it("never repeats the pick, and skips categories the business cannot use", () => {
    const history = [choice("RICE 25KG", 1), choice("RICE 25KG", 5)];
    expect(categoryAlternatives(history, "Rice 25kg", { pickedId: 1, assignableIds: new Set([1, 2]) })).toEqual([]);
  });
});
