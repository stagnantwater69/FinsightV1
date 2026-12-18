import { INVALID_DATE_MESSAGE, isCalendarDate } from "./dates";

/** Field order shared by every add/edit record form; the first invalid one takes focus. */
export const RECORD_FIELD_ORDER = ["amount", "description", "category", "date"] as const;

export type RecordField = (typeof RECORD_FIELD_ORDER)[number];
export type RecordFieldErrors = Partial<Record<RecordField, string>>;

/** Mirrors MAX_MONEY_AMOUNT in backend/src/lib/money.ts and MAX_AMOUNT in mobile/src/lib/money.ts. */
export const MAX_AMOUNT = 9_999_999_999.99;

/**
 * Messages name the fix, not the rule ("Enter an amount greater than 0", not
 * "Invalid amount"). Future dates are checked by the date field itself.
 * `amountText` is the raw typed text; decimals are counted on it because
 * Number() turns "1.000" into 1. It is ignored when it no longer matches
 * `amount` (the amount was set by a load or duplicate, not typed).
 */
export function validateRecordFields(
  kind: "expense" | "sales",
  values: { amount: number | ""; amountText?: string; description: string; date: string; categoryId?: number | "" },
): RecordFieldErrors {
  const errors: RecordFieldErrors = {};
  const { amount } = values;
  const text = values.amountText?.trim() && Number(values.amountText) === amount ? values.amountText.trim() : String(amount);
  if (amount === "" || !Number.isFinite(amount)) errors.amount = "Enter the amount.";
  else if (amount <= 0) errors.amount = "Enter an amount greater than 0.";
  else if ((text.split(".")[1] ?? "").length > 2) errors.amount = "Use up to 2 decimal places, like 1250.50.";
  else if (amount > MAX_AMOUNT) errors.amount = "Enter an amount of 9,999,999,999.99 or less.";
  if (!values.description.trim()) {
    errors.description = kind === "expense" ? "Describe what this expense was for." : "Describe this sale.";
  }
  if (kind === "expense" && !values.categoryId) errors.category = "Choose a category for this expense.";
  if (!values.date) errors.date = `Enter the date of this ${kind === "expense" ? "expense" : "sale"}.`;
  else if (!isCalendarDate(values.date)) errors.date = INVALID_DATE_MESSAGE;
  return errors;
}

export function firstInvalidField(errors: RecordFieldErrors): RecordField | undefined {
  return RECORD_FIELD_ORDER.find((field) => errors[field]);
}
