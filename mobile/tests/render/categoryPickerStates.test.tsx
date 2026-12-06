import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react-native';

import * as fixtures from './support/fixtures';
import type { ExpenseCategory } from '../../src/lib/types';

/*
 * The expense form's category picker before any categories have arrived:
 * a labelled placeholder while they load, and the failure with a retry,
 * instead of "No categories yet" for a list that was never fetched.
 */

let categoriesLoading = false;
let categoriesError: string | null = null;
const refreshCategories = vi.fn();

vi.mock('../../src/context/BusinessProfileContext', () => ({
  useBusinessProfiles: () => ({
    selected: fixtures.businessProfile,
    categoriesLoading,
    categoriesError,
    refreshCategories,
    createCategory: vi.fn(),
  }),
}));

const { CategoryPicker } = await import('../../src/screens/records/shared');
const { ThemeProvider } = await import('../../src/context/ThemeContext');

function picker(categories: ExpenseCategory[] = [], disabled = false) {
  return render(
    <ThemeProvider initialMode="light">
      <CategoryPicker categories={categories} value={null} onChange={vi.fn()} onCreated={vi.fn()} disabled={disabled} />
    </ThemeProvider>,
  );
}

beforeEach(() => {
  categoriesLoading = false;
  categoriesError = null;
  refreshCategories.mockReset().mockResolvedValue(undefined);
});
afterEach(async () => { await cleanup(); });

describe('CategoryPicker before categories arrive', () => {
  it('shows an accessible loading placeholder rather than "No categories yet"', async () => {
    categoriesLoading = true;
    const screen = await picker();
    const placeholder = screen.getByLabelText('Loading categories');
    expect(placeholder.props.accessibilityState).toEqual(expect.objectContaining({ busy: true }));
    expect(screen.queryByText(/No categories yet/)).toBeNull();
  });

  it('shows the load error with a working Retry categories', async () => {
    categoriesError = 'Network unavailable.';
    const screen = await picker();
    expect(screen.getByText('Network unavailable.')).toBeTruthy();
    expect(screen.queryByText(/No categories yet/)).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Retry categories' }));
    expect(refreshCategories).toHaveBeenCalledTimes(1);
  });

  it('disables Retry categories when the picker is disabled', async () => {
    categoriesError = 'Network unavailable.';
    const screen = await picker([], true);
    expect(screen.getByRole('button', { name: 'Retry categories' })).toBeDisabled();
  });

  it('keeps rows that are already loaded visible during a refresh', async () => {
    categoriesLoading = true;
    const screen = await picker(fixtures.categories);
    expect(screen.getByRole('button', { name: 'Choose a category, category' })).toBeTruthy();
    expect(screen.queryByLabelText('Loading categories')).toBeNull();
  });

  it('still offers to create the first category once loading finished with none', async () => {
    const screen = await picker();
    expect(screen.getByText(/No categories yet/)).toBeTruthy();
  });
});
