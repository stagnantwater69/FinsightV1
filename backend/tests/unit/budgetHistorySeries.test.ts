import { describe, expect, it } from "vitest";
import { buildBudgetSeries, summarizeBudgetMonth } from "../../src/services/budgetHistorySeries";

const sample = {
  month: "2024-02",
  today: "2024-02-03",
  allocations: [{ categoryId: 1, amount: 100.03 }, { categoryId: 2, amount: 50 }],
  actuals: new Map([["2024-02-01", 10.01], ["2024-02-02", 5]]),
  openDays: new Map([["2024-02-01", true], ["2024-02-04", true]]),
  bills: [{ categoryId: 2, dueDate: "2024-02-02", amount: 50 }],
  projection: 170.02,
};

describe("daily budget history", () => {
  it("spreads the unassigned amount over open days and includes bills and spending on closed days", () => {
    const days = buildBudgetSeries(sample);
    expect(days).toHaveLength(29);
    expect(days[0]).toMatchObject({ planned: 50.01, actual: 10.01, forecast: null });
    expect(days[1]).toMatchObject({ planned: 100.01, actual: 15.01 });
    expect(days[2]).toMatchObject({ actual: 15.01, forecast: 15.01 });
    expect(days[3]).toMatchObject({ planned: 150.03, actual: null });
    expect(days.at(-1)).toEqual({ date: "2024-02-29", planned: 150.03, actual: null, forecast: 170.02 });
  });
  it("caps scheduled payments at their own allocation and ignores unrelated categories", () => {
    const days = buildBudgetSeries({ ...sample, bills: [
      { categoryId: 2, dueDate: "2024-02-02", amount: 65 },
      { categoryId: 3, dueDate: "2024-02-02", amount: 99 },
    ] });
    expect(days[1]?.planned).toBe(100.01);
    expect(days.at(-1)?.planned).toBe(150.03);
  });
  it("keeps a closed month's totals without projecting or dividing by zero", () => {
    const days = buildBudgetSeries({ ...sample, today: "2024-03-01", openDays: new Map() });
    expect(days.every((p) => p.forecast === null)).toBe(true);
    expect(days.at(-1)).toMatchObject({ actual: 15.01, planned: 150.03 });
  });
  it("reports first and latest snapshots independently of live estimates", () => {
    const first = { revision: 1, lines: [{ categoryId: 1, amount: 50000 }] };
    const latest = { revision: 2, lines: [{ categoryId: 1, amount: 55000 }] };
    const summary = summarizeBudgetMonth("2024-02", 52000, 11000, first, latest);
    expect(summary).toMatchObject({ original: 50000, revised: 55000, actual: 52000, revision: 2, source: "approved" });
    expect(summarizeBudgetMonth("2024-02", 3, 7)).toMatchObject({ original: null, revised: 7, source: "estimated" });
    expect(summarizeBudgetMonth("2024-02", 3, 7, { ...first, revision: 0 }, latest).source).toBe("captured");
  });
});
