import { describe, expect, it } from "vitest";
import { computeBudget } from "../../src/services/budget.service";
import { budgetPlanSchema, buildBudgetPlan, suggestBudgetTransfer } from "../../src/services/budgetPlan.service";

function example() {
  return computeBudget({
    month: "2026-12", today: "2026-12-14",
    categories: [
      { id: 1, name: "Rent", costBehavior: "FIXED" },
      { id: 2, name: "Materials", costBehavior: "VARIABLE" },
      { id: 3, name: "Marketing", costBehavior: "VARIABLE" },
    ],
    pastExpenses: [30000, 15000, 5000].map((amount, i) => ({ month: "2026-11", categoryId: i + 1, amount })),
    pastSales: [], spent: [], salesThisMonth: 0, largestRecords: [], overrides: [], nextOverrides: [],
  });
}

describe("owner-approved budget plans", () => {
  it("suggests only a projected surplus after bills and never transfers it automatically", () => {
    const budget = example();
    const materials = budget.categories[1]!;
    const ads = budget.categories[2]!;
    materials.projected = 17500;
    materials.status = "at_risk";
    ads.projected = 3000;
    ads.spent = 2000;
    const availability = { status: "ready", protectedByCategory: [{ categoryId: 3, amount: 1500 }] };
    expect(suggestBudgetTransfer({ ...budget, availability })).toEqual({
      fromCategoryId: 3, toCategoryId: 2, amount: 1500,
    });
    expect(ads.budget).toBe(5000);
    ads.projected = 5000;
    expect(suggestBudgetTransfer({ ...budget, availability })).toBeNull();
  });

  it("rejects percentage reduction plans", () => {
    expect(budgetPlanSchema.safeParse({ kind: "reduce", percent: 10 }).success).toBe(false);
  });

  it("preserves rent, allocates a monthly cap proportionally and reconciles centavos exactly", () => {
    const budget = example();
    const plan = buildBudgetPlan(budget, { kind: "cap", amount: 45000 });
    expect(plan).toMatchObject({ total: 45000, minimum: 30000, feasible: true });
    expect(plan.categories.map(c => c.amount)).toEqual([30000, 11250, 3750]);
    expect(buildBudgetPlan(budget, { kind: "reserve", amount: 5000 })).toEqual(plan);
    expect(buildBudgetPlan(budget, { kind: "cap", amount: 30000.02 }).categories.map(c => c.amount)).toEqual([30000, 0.02, 0]);
    expect(budget.total.budget).toBe(50000);
  });

  it("does not double count a fixed bill and holds back variable obligations", () => {
    const budget = example();
    budget.categories[1]!.spent = 2000;
    const protectedByCategory = [{ categoryId: 1, amount: 30000 }, { categoryId: 2, amount: 4500 }];
    const plan = buildBudgetPlan({ ...budget, availability: {
      status: "ready", protectedByCategory,
    } }, { kind: "cap", amount: 35000 });
    expect(plan).toMatchObject({ minimum: 36500, feasible: false, total: 35000 });
    expect(plan.categories).toEqual([]);
  });

  it("does not silently release a fixed override or apply a reserve twice", () => {
    const budget = example();
    budget.categories[0]!.budget = 33000;
    const plan = buildBudgetPlan(budget, { kind: "reserve", amount: 5000 });
    expect(plan.total).toBe(45000);
    expect(plan.categories[0]!.amount).toBe(33000);
  });

  it("moves only unused flexible funds, without changing the total", () => {
    const budget = example();
    const transfer = { kind: "transfer", fromCategoryId: 3, toCategoryId: 2, amount: 2000 } as const;
    expect(buildBudgetPlan(budget, transfer)).toMatchObject({
      total: 50000, feasible: true,
      categories: [{ categoryId: 2, amount: 17000 }, { categoryId: 3, amount: 3000 }],
    });
    expect(() => buildBudgetPlan(budget, { ...transfer, fromCategoryId: 1 })).toThrow();
    expect(() => buildBudgetPlan(budget, { ...transfer, toCategoryId: 999 })).toThrow();
    expect(() => buildBudgetPlan(budget, { ...transfer, toCategoryId: 3 })).toThrow();
    budget.categories[2]!.spent = 3000.01;
    expect(() => buildBudgetPlan(budget, transfer)).toThrow();
  });

  it("requires reliable bill data and uses strict inputs", () => {
    expect(() => buildBudgetPlan({ ...example(), availability: { status: "review", protectedByCategory: [] } }, { kind: "maintain" })).toThrow();
    for (const invalid of [{ kind: "reserve", amount: 1.001 }, { kind: "maintain", amount: 5 }]) {
      expect(budgetPlanSchema.safeParse(invalid).success).toBe(false);
    }
  });
});
