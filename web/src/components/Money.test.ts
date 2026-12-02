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
  it("shows whole pesos by default, because summaries read faster without centavos", () => {
    expect(formatMoney(5000)).toBe("PHP 5,000");
  });

  it("shows centavos on request", () => {
    expect(formatMoney(1234.5, { decimals: true })).toBe("PHP 1,234.50");
  });

  it("groups thousands", () => {
    expect(formatMoney(1234567, { decimals: true })).toBe("PHP 1,234,567.00");
  });

  it("drops the prefix where a column header already carries it", () => {
    expect(formatMoney(250, { bare: true })).toBe("250");
  });

  /**
   * A minus sign (U+2212), not a hyphen. It aligns with digits in the tabular
   * figure face, which a hyphen does not — a column of negative amounts made of
   * hyphens visibly fails to line up.
   */
  it("uses a true minus sign for negatives", () => {
    expect(formatMoney(-500)).toBe("−PHP 500");
    expect(formatMoney(-500)).not.toContain("-");
  });

  it("shows an explicit + only when asked, for deltas", () => {
    expect(formatMoney(500, { signed: true })).toBe("+PHP 500");
    expect(formatMoney(-500, { signed: true })).toBe("−PHP 500");
    // Unsigned is the default: an ordinary amount should not look like a change.
    expect(formatMoney(500)).toBe("PHP 500");
  });

  it("does not sign zero as negative", () => {
    expect(formatMoney(0)).toBe("PHP 0");
    expect(formatMoney(0, { signed: true })).toBe("+PHP 0");
  });

  it("rounds to whole pesos rather than truncating", () => {
    expect(formatMoney(1234.6)).toBe("PHP 1,235");
    expect(formatMoney(1234.4)).toBe("PHP 1,234");
  });

  it("shows centavos for a nonzero amount that would round to PHP 0", () => {
    expect(formatMoney(0, { signed: true })).toBe("+PHP 0");
    expect(formatMoney(0.01, { signed: true })).toBe("+PHP 0.01");
    expect(formatMoney(-0.01, { signed: true })).toBe("−PHP 0.01");
    expect(formatMoney(0.49, { signed: true })).toBe("+PHP 0.49");
    expect(formatMoney(0.5, { signed: true })).toBe("+PHP 1");
    expect(formatMoney(1234.4, { signed: true })).toBe("+PHP 1,234");
    expect(formatMoney(0.49)).toBe("PHP 0.49");
    expect(formatMoney(0.49, { decimals: true })).toBe("PHP 0.49");
    // A sub-centavo residue is zero for both precision and sign.
    expect(formatMoney(1e-12)).toBe("PHP 0");
    expect(formatMoney(-1e-12)).toBe("PHP 0");
  });

  it("combines options", () => {
    expect(formatMoney(-1234.5, { decimals: true, bare: true, signed: true })).toBe("−1,234.50");
  });

  it.each([
    [0.005, "PHP 0.01"], [-0.005, "−PHP 0.01"],
    [0.499999999, "PHP 1"], [0.7 - 0.2, "PHP 1"],
    [0.5, "PHP 1"], [-0.499999999, "−PHP 1"],
  ])("normalizes %s to whole centavos before choosing precision", (value, expected) => {
    expect(formatMoney(value)).toBe(expected);
  });

  it("normalizes residue signs without losing explicit decimals or bare mode", () => {
    expect(formatMoney(-1e-12, { signed: true })).toBe("+PHP 0");
    expect(formatMoney(-1e-12, { decimals: true })).toBe("PHP 0.00");
    expect(formatMoney(-0, { decimals: true, bare: true, signed: true })).toBe("+0.00");
    expect(formatMoney(1.005, { decimals: true })).toBe("PHP 1.01");
    expect(formatMoney(-1.005, { decimals: true })).toBe("−PHP 1.01");
    expect(formatMoney(-0.49)).toBe("−PHP 0.49");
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
    [0, "+PHP 0"], [-0, "+PHP 0"], [1e-12, "+PHP 0"], [-1e-12, "+PHP 0"],
    [0.3 - (0.1 + 0.2), "+PHP 0"], [0.7 - 0.2, "+PHP 1"],
    [0.495, "+PHP 1"], [0.4999, "+PHP 1"], [0.5, "+PHP 1"],
    [0.01, "+PHP 0.01"], [-0.01, "−PHP 0.01"],
    [1234.4, "+PHP 1,234"], [1234.5, "+PHP 1,235"], [-1234.5, "−PHP 1,235"],
    [12_345_678.49, "+PHP 12,345,678"],
  ])("signs %s as %s", (value, expected) => {
    expect(formatMoney(value, { signed: true })).toBe(expected);
  });

  it("never prints a minus on a figure that reads as zero", () => {
    for (const value of [-0, -1e-12, -0.004, 0.3 - (0.1 + 0.2)]) {
      expect(formatMoney(value)).toBe("PHP 0");
      expect(formatMoney(value, { decimals: true })).toBe("PHP 0.00");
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
