import { describe, expect, it } from "vitest";
import { formatMoney } from "./Money";
import { progressPercentText, roundMoneyToCentavos } from "../lib/money";

/**
 * Every peso figure in the app is rendered through this. It is the single
 * place a formatting mistake would be invisible in code review and wrong on
 * every screen at once, which is exactly why it exists as one function — and
 * why it should have been tested before now.
 */
describe("formatMoney", () => {
  it.each([
    [50, "₱50.00"],
    [50.5, "₱50.50"],
    [1_250.75, "₱1,250.75"],
    [1_234_567, "₱1,234,567.00"],
    [0, "₱0.00"],
    [-0.01, "−₱0.01"],
    [1.005, "₱1.01"],
    [-1.005, "−₱1.01"],
  ])("displays %s with a peso sign and two decimals", (value, expected) => {
    expect(formatMoney(value)).toBe(expected);
  });

  it("allows a bare amount with an explicit signed delta", () => {
    expect(formatMoney(250, { bare: true })).toBe("250.00");
    expect(formatMoney(50, { signed: true })).toBe("+₱50.00");
    expect(formatMoney(-1234.5, { bare: true, signed: true })).toBe("−1,234.50");
  });

  it("preserves the public showcase's optional whole-peso display", () => {
    expect(formatMoney(1234.6, { bare: true, decimals: false })).toBe("1,235");
  });
});

describe("roundMoneyToCentavos", () => {
  it.each([
    [0, 0], [-0, 0], [1e-12, 0], [-1e-12, 0],
    [0.3 - (0.1 + 0.2), 0], [0.7 - 0.2, 0.5],
    [0.495, 0.5], [0.4999, 0.5], [0.5, 0.5],
    [0.01, 0.01], [-0.01, -0.01], [1234.4, 1234.4], [1234.5, 1234.5],
    [-1234.565, -1234.57], [9_007_199_254_740.99, 9_007_199_254_740.99],
  ])("rounds %s to %s centavo-exact, with no negative zero", (value, expected) => {
    const rounded = roundMoneyToCentavos(value);
    expect(rounded).toBe(expected);
    expect(Object.is(rounded, -0)).toBe(false);
  });

  it("passes values too large for whole-centavo integers through unchanged", () => {
    expect(roundMoneyToCentavos(1e20)).toBe(1e20);
    expect(roundMoneyToCentavos(-1e20)).toBe(-1e20);
  });
});

describe("formatMoney at the rounding boundaries", () => {
  it.each([
    [0, "+₱0.00"], [-0, "+₱0.00"], [1e-12, "+₱0.00"], [-1e-12, "+₱0.00"],
    [0.3 - (0.1 + 0.2), "+₱0.00"], [0.7 - 0.2, "+₱0.50"],
    [0.495, "+₱0.50"], [0.4999, "+₱0.50"], [0.5, "+₱0.50"],
    [0.01, "+₱0.01"], [-0.01, "−₱0.01"],
    [1234.4, "+₱1,234.40"], [1234.5, "+₱1,234.50"], [-1234.5, "−₱1,234.50"],
    [12_345_678.49, "+₱12,345,678.49"],
  ])("signs %s as %s", (value, expected) => {
    expect(formatMoney(value, { signed: true })).toBe(expected);
  });

  it("never prints a minus on a figure that reads as zero", () => {
    for (const value of [-0, -1e-12, -0.004, 0.3 - (0.1 + 0.2)]) {
      expect(formatMoney(value)).toBe("₱0.00");
    }
  });
});

describe("progressPercentText", () => {
  it.each([
    [0, "0"], [-0.3, "0"], [49.5, "50"], [99.4, "99"], [99.5, "<100"], [99.99955, "<100"],
    [100, "100"], [100.4, ">100"], [100.5, "101"], [150, "150"],
  ])("labels %s%% as %s", (percent, expected) => {
    expect(progressPercentText(percent)).toBe(expected);
  });
});
