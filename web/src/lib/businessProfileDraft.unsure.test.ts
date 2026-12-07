import { describe, expect, it } from "vitest";
import {
  EMPTY_DRAFT,
  applyExpensesUnsure,
  draftFromProfile,
  isVeryLowEstimate,
  toBusinessProfileInput,
  validateNumbers,
} from "./businessProfileDraft";
import type { BusinessProfileInput } from "./types";

const base = { ...EMPTY_DRAFT, name: "Store", type: "Services", availableFunds: "500" };
const saved: BusinessProfileInput = {
  name: "Store", type: "Services", availableFunds: 500, expectedMonthlyExpenses: 40_000, operatingDays: 26, largeExpenseThresholdPercent: 12.5,
};

describe("\"I'm not sure yet\" estimate", () => {
  it("sends null, never 0, and needs no number to pass validation", () => {
    const draft = applyExpensesUnsure({ ...base, expectedMonthlyExpenses: "1200" }, true);
    expect(draft.expectedMonthlyExpenses).toBe("");
    expect(validateNumbers(draft).expectedMonthlyExpenses).toBeUndefined();
    expect(toBusinessProfileInput(draft).expectedMonthlyExpenses).toBeNull();
  });

  it("reopens an unknown estimate as unsure and keeps the saved threshold percent", () => {
    const draft = draftFromProfile({ ...saved, expectedMonthlyExpenses: null });
    expect(draft.expensesUnsure).toBe(true);
    expect(toBusinessProfileInput(draft)).toMatchObject({ expectedMonthlyExpenses: null, largeExpenseThresholdPercent: 12.5 });
  });

  it("still requires a number when the owner has not chosen unsure", () => {
    expect(validateNumbers(base).expectedMonthlyExpenses).toMatch(/I'm not sure yet/);
  });

  it("asks about an estimate above 0 and under PHP 1,000 without changing it", () => {
    expect(isVeryLowEstimate({ ...base, expectedMonthlyExpenses: "1" })).toBe(true);
    expect(isVeryLowEstimate({ ...base, expectedMonthlyExpenses: "999.99" })).toBe(true);
    expect(isVeryLowEstimate({ ...base, expectedMonthlyExpenses: "1000" })).toBe(false);
    expect(isVeryLowEstimate({ ...base, expectedMonthlyExpenses: "0" })).toBe(false);
    expect(toBusinessProfileInput({ ...base, expectedMonthlyExpenses: "1" }).expectedMonthlyExpenses).toBe(1);
  });
});
