import { describe, expect, it } from "vitest";
import type { BudgetAvailability, BudgetCategoryLine } from "../../lib/types";
import { categoryDaily } from "./budgetUi";

// Same cases as mobile/tests/budgetPerDay.test.ts: both apps must show the same figure.
const line = (remaining: number, status: BudgetCategoryLine["status"] = "on_track") =>
  ({ categoryId: 2, name: "Ingredients", costBehavior: "VARIABLE", recommended: 0, budget: 0, overridden: false,
    spent: 0, remaining, projected: 0, status }) as BudgetCategoryLine;
const availability = (over: Partial<BudgetAvailability> = {}) =>
  ({ asOf: "2026-12-21", status: "ready", daysRemaining: 10, dayBasis: "operating", billCoverage: "included",
    protectedAmount: 0, billsTotal: 0, available: 2000, shortfall: 0, dailyAmount: 200, bills: [],
    protectedByCategory: [], ...over }) as BudgetAvailability;

describe("categoryDaily", () => {
  it("caps a category at the business-wide daily amount", () => {
    expect(categoryDaily(line(3000), availability())).toBe(200);
  });
  it("spreads what is left, less protected bills, rounded down", () => {
    expect(categoryDaily(line(1000.05), availability({ protectedByCategory: [{ categoryId: 2, amount: 100 }] }))).toBe(90);
  });
  it("shows nothing when bills use up the category, it is not on track, or the estimate is not ready", () => {
    expect(categoryDaily(line(100), availability({ protectedByCategory: [{ categoryId: 2, amount: 100 }] }))).toBeNull();
    expect(categoryDaily(line(1000, "at_risk"), availability())).toBeNull();
    expect(categoryDaily(line(1000), availability({ status: "review" }))).toBeNull();
  });
});
