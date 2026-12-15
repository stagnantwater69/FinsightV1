import { describe, expect, it } from "vitest";
import { budgetContextLines } from "../../src/services/aiContext.service";
import { computeBudget } from "../../src/services/budget.service";
import { computeBudgetAvailability } from "../../src/services/budgetAvailability.service";

function snapshot() {
  const budget = computeBudget({
    month: "2026-12", today: "2026-12-14", salesThisMonth: 0, largestRecords: [],
    categories: [
      { id: 1, name: "Rent", costBehavior: "FIXED" },
      { id: 2, name: "Materials", costBehavior: "VARIABLE" },
      { id: 3, name: "Marketing", costBehavior: "VARIABLE" },
    ],
    pastExpenses: [], pastSales: [], nextOverrides: [],
    overrides: [10000, 25000, 15000].map((amount, index) => ({ categoryId: index + 1, amount })),
    spent: [{ categoryId: 2, amount: 28000 }],
  });
  return {
    ...budget,
    availability: computeBudgetAvailability(budget, 12, "operating", [], "disabled"),
    suggestedTransfer: { fromCategoryId: 3, toCategoryId: 2, amount: 3000 },
  };
}

describe("Budget Target context for Ask FinSight", () => {
  it("reports the overrun without prompting expense cuts", () => {
    const text = budgetContextLines(snapshot()).join("\n");
    expect(text).toContain("Materials is ₱3,000 over budget.");
    expect(text).not.toMatch(/Base spending-cut suggestions|Hold off on it|\/day less on it/i);
  });

  it("distinguishes the headline budget from everyday spending and suggests a transfer without promising a save", () => {
    const text = budgetContextLines(snapshot()).join("\n");
    expect(text).toContain("Budget left before reservations: PHP 22,000.00");
    expect(text).toContain("Available for everyday expenses within the budget: PHP 12,000.00");
    expect(text).toContain("Per operating day after today (12 left): PHP 1,000.00");
    expect(text).toContain("Scheduled bills were not checked");
    expect(text).toContain("PHP 3,000.00 from Marketing to Materials");
    expect(text).toContain("owner approval");
  });

  it("withholds allowance and transfer recommendations when bills need review", () => {
    const data = snapshot();
    data.availability.status = "review";
    const text = budgetContextLines(data).join("\n");
    expect(text).toContain("Everyday allowance unavailable");
    expect(text).not.toContain("Per operating day");
    expect(text).not.toContain("from Marketing to Materials");
  });
});
