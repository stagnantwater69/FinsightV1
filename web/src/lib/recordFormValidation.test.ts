import { describe, expect, it } from "vitest";
import { firstInvalidField, RECORD_FIELD_ORDER, validateRecordFields } from "./recordFormValidation";

/**
 * The one validator every add/edit record form shares. Decimals are counted on
 * the typed text because Number("1.000") is 1, and the upper bound mirrors the
 * backend's MAX_MONEY_AMOUNT so the form refuses what the API would.
 */

const DECIMALS = "Use up to 2 decimal places, like 1250.50.";
const TOO_LARGE = "Enter an amount of 9,999,999,999.99 or less.";

function amountError(text: string) {
  const amount = text === "" ? "" : Number(text);
  return validateRecordFields("sales", { amount, amountText: text, description: "Daily sales", date: "2026-03-04" }).amount;
}

describe("validateRecordFields: amount", () => {
  it.each(["1.234", "0.001", "1.000"])("refuses %s as more than 2 decimal places", (text) => {
    expect(amountError(text)).toBe(DECIMALS);
  });

  it.each(["1.10", "1250.", ".5", "1250.50", "9999999999.99"])("accepts %s", (text) => {
    expect(amountError(text)).toBeUndefined();
  });

  it("refuses an amount over the backend maximum", () => {
    expect(amountError("10000000000")).toBe(TOO_LARGE);
  });

  it("asks for an amount when empty and a positive one when zero", () => {
    expect(amountError("")).toBe("Enter the amount.");
    expect(amountError("0")).toBe("Enter an amount greater than 0.");
  });

  it("accepts an amount set by a load or duplicate with no typed text", () => {
    expect(validateRecordFields("expense", { amount: 1250.5, amountText: "", description: "Rice", categoryId: 2, date: "2026-03-04" })).toEqual({});
    expect(validateRecordFields("sales", { amount: 1250.5, description: "Daily sales", date: "2026-03-04" })).toEqual({});
  });

  it("ignores stale typed text that no longer matches the amount", () => {
    // "1.000" was typed earlier; the amount was then replaced by a load of 12.5.
    expect(validateRecordFields("sales", { amount: 12.5, amountText: "1.000", description: "x", date: "2026-03-04" }).amount).toBeUndefined();
  });
});

describe("validateRecordFields: other fields and order", () => {
  it.each(["20026-12-17", "2026-02-29", "2026-13-02", "0000-01-01"])("rejects an invalid calendar date %s", (date) => {
    for (const kind of ["sales", "expense"] as const) {
      expect(validateRecordFields(kind, { date, amount: 10, description: "Tea", categoryId: 1 }).date).toMatch(/four-digit year/i);
    }
  });

  it("reports every missing expense field", () => {
    expect(validateRecordFields("expense", { amount: "", amountText: "", description: "  ", categoryId: "", date: "" })).toEqual({
      amount: "Enter the amount.",
      description: "Describe what this expense was for.",
      category: "Choose a category for this expense.",
      date: "Enter the date of this expense.",
    });
  });

  it("does not ask a sale for a category", () => {
    expect(validateRecordFields("sales", { amount: "", description: "", date: "" })).toEqual({
      amount: "Enter the amount.",
      description: "Describe this sale.",
      date: "Enter the date of this sale.",
    });
  });

  it("puts focus on the first invalid field in Amount, Description, Category, Date order", () => {
    expect(RECORD_FIELD_ORDER).toEqual(["amount", "description", "category", "date"]);
    expect(firstInvalidField({ date: "d", category: "c", description: "x", amount: "a" })).toBe("amount");
    expect(firstInvalidField({ date: "d", category: "c", description: "x" })).toBe("description");
    expect(firstInvalidField({ date: "d", category: "c" })).toBe("category");
    expect(firstInvalidField({ date: "d" })).toBe("date");
    expect(firstInvalidField({})).toBeUndefined();
  });
});
