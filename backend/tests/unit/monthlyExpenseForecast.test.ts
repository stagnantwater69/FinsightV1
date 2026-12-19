import { describe, expect, it } from "vitest";
import { projectMonthlyExpenses } from "../../src/services/monthlyExpenseForecast.service";

const today = new Date("2026-12-15");
let id = 0;
function entry(day: string, amount = 250, categoryId = 1) {
  return {
    id: ++id, date: new Date(day), amount, categoryId, vendor: null, fixed: categoryId === 2,
    description: categoryId === 2 ? "Rent" : "Restock",
    category: categoryId === 2 ? "Rent" : "Supplies",
  };
}

const history = ["09", "10", "11"].flatMap(month => [
  ...["01", "10", "18", "25"].map(day => entry(`2026-${month}-${day}`)),
  entry(`2026-${month}-15`, 5000, 2),
]);
const month = [entry("2026-12-02", 100), entry("2026-12-13", 200)];
const rent = { id: 1, categoryId: 2, vendor: null, label: "Rent", intervalDays: 30, expectedAmount: 5000,
  nextDueDate: today, lastRecordedDate: null, createdAt: new Date("2026-09-01") };

describe("monthly expense forecast", () => {
  it.each([0, 1800.51, 5000])("counts the bill once with %s paid", (paid) => {
    const rows = [...history, ...month, ...(paid ? [entry("2026-12-15", paid, 2)] : [])];
    const result = projectMonthlyExpenses(today, rows, [], [rent], "Asia/Manila");
    expect(result).toMatchObject({
      recorded: 300 + paid, remaining: 700, amount: 6000, status: "ready", months: 3, driver: "Supplies",
    });
    expect(result.unpaid).toBeCloseTo(5000 - paid, 2);
  });

  it("keeps a large current purchase once, ignoring one-time history and future records", () => {
    const result = projectMonthlyExpenses(today, [
      ...history, ...month, entry("2026-10-20", 90000, 3), entry("2026-12-14", 8000),
      entry("2026-12-31", 60000),
    ], [], null, "UTC");
    expect(result).toMatchObject({ amount: 13300, recorded: 8300, remaining: 5000,
      concentrated: true, usesPace: false, billsIncluded: false });
  });

  it("limits daily projections to frequent variable spending and rounds to centavos", () => {
    const result = projectMonthlyExpenses(today, [
      ...history, ...month, entry("2026-12-05", 50), entry("2026-12-14", 50),
      entry("2026-12-01", 5000, 2),
    ], [], null, "UTC");
    expect(result).toMatchObject({ amount: 5826.67, recorded: 5400, remaining: 426.67, usesPace: true });
  });

  it("withholds a forecast for sparse, pending or ambiguous records", () => {
    const rows = [...history, ...month];
    expect(projectMonthlyExpenses(today, month, [], null, "UTC")).toMatchObject({ status: "history", amount: null });
    expect(projectMonthlyExpenses(today, history, [], null, "UTC")).toMatchObject({ status: "sparse", amount: null });
    expect(projectMonthlyExpenses(today, rows, [today], null, "UTC")).toMatchObject({ status: "review", amount: null });
    expect(projectMonthlyExpenses(today, rows, [new Date("2026-10-14"), new Date("2026-11-13")], null, "UTC"))
      .toMatchObject({ status: "history", months: 1, amount: null });
    expect(projectMonthlyExpenses(today, rows, [], [rent, { ...rent, id: 2 }], "UTC"))
      .toMatchObject({ status: "bills", unpaid: 0, amount: null });
  });

  it("does not project another day at month end", () => {
    expect(projectMonthlyExpenses(new Date("2026-12-31"), [...history, ...month], [], null, "UTC"))
      .toMatchObject({ status: "month_end", recorded: 300, remaining: 0, amount: 300 });
  });

  it("uses two comparable months without carrying a single unusual category forward", () => {
    const rows = [...history.filter(r => r.date.getUTCMonth() !== 8), ...month,
      entry("2026-11-22", 200), entry("2026-11-24", 15000, 3)];
    expect(projectMonthlyExpenses(today, rows, [], null, "UTC")).toMatchObject({
      status: "ready", months: 2, recorded: 300, amount: 6100, remaining: 5800,
    });
  });
});
