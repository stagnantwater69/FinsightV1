import { describe, expect, it } from "vitest";
import { buildAdvice, computeBudget, statusOf, type BudgetInput } from "../../src/services/budget.service";

const RENT = { id: 1, name: "Rent", costBehavior: "FIXED" as const };
const FOOD = { id: 2, name: "Ingredients", costBehavior: "VARIABLE" as const };
const MISC = { id: 3, name: "Supplies", costBehavior: "UNCLASSIFIED" as const };
const MIXED = { id: 4, name: "Phone bill", costBehavior: "MIXED" as const };

function input(overrides: Partial<BudgetInput> = {}): BudgetInput {
  return {
    month: "2026-12",
    today: "2026-12-10",
    categories: [RENT, FOOD, MISC],
    pastExpenses: [],
    pastSales: [],
    spent: [],
    salesThisMonth: 0,
    largestRecords: [],
    overrides: [],
    nextOverrides: [],
    ...overrides,
  };
}

const months = (amounts: Record<string, [number, number, number]>) =>
  Object.entries(amounts).flatMap(([month, [rent, food, misc]]) => [
    { month, categoryId: 1, amount: rent },
    { month, categoryId: 2, amount: food },
    { month, categoryId: 3, amount: misc },
  ]);

describe("base months", () => {
  it("averages the last 3 months that have spend, counting an empty category month as 0", () => {
    const r = computeBudget(input({
      pastExpenses: [
        ...months({ "2026-11": [8000, 3000, 0], "2026-10": [8000, 6000, 300], "2026-08": [8000, 0, 600], "2026-07": [9999, 9999, 9999] }),
      ],
    }));
    expect(r.basis.months).toEqual(["2026-11", "2026-10", "2026-08"]);
    const by = Object.fromEntries(r.categories.map((c) => [c.name, c.recommended]));
    expect(by).toEqual({ Rent: 8000, Ingredients: 3000, Supplies: 300 });
  });

  it("uses what there is with fewer than 3 months, and nothing with none", () => {
    const one = computeBudget(input({ pastExpenses: months({ "2026-11": [8000, 3000, 100] }) }));
    expect(one.basis.months).toEqual(["2026-11"]);
    expect(one.total.recommended).toBe(11100);

    const none = computeBudget(input());
    expect(none.basis.months).toEqual([]);
    expect(none.total.budget).toBe(0);
    expect(none.categories.every((c) => c.status === "no_budget")).toBe(true);
  });

  it("ignores the month being budgeted and later months", () => {
    const r = computeBudget(input({ pastExpenses: months({ "2026-12": [1, 1, 1], "2026-11": [100, 100, 100] }) }));
    expect(r.basis.months).toEqual(["2026-11"]);
  });
});

describe("sales cap", () => {
  it("scales only variable categories so the total equals average sales", () => {
    const r = computeBudget(input({
      pastExpenses: months({ "2026-11": [8000, 6000, 2000] }),
      pastSales: [{ month: "2026-11", amount: 12000 }],
    }));
    expect(r.basis).toMatchObject({ avgSales: 12000, capped: true });
    const by = Object.fromEntries(r.categories.map((c) => [c.name, c.recommended]));
    expect(by.Rent).toBe(8000);
    expect(by.Ingredients).toBe(2000);
    expect(by.Supplies).toBe(2000);
    expect(r.total.recommended).toBe(12000);
  });

  it("does not cap when sales cover spending or no sales are recorded", () => {
    expect(computeBudget(input({ pastExpenses: months({ "2026-11": [1, 1, 1] }), pastSales: [{ month: "2026-11", amount: 10 }] })).basis.capped).toBe(false);
    expect(computeBudget(input({ pastExpenses: months({ "2026-11": [1, 1, 1] }) })).basis.capped).toBe(false);
  });

  it("takes flexible categories to 0 when fixed bills alone exceed sales", () => {
    const r = computeBudget(input({ pastExpenses: months({ "2026-11": [8000, 2000, 0] }), pastSales: [{ month: "2026-11", amount: 5000 }] }));
    expect(r.categories.find((c) => c.name === "Rent")!.recommended).toBe(8000);
    expect(r.categories.find((c) => c.name === "Ingredients")!.recommended).toBe(0);
  });
});

describe("projection and status", () => {
  it("projects variable spend by pace and fixed spend as max(spent, budget)", () => {
    // Dec has 31 days; today is the 10th.
    const r = computeBudget(input({
      pastExpenses: months({ "2026-11": [8000, 3100, 0] }),
      spent: [{ categoryId: 1, amount: 8000 }, { categoryId: 2, amount: 1000 }],
    }));
    const rent = r.categories.find((c) => c.name === "Rent")!;
    const food = r.categories.find((c) => c.name === "Ingredients")!;
    expect(rent).toMatchObject({ projected: 8000, status: "on_track", remaining: 0 });
    expect(food).toMatchObject({ projected: 3100, status: "on_track", remaining: 2100 });
  });

  it("does not stretch a single payment across the month", () => {
    const r = computeBudget(input({
      pastExpenses: months({ "2026-11": [8000, 3000, 0] }),
      spent: [{ categoryId: 2, amount: 2000 }],
      largestRecords: [{ categoryId: 2, amount: 2000, date: "2026-12-02" }],
    }));
    // Paced, 2,000 by the 10th would project 6,200; one payment stays at the budget.
    expect(r.categories.find((c) => c.name === "Ingredients")).toMatchObject({ projected: 3000, status: "on_track" });
    // Over by one payment: no "spend less a day" advice, the spike tip explains it.
    const over = computeBudget(input({
      pastExpenses: months({ "2026-11": [8000, 3000, 0] }),
      spent: [{ categoryId: 2, amount: 3500 }],
      largestRecords: [{ categoryId: 2, amount: 3500, date: "2026-12-02" }],
    }));
    expect(over.advice.map((t) => t.message)).toEqual([
      "Ingredients is ₱500 over budget (17% above your 3-month average).",
      "One ₱3,500 Ingredients purchase on Dec 2 caused most of this.",
    ]);
  });

  it("uses the owner's override instead of the recommendation", () => {
    const r = computeBudget(input({ pastExpenses: months({ "2026-11": [8000, 3000, 0] }), overrides: [{ categoryId: 2, amount: 2500 }] }));
    expect(r.categories.find((c) => c.name === "Ingredients")).toMatchObject({ budget: 2500, recommended: 3000, overridden: true });
  });

  it("classifies statuses", () => {
    expect(statusOf(0, 0, 0)).toBe("no_budget");
    expect(statusOf(0, 5, 5)).toBe("over");
    expect(statusOf(100, 101, 101)).toBe("over");
    expect(statusOf(100, 50, 120)).toBe("at_risk");
    expect(statusOf(100, 50, 90)).toBe("on_track");
  });

  it("treats a past month as complete", () => {
    const r = computeBudget(input({ month: "2026-11", spent: [{ categoryId: 2, amount: 300 }] }));
    expect(r).toMatchObject({ daysElapsed: 30, daysInMonth: 30, asOf: "2026-11-30" });
    expect(r.nextMonth).toMatchObject({ month: "2026-12", estimate: false });
  });
});

describe("next month", () => {
  it("adds this month as the newest base month without carrying its overspend", () => {
    const r = computeBudget(input({
      pastExpenses: months({ "2026-11": [8000, 3000, 0], "2026-10": [8000, 3000, 0], "2026-09": [8000, 3000, 0] }),
      // Ingredients spent 6,000 by the 10th: projected 18,600, far over its 3,000 budget.
      spent: [{ categoryId: 1, amount: 8000 }, { categoryId: 2, amount: 6000 }],
    }));
    expect(r.nextMonth).toMatchObject({ month: "2027-01", estimate: true });
    expect(r.nextMonth.basis.months).toEqual(["2026-12", "2026-11", "2026-10"]);
    expect(r.nextMonth.categories.find((c) => c.name === "Ingredients")!.recommended).toBe(3000);
  });

  it("counts an under-budget month at its projected pace", () => {
    const r = computeBudget(input({
      pastExpenses: months({ "2026-11": [0, 3100, 0], "2026-10": [0, 3100, 0] }),
      spent: [{ categoryId: 2, amount: 0.01 }],
      today: "2026-12-31",
    }));
    expect(r.nextMonth.categories.find((c) => c.name === "Ingredients")!.recommended).toBe(2066.67);
  });

  it("shows saved next-month overrides", () => {
    const r = computeBudget(input({ pastExpenses: months({ "2026-11": [8000, 3000, 0] }), nextOverrides: [{ categoryId: 2, amount: 2000 }] }));
    expect(r.nextMonth.categories.find((c) => c.name === "Ingredients")).toMatchObject({ budget: 2000, overridden: true });
  });
});

describe("advice", () => {
  const base = months({ "2026-11": [8000, 3100, 310], "2026-10": [8000, 3100, 310], "2026-09": [8000, 3100, 310] });

  it("shows budget status for mixed and unclassified expenses without suggesting cuts", () => {
    const r = computeBudget(input({
      categories: [MISC, MIXED],
      pastExpenses: [{ month: "2026-11", categoryId: 3, amount: 300 }, { month: "2026-11", categoryId: 4, amount: 500 }],
      spent: [{ categoryId: 3, amount: 400 }, { categoryId: 4, amount: 600 }],
    }));
    expect(r.categories.map(({ status }) => status)).toEqual(["over", "over"]);
    expect(r.advice).toEqual([]);
  });

  it("ranks variable overspend, then fixed overspend, then spikes, then sales, at most 4", () => {
    const r = computeBudget(input({
      categories: [RENT, FOOD, { ...MISC, costBehavior: "VARIABLE" }],
      pastExpenses: base,
      pastSales: [{ month: "2026-11", amount: 50000 }],
      spent: [{ categoryId: 1, amount: 9500 }, { categoryId: 2, amount: 4000 }, { categoryId: 3, amount: 200 }],
      salesThisMonth: 1000,
      largestRecords: [{ categoryId: 2, amount: 3000, date: "2026-12-04" }, { categoryId: 1, amount: 1500, date: "2026-12-01" }],
    }));
    expect(r.advice.map((a) => a.kind)).toEqual(["variable_over", "variable_at_risk", "fixed_over", "spike"]);
    expect(r.advice[0]).toMatchObject({ categoryId: 2, amount: 900 });
    expect(r.advice[0]!.message).toBe("Ingredients is ₱900 over budget (29% above your 3-month average). Hold off on it for the 21 days left.");
    expect(r.advice[1]!.message).toBe("Supplies is on pace to end ₱310 over budget (100% above your 3-month average). Spend about ₱15/day less on it for the 21 days left.");
    expect(r.advice[2]!.message).toBe("Rent is ₱1,500 above your usual ₱8,000. Check whether a bill was recorded twice or the rate went up.");
    expect(r.advice[3]!.message).toBe("One ₱3,000 Ingredients purchase on Dec 4 caused most of this.");
  });

  it("warns when spending is above sales", () => {
    const r = computeBudget(input({ pastExpenses: base, spent: [{ categoryId: 1, amount: 8000 }], salesThisMonth: 2000 }));
    expect(r.advice).toEqual([{ kind: "above_sales", categoryId: null, amount: 6000, message: "This month's spending (₱8,000) is above your sales so far (₱2,000)." }]);
  });

  it("only flags a sales slowdown after a week with a usable comparison and a projected gap", () => {
    const history = {
      pastExpenses: [{ month: "2026-11", categoryId: 2, amount: 3100.25 }],
      pastSales: [{ month: "2026-11", amount: 5000 }],
    };
    const projection = (patch: Partial<BudgetInput>) => computeBudget(input({
      ...history, salesThisMonth: 1000, ...patch,
    })).advice.find(tip => tip.kind === "above_sales");
    expect(projection({})).toMatchObject({ amount: 0.25, message: expect.stringContaining("0.25") });
    expect(projection({ today: "2026-12-06", salesThisMonth: 250 })).toBeUndefined();
    expect(projection({ salesThisMonth: 1200 })).toBeUndefined();
    expect(projection({ salesThisMonth: 0 })).toBeUndefined();
    expect(projection({ pastSales: [] })).toBeUndefined();
    expect(projection({ today: "2026-12-31" })).toBeUndefined();
  });

  it("says all is well when every category is on track", () => {
    const r = computeBudget(input({ pastExpenses: base, spent: [{ categoryId: 2, amount: 500 }] }));
    expect(r.advice).toEqual([{ kind: "on_track", categoryId: null, amount: 10910, message: "You are within budget in every category. ₱10,910 left to spend this month." }]);
  });

  it("gives the total no budget, not over, when nothing is budgeted or owner-set", () => {
    const r = computeBudget(input({ spent: [{ categoryId: 2, amount: 500 }] }));
    expect(r.categories.every((c) => c.status === "no_budget")).toBe(true);
    expect(r.total).toMatchObject({ budget: 0, spent: 500, status: "no_budget" });
    // An owner's explicit 0 is still a budget for the total.
    const owned = computeBudget(input({ spent: [{ categoryId: 2, amount: 500 }], overrides: [{ categoryId: 2, amount: 0 }] }));
    expect(owned.total.status).toBe("over");
  });

  it("treats spending in a category with no history as unbudgeted, not over", () => {
    const r = computeBudget(input({
      pastExpenses: months({ "2026-11": [8000, 3000, 0] }),
      spent: [{ categoryId: 2, amount: 500 }, { categoryId: 3, amount: 650 }],
    }));
    expect(r.categories.find((c) => c.name === "Supplies")).toMatchObject({ budget: 0, spent: 650, status: "no_budget" });
    expect(r.advice).toEqual([{ kind: "unbudgeted", categoryId: 3, amount: 650, message: "₱650 went to Supplies, which has no budget yet. Set one so FinSight can track it." }]);
    // An owner's own 0 is a budget: spending past it is over.
    const owned = computeBudget(input({ pastExpenses: months({ "2026-11": [8000, 3000, 0] }), spent: [{ categoryId: 3, amount: 650 }], overrides: [{ categoryId: 3, amount: 0 }] }));
    expect(owned.categories.find((c) => c.name === "Supplies")!.status).toBe("over");
  });

  it("names several unbudgeted categories in one tip", () => {
    const r = computeBudget(input({
      categories: [RENT, FOOD, MISC, MIXED],
      spent: [{ categoryId: 2, amount: 300 }, { categoryId: 3, amount: 650 }, { categoryId: 4, amount: 100 }],
    }));
    expect(r.advice).toEqual([{ kind: "unbudgeted", categoryId: null, amount: 1050, message: "₱1,050 went to Supplies, Ingredients and Phone bill, which have no budget yet. Set one for each so FinSight can track them." }]);
  });

  it("says a variable overspend is partly expected when sales are up too", () => {
    const r = computeBudget(input({
      pastExpenses: base,
      pastSales: [{ month: "2026-11", amount: 31000 }, { month: "2026-10", amount: 31000 }, { month: "2026-09", amount: 31000 }],
      spent: [{ categoryId: 2, amount: 4000 }],
      // 15,500 by the 10th is on pace for 48,050: 55% above the 31,000 average.
      salesThisMonth: 15500,
    }));
    expect(r.advice[0]!.message).toBe("Ingredients is ₱900 over budget (29% above your 3-month average). Your sales are also on pace to be 55% above average, so some of this is expected. Hold off on it for the 21 days left.");
  });

  it("gives no advice when there is no budget at all", () => {
    expect(buildAdvice({
      lines: [],
      total: { budget: 0, recommended: 0, spent: 0, remaining: 0, projected: 0, status: "no_budget" },
      daysLeft: 3,
      daysElapsed: 28,
      salesThisMonth: 0,
      tracksSales: false,
      largestRecords: [],
    })).toEqual([]);
  });
});
