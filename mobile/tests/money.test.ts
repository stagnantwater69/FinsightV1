import { describe, expect, it } from "vitest";
import { alertKindFromType, amountInputError, compactAmount, formatMoney, formatPercent, roundMoneyToCentavos } from "../src/lib/money";

describe("formatMoney", () => {
  it.each([
    [0, "₱0.00"], [50, "₱50.00"], [50.5, "₱50.50"], [1250.75, "₱1,250.75"],
    [1234567, "₱1,234,567.00"], [5000.49, "₱5,000.49"], [3600.004, "₱3,600.00"],
    [0.005, "₱0.01"], [-0.005, "−₱0.01"], [0.499999999, "₱0.50"],
    [0.7 - 0.2, "₱0.50"], [-0.499999999, "−₱0.50"], [-0.49, "−₱0.49"],
    [1.005, "₱1.01"], [-1.005, "−₱1.01"], [1e-12, "₱0.00"], [-1e-12, "₱0.00"],
    [1e12 + 0.25, "₱1,000,000,000,000.25"], [-9_876_543_210.5, "−₱9,876,543,210.50"],
  ])("formats %s as %s", (value, expected) => {
    expect(formatMoney(value)).toBe(expected);
  });

  it("drops the prefix in bare mode", () => {
    expect(formatMoney(5000, { bare: true })).toBe("5,000.00");
    expect(formatMoney(-12.3, { bare: true })).toBe("−12.30");
  });

  it("renders non-finite input", () => {
    expect(formatMoney(NaN)).toBe("₱NaN");
    expect(formatMoney(Infinity)).toBe("₱∞");
    expect(formatMoney(-Infinity)).toBe("−₱∞");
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
    [0, "+₱0.00"], [-0, "+₱0.00"], [1e-12, "+₱0.00"], [-1e-12, "+₱0.00"],
    [0.3 - (0.1 + 0.2), "+₱0.00"], [0.01, "+₱0.01"], [-0.01, "−₱0.01"],
    [-0.004, "+₱0.00"], [-0.005, "−₱0.01"], [0.4999, "+₱0.50"], [-0.495, "−₱0.50"],
    [500, "+₱500.00"], [-500, "−₱500.00"],
  ])("signed %s reads %s", (value, expected) => {
    expect(formatMoney(value, { signed: true })).toBe(expected);
  });

  it("keeps the requested sign in bare mode", () => {
    expect(formatMoney(-0, { bare: true, signed: true })).toBe("+0.00");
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
    [999_999, "1.00M"],
    [999_995, "1.00M"],
    [999_994, "999.99K"],
    [1_250_000, "1.25M"],
    [999.995, "1.00K"],
    [999.5, "999.50"],
    [12_345, "12.35K"],
    [-999_999, "−1.00M"],
    [-999.5, "−999.50"],
    [0, "0.00"],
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
