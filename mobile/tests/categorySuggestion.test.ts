import { describe, expect, it } from "vitest";
import {
  alternativesToOffer,
  categoriesCreatedByScan,
  categoryReviewNote,
  initialItemCategory,
  dropStaleProposals,
  proposedCategories,
} from "../src/lib/categorySuggestion";

/**
 * A category the business does not have yet is proposed, never created: the
 * line starts on it under a negative stand-in id and saving creates it.
 */
describe("proposed categories", () => {
  const items = [
    { categoryId: 99, suggestedCategoryName: "Inventory / Stock" },
    { categoryId: 99, suggestedCategoryName: "inventory / stock" },
    { categoryId: 99, suggestedCategoryName: "Packaging Materials" },
    { categoryId: 4, suggestedCategoryName: null },
  ];

  it("names each proposal once, with negative stand-in ids", () => {
    const proposals = proposedCategories(items);
    expect(proposals.map((proposal) => proposal.name)).toEqual(["Inventory / Stock", "Packaging Materials"]);
    expect(proposals.every((proposal) => Number.isInteger(proposal.id) && proposal.id < 0)).toBe(true);
    expect(new Set(proposals.map((proposal) => proposal.id)).size).toBe(2);
  });

  it("keeps a proposal's id when another proposed line is removed", () => {
    const packaging = proposedCategories(items)[1]!;
    expect(proposedCategories(items.slice(2))[0]).toEqual(packaging);
  });

  it("clears a line left on a proposal the scan no longer makes, and leaves the rest alone", () => {
    const [inventory] = proposedCategories(items);
    const kept = { 1: inventory!.id, 2: 7 };
    expect(dropStaleProposals(kept, proposedCategories(items), null)).toBe(kept);
    expect(dropStaleProposals({ 1: inventory!.id, 2: -1, 3: 7 }, proposedCategories(items), null)).toEqual({ 1: inventory!.id, 2: null, 3: 7 });
    expect(dropStaleProposals({ 1: inventory!.id }, proposedCategories(items.slice(2)), null)).toEqual({ 1: null });
  });

  it("starts a line on its proposal, an existing category of that name, or the server's pick", () => {
    const proposals = proposedCategories(items);
    const [inventory] = proposals;
    expect(items.map((item) => initialItemCategory(item, proposals, [{ id: 7, name: "Packaging materials" }]))).toEqual([inventory!.id, inventory!.id, 7, 4]);
  });
});

describe("a category FinSight is unsure of", () => {
  const unsure = {
    categoryId: 7,
    categorisation: { confidence: "low" as const, reason: "Looks like a personal purchase.", newCategory: false },
  };

  it("shows why while the row still has the category FinSight chose", () => {
    expect(categoryReviewNote(unsure, 7)).toBe("Looks like a personal purchase.");
  });

  it("goes quiet once the owner chooses a category themselves", () => {
    expect(categoryReviewNote(unsure, 9)).toBeNull();
  });

  it("says nothing about a confident choice, or a scan from before this was recorded", () => {
    expect(categoryReviewNote({ categoryId: 7, categorisation: { ...unsure.categorisation, confidence: "medium" } }, 7)).toBeNull();
    expect(categoryReviewNote({ categoryId: 7 }, 7)).toBeNull();
  });
});

describe("categories a scan created", () => {
  const categories = [{ id: 1, name: "Inventory / Stock" }, { id: 2, name: "Personal Care" }, { id: 3, name: "Utilities" }];
  const row = (categoryId: number, newCategory: boolean) => ({
    categoryId,
    categorisation: { confidence: "medium" as const, reason: null, newCategory },
  });

  it("names each created category once, in the order the rows use them", () => {
    expect(categoriesCreatedByScan([row(2, true), row(1, true), row(2, true), row(3, false)], categories)).toEqual([
      "Personal Care",
      "Inventory / Stock",
    ]);
  });

  it("names nothing when every category already existed", () => {
    expect(categoriesCreatedByScan([row(3, false)], categories)).toEqual([]);
  });
});

describe("next-best categories under a row", () => {
  const alternatives = [
    { categoryId: 2, categoryName: "Utilities", reason: "You filed this item here before." },
    { categoryId: 9, categoryName: "Deleted", reason: "Fits what this item is." },
  ];
  const item = (confidence: "high" | "medium" | "low") => ({
    categoryId: 1,
    categorisation: { confidence, reason: null, newCategory: false, alternatives },
  });
  const existing = new Set([1, 2]);

  it("offers only categories the business still has, while FinSight's pick stands", () => {
    expect(alternativesToOffer(item("medium"), 1, existing)).toEqual([alternatives[0]]);
  });

  it("offers nothing once the owner chose, under their own rule, or on an old scan", () => {
    expect(alternativesToOffer(item("medium"), 2, existing)).toEqual([]);
    expect(alternativesToOffer(item("high"), 1, existing)).toEqual([]);
    expect(alternativesToOffer({ categoryId: 1, categorisation: { confidence: "low", reason: null, newCategory: false } }, 1, existing)).toEqual([]);
  });
});
