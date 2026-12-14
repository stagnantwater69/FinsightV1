import { describe, expect, it } from "vitest";
import { buildPaymentPlans, projectPaymentPlans, type PaymentPlanTerms } from "../../src/lib/paymentPlanComparison";
import { computeBudget } from "../../src/services/budget.service";
import { computeBudgetAvailability } from "../../src/services/budgetAvailability.service";
import { paymentBudgetPreview } from "../../src/services/paymentBudgetPreview";

const today = "2026-12-14";
const budget = computeBudget({
  month: "2026-12", today, pastExpenses: [], pastSales: [], spent: [], salesThisMonth: 0,
  categories: [
    { id: 1, name: "Equipment", costBehavior: "VARIABLE" },
    { id: 2, name: "Supplies", costBehavior: "VARIABLE" },
    { id: 3, name: "Rent", costBehavior: "FIXED" },
  ],
  largestRecords: [], nextOverrides: [],
  overrides: [{ categoryId: 1, amount: 4000 }, { categoryId: 2, amount: 8000 }, { categoryId: 3, amount: 2000 }],
});

function preview(terms: Partial<PaymentPlanTerms>, categoryId?: number) {
  const plan = buildPaymentPlans({ purchaseAmount: 6000, ...terms }, new Date(today));
  const availability = computeBudgetAvailability(budget, 12, "operating", [], "included");
  return projectPaymentPlans(plan, 18000, []).scenarios.map((scenario) =>
    paymentBudgetPreview({ ...budget, availability }, scenario, categoryId));
}

describe("payment budget preview", () => {
  it("shows the category overrun while preserving the original allowance for a deferred purchase", () => {
    const before = structuredClone(budget);
    expect(preview({ installmentTerm: 6, laterDate: "2027-01-01" }, 1)).toMatchObject([
      { before: 14000, after: 8000, dailyBefore: 1000, dailyAfter: 500, category: { name: "Equipment", before: 4000, after: -2000 } },
      { dueThisMonth: 0, dueLater: 6000, dailyAfter: 1000, after: 14000 },
      { dueThisMonth: 0, dueLater: 6000, dailyAfter: 1000, after: 14000 },
    ]);
    expect(budget).toEqual(before);
  });

  it("counts fees, deposit and first installment exactly once and handles no selected category", () => {
    expect(preview({ installment: {
      firstDueDate: "2026-12-31", downPayment: 1000.01, upfrontFee: 199.99, paymentAmount: 900, paymentCount: 6,
    }, laterDate: "2026-12-16" })).toMatchObject([
      { category: null, dailyAfter: 500 },
      { category: null, dueThisMonth: 2100, dueLater: 4500, dailyAfter: 825 },
      { category: null, dueThisMonth: 6000, dailyAfter: 500 },
    ]);
  });

  it("draws down a protected allocation before reducing everyday spending", () => {
    expect(preview({ purchaseAmount: 1500 }, 3)[0]).toMatchObject({ dailyAfter: 1000, category: { after: 500 } });
  });

  it("rejects a category outside this profile", () => {
    expect(() => preview({}, 44)).toThrow(/Category not found/);
  });

  it("never invents a daily figure when bill matching needs review", () => {
    const plan = buildPaymentPlans({ purchaseAmount: 23.45 }, new Date(today));
    const scenario = projectPaymentPlans(plan, 2000, []).scenarios[0]!;
    const availability = computeBudgetAvailability(budget, 12, "operating", [], "review");
    expect(paymentBudgetPreview({ ...budget, availability }, scenario, 1)).toMatchObject({
      before: 14000, after: 13976.55, dailyBefore: null, dailyAfter: null, billCoverage: "review",
    });
  });

  it("distinguishes an unset budget from an explicit zero allocation", () => {
    const plan = buildPaymentPlans({ purchaseAmount: 23.45 }, new Date(today));
    const scenario = projectPaymentPlans(plan, 2000, []).scenarios[0]!;
    const empty = computeBudget({
      month: "2026-12", today, pastExpenses: [], pastSales: [], spent: [], salesThisMonth: 0, largestRecords: [],
      categories: [{ id: 1, name: "Equipment", costBehavior: "VARIABLE" }], overrides: [], nextOverrides: [],
    });
    empty.availability = computeBudgetAvailability(empty, 12, "operating", [], "included");
    expect(paymentBudgetPreview(empty, scenario, 1)).toBeNull();
    empty.categories[0]!.overridden = true;
    empty.categories[0]!.status = "on_track";
    empty.availability = computeBudgetAvailability(empty, 12, "operating", [], "included");
    expect(paymentBudgetPreview(empty, scenario, 1)).toMatchObject({
      before: 0, after: -23.45, dailyAfter: 0, category: { before: 0, after: -23.45 },
    });
  });
});
