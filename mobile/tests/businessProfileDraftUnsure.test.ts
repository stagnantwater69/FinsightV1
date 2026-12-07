import { describe, expect, it } from 'vitest';
import {
  EMPTY_DRAFT,
  applyExpensesUnsure,
  draftFromProfile,
  isVeryLowEstimate,
  toBusinessProfileInput,
  validateNumbers,
} from '../src/lib/businessProfileDraft';

const base = { ...EMPTY_DRAFT, name: 'Store', type: 'Services', availableFunds: '500' };

describe("mobile \"I'm not sure yet\" estimate", () => {
  it('sends null, never 0, and passes validation without a number', () => {
    const draft = applyExpensesUnsure({ ...base, expectedMonthlyExpenses: '1200' }, true);
    expect(validateNumbers(draft).expectedMonthlyExpenses).toBeUndefined();
    expect(toBusinessProfileInput(draft).expectedMonthlyExpenses).toBeNull();
  });

  it('reopens an unknown estimate as unsure and keeps the saved percent', () => {
    const draft = draftFromProfile({ name: 'Store', type: 'Services', availableFunds: 500, expectedMonthlyExpenses: null, operatingDays: 26, largeExpenseThresholdPercent: 12.5 });
    expect(draft.expensesUnsure).toBe(true);
    expect(toBusinessProfileInput(draft)).toMatchObject({ expectedMonthlyExpenses: null, largeExpenseThresholdPercent: 12.5 });
  });

  it('flags an estimate above 0 and under PHP 1,000 as very low, never changing it', () => {
    expect(isVeryLowEstimate({ ...base, expectedMonthlyExpenses: '1' })).toBe(true);
    expect(isVeryLowEstimate({ ...base, expectedMonthlyExpenses: '1000' })).toBe(false);
    expect(isVeryLowEstimate({ ...base, expectedMonthlyExpenses: '0' })).toBe(false);
    expect(toBusinessProfileInput({ ...base, expectedMonthlyExpenses: '1' }).expectedMonthlyExpenses).toBe(1);
  });
});
