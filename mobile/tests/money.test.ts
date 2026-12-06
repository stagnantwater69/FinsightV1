import { describe, expect, it } from "vitest";
import { alertKindFromType, amountInputError, compactAmount, formatMoney, formatPercent, roundMoneyToCentavos } from "../src/lib/money";

/**
 * The only genuinely reusable pure logic in the mobile app.
 *
 * Everything else here is either a screen (verified by a real device pass) or a
 * thin call to the backend (already covered by the backend's 252-test suite).
 * Formatting is worth pinning because it must match web EXACTLY — the same
 * record has to read identically on both platforms.
 */
describe("formatMoney — must match web/src/components/Money.tsx", () => {
  it("formats whole pesos with a PHP prefix and thousands separators", () => {
    expect(formatMoney(48500)).toBe("PHP 48,500");
    expect(formatMoney(0)).toBe("PHP 0");
    expect(formatMoney(1234567)).toBe("PHP 1,234,567");
  });

  it("rounds to whole pesos by default", () => {
    expect(formatMoney(5000.49)).toBe("PHP 5,000");
    expect(formatMoney(5000.5)).toBe("PHP 5,001");
  });

  it("shows centavos when asked", () => {
    expect(formatMoney(1220.5, { decimals: true })).toBe("PHP 1,220.50");
    expect(formatMoney(8.7, { decimals: true })).toBe("PHP 8.70");
  });

  it("shows centavos only when they are not zero in auto mode", () => {
    expect(formatMoney(3600, { decimals: "auto" })).toBe("PHP 3,600");
    expect(formatMoney(3600.5, { decimals: "auto" })).toBe("PHP 3,600.50");
    expect(formatMoney(0.09, { decimals: "auto" })).toBe("PHP 0.09");
    expect(formatMoney(3600.004, { decimals: "auto" })).toBe("PHP 3,600");
    expect(formatMoney(-12.3, { decimals: "auto", bare: true })).toBe("−12.30");
  });

  it("drops the prefix in bare mode, for columns whose header carries it", () => {
    expect(formatMoney(5000, { bare: true })).toBe("5,000");
  });

  it("uses a real minus sign for negatives, not a hyphen", () => {
    // U+2212, which aligns with digits in a tabular face; a hyphen does not.
    expect(formatMoney(-5000)).toBe("−PHP 5,000");
  });

  it("shows an explicit + only when signed is requested", () => {
    expect(formatMoney(500, { signed: true })).toBe("+PHP 500");
    expect(formatMoney(-500, { signed: true })).toBe("−PHP 500");
    expect(formatMoney(500)).toBe("PHP 500");
  });

  it("shows centavos for a nonzero amount that would round to PHP 0", () => {
    expect(formatMoney(-0.01)).toBe("−PHP 0.01");
    expect(formatMoney(0.01, { signed: true })).toBe("+PHP 0.01");
    expect(formatMoney(0.49)).toBe("PHP 0.49");
    expect(formatMoney(0.5)).toBe("PHP 1");
    expect(formatMoney(0)).toBe("PHP 0");
    expect(formatMoney(0, { signed: true })).toBe("+PHP 0");
    expect(formatMoney(1234.4)).toBe("PHP 1,234");
    // A sub-centavo residue is zero for both precision and sign.
    expect(formatMoney(1e-12)).toBe("PHP 0");
    expect(formatMoney(-1e-12)).toBe("PHP 0");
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

describe("roundMoneyToCentavos — display-only centavo boundary, same as web/src/lib/money.ts", () => {
  it.each([
    [0, 0], [-0, 0], [1e-12, 0], [-1e-12, 0], [0.3 - (0.1 + 0.2), 0],
    [0.7 - 0.2, 0.5], [0.495, 0.5], [0.4999, 0.5], [0.5, 0.5], [0.004, 0],
    [0.01, 0.01], [-0.01, -0.01], [1.005, 1.01], [-1.005, -1.01],
    [1234.4, 1234.4], [1234.5, 1234.5], [1e12 + 0.25, 1e12 + 0.25],
  ])("%s -> %s", (value, expected) => {
    const rounded = roundMoneyToCentavos(value);
    expect(rounded).toBe(expected);
    // A residue never becomes a signed zero that could render as a loss.
    if (expected === 0) expect(Object.is(rounded, -0)).toBe(false);
  });

  it("passes through values too large for whole-centavo integers, and non-finite input, unchanged", () => {
    expect(roundMoneyToCentavos(1e15)).toBe(1e15);
    expect(roundMoneyToCentavos(Infinity)).toBe(Infinity);
    expect(roundMoneyToCentavos(-Infinity)).toBe(-Infinity);
    expect(roundMoneyToCentavos(NaN)).toBeNaN();
  });
});

describe("formatMoney — centavo boundaries", () => {
  it.each([
    [0, "+PHP 0"], [-0, "+PHP 0"], [1e-12, "+PHP 0"], [-1e-12, "+PHP 0"],
    [0.3 - (0.1 + 0.2), "+PHP 0"], [0.01, "+PHP 0.01"], [-0.01, "−PHP 0.01"],
    [-0.004, "+PHP 0"], [-0.005, "−PHP 0.01"], [0.4999, "+PHP 1"], [-0.495, "−PHP 1"],
  ])("signed %s reads %s", (value, expected) => {
    expect(formatMoney(value, { signed: true })).toBe(expected);
  });

  it("keeps whole-peso rounding above the sub-peso band", () => {
    expect(formatMoney(1234.5)).toBe("PHP 1,235");
    expect(formatMoney(-1234.5, { signed: true })).toBe("−PHP 1,235");
    expect(formatMoney(0.4999, { decimals: true })).toBe("PHP 0.50");
    expect(formatMoney(0.495, { decimals: true })).toBe("PHP 0.50");
  });

  it("formats large values without losing grouping", () => {
    expect(formatMoney(1e12 + 0.25, { decimals: true })).toBe("PHP 1,000,000,000,000.25");
    expect(formatMoney(-9_876_543_210.5)).toBe("−PHP 9,876,543,211");
  });

  // Pinned as currently defined on both platforms; callers guard non-finite values before formatting.
  it("renders non-finite input as currently defined", () => {
    expect(formatMoney(NaN)).toBe("PHP NaN");
    expect(formatMoney(Infinity)).toBe("PHP ∞");
    expect(formatMoney(-Infinity)).toBe("−PHP ∞");
  });
});

describe("formatPercent", () => {
  it("defaults to one decimal place", () => {
    expect(formatPercent(22.68)).toBe("22.7%");
    expect(formatPercent(100)).toBe("100.0%");
  });
  it("honours a requested precision", () => {
    expect(formatPercent(22.68, 0)).toBe("23%");
  });
});

describe("alertKindFromType — maps backend Notification.type onto the alert family", () => {
  it("maps the three real backend types", () => {
    expect(alertKindFromType("Possible Duplicate")).toBe("duplicate");
    expect(alertKindFromType("Large Expense Flag")).toBe("large-expense");
    expect(alertKindFromType("Needs Review")).toBe("needs-review");
  });

  it("is case-insensitive", () => {
    expect(alertKindFromType("possible duplicate")).toBe("duplicate");
  });

  it("gives NOTIFICATION_TYPES.RECURRING_SCHEDULE its own kind, not the info fallback", () => {
    // Web maps the same string to "recurring" (web/src/components/Alert.tsx).
    // A watched payment going missed is the reason the schedule exists, so it
    // must not read as "For your information" on mobile.
    expect(alertKindFromType("Recurring Schedule")).toBe("recurring");
    expect(alertKindFromType("recurring schedule")).toBe("recurring");
  });

  it("falls back to info for an unrecognised type rather than throwing", () => {
    // The backend column is VARCHAR, not an enum, so an unknown value is
    // possible and must still render.
    expect(alertKindFromType("Something New")).toBe("info");
  });
});

describe("compactAmount", () => {
  it.each([
    [999_999, "1M"],
    [999_950, "1M"],
    [999_949, "999.9k"],
    [1_250_000, "1.3M"],
    [999.5, "1k"],
    [999.4, "999"],
    [12_345, "12.3k"],
    [-999_999, "-1M"],
    [-999.5, "-1k"],
    [0, "0"],
  ])("%s -> %s", (value, expected) => {
    expect(compactAmount(value)).toBe(expected);
  });
});

describe("amountInputError — what a manual amount box accepts before saving", () => {
  const DECIMALS = "Use up to 2 decimal places, like 1250.50.";
  const MAX = "Enter an amount of 9,999,999,999.99 or less.";
  const FORMAT = "Enter the amount in numbers, like 1250.50.";
  const ZERO = "Enter an amount greater than zero.";

  // Counted on the typed text: Number("1.000") is 1, but the server's 2-decimal rule sees three places.
  it.each(["1.234", "0.001", "1.000"])("refuses %j for having more than 2 decimal places", (typed) => {
    expect(amountInputError(typed)).toBe(DECIMALS);
  });

  it.each(["1.10", "1250.", ".5", "1,250.50", " 12.5 ", "9999999999.99", "9,999,999,999.99"])("accepts %j", (typed) => {
    expect(amountInputError(typed)).toBeNull();
  });

  it.each(["10000000000.00", "10000000000"])("refuses %j above the Decimal(12,2) maximum", (typed) => {
    expect(amountInputError(typed)).toBe(MAX);
  });

  it.each(["12,50", "1e3"])("refuses %j as not a plain number", (typed) => {
    expect(amountInputError(typed)).toBe(FORMAT);
  });

  it.each(["", "0", "-5"])("refuses %j as not above zero", (typed) => {
    expect(amountInputError(typed)).toBe(ZERO);
  });
});
