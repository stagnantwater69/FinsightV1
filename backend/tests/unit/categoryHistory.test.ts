import { describe, expect, it } from "vitest";
import { categoryAlternatives, categoryFromHistory, categoryFromSimilarHistory, type ConfirmedCategoryChoice } from "../../src/lib/categoryHistory";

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
  it("ignores size and unit words however they are written", () => {
    const history = [choice("SAFEGUARD BAR 60 G", 7), choice("SAFEGUARD BAR 135GMS", 7)];
    expect(categoryFromSimilarHistory(history, "SAFEGUARD BAR 175 GRAMS")?.categoryId).toBe(7);
    expect(categoryFromSimilarHistory(history, "SAFEGUARD LIQUID 175ML")).toBeNull();
  });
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
