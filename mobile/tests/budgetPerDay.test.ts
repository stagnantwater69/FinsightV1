import { describe, expect, it } from "vitest";
import { perDay } from "../src/lib/budget";
import type { BudgetTarget } from "../src/lib/types";

// Same cases as web/src/pages/budget/budgetUi.test.ts: both apps must show the same figure.
type Line = BudgetTarget["categories"][number];
type Availability = NonNullable<BudgetTarget["availability"]>;
const line = (remaining: number, status: Line["status"] = "on_track") =>
  ({ categoryId: 2, name: "Ingredients", costBehavior: "VARIABLE", recommended: 0, budget: 0, overridden: false,
    spent: 0, remaining, projected: 0, status }) as Line;
const availability = (over: Partial<Availability> = {}) =>
  ({ asOf: "2026-12-21", status: "ready", daysRemaining: 10, dayBasis: "operating", billCoverage: "included",
    protectedAmount: 0, billsTotal: 0, available: 2000, shortfall: 0, dailyAmount: 200, bills: [],
    protectedByCategory: [], ...over }) as Availability;

describe("perDay", () => {
  it("caps a category at the business-wide daily amount", () => {
    expect(perDay(line(3000), availability())).toBe(200);
  });
  it("spreads what is left, less protected bills, rounded down", () => {
    expect(perDay(line(1000.05), availability({ protectedByCategory: [{ categoryId: 2, amount: 100 }] }))).toBe(90);
  });
  it("shows nothing when bills use up the category, it is not on track, or the estimate is not ready", () => {
    expect(perDay(line(100), availability({ protectedByCategory: [{ categoryId: 2, amount: 100 }] }))).toBeNull();
    expect(perDay(line(1000, "at_risk"), availability())).toBeNull();
    expect(perDay(line(1000), availability({ status: "review" }))).toBeNull();
  });
});
