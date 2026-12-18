import React from 'react';
vi.mock('@react-navigation/native', () => ({
  useFocusEffect: (effect: () => void | (() => void)) => React.useEffect(effect, [effect]),
}));
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, fireEvent, waitFor } from '@testing-library/react-native';

import * as fixtures from './support/fixtures';

/**
 * Rendered coverage for the cost-behavior classification on the category
 * create form — Expense Reduction Opportunities plan §5.2/§15 Phase 5.
 *
 * On create it stays optional: with no choice the request omits it and
 * FinSight sets the type. An existing category is changed from its row.
 */

const createCategory = vi.fn();
const refreshCategories = vi.fn();
const updateCategory = vi.fn();
let categories = [...fixtures.categories];
let categoriesLoading = false;
let categoriesError: string | null = null;

vi.mock('../../src/context/BusinessProfileContext', () => ({
  useBusinessProfiles: () => ({
    profiles: [fixtures.businessProfile],
    selected: fixtures.businessProfile,
    categories,
    categoriesLoading,
    categoriesError,
    loading: false,
    error: null,
    selectProfile: vi.fn(),
    refresh: vi.fn(),
    refreshCategories,
    createCategory,
    updateCategory,
  }),
  BusinessProfileProvider: ({ children }: { children: React.ReactNode }) => children,
}));

vi.mock('../../src/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/api')>();
  return {
    ...actual,
    api: {
      ...actual.api,
      get: vi.fn(async () => [
        { key: 'rent', name: 'Rent and Lease', group: 'Operating Expenses', kind: 'business', description: '' },
        { key: 'transport', name: 'Transportation and Delivery', group: 'Operating Expenses', kind: 'business', description: '' },
        { key: 'electricity', name: 'Electricity', group: 'Utilities', kind: 'business', description: '' },
      ]),
    },
  };
});

const navigation = { navigate: vi.fn() };

/** Owners pick from FinSight's list; there is no name to type. */
async function chooseFromList(queries: Awaited<ReturnType<typeof renderScreen>>, name: string) {
  await fireEvent.press(await queries.findByRole('button', { name: /^Choose from FinSight's list/ }));
  await fireEvent.press(queries.getByRole('button', { name: new RegExp(`^${name}`) }));
}

async function renderScreen() {
  const { CategoriesScreen } = await import('../../src/screens/CategoriesScreen');
  const { ThemeProvider } = await import('../../src/context/ThemeContext');
  return render(
    <ThemeProvider initialMode="light">
      <CategoriesScreen navigation={navigation} />
    </ThemeProvider>,
  );
}

beforeEach(() => {
  createCategory.mockReset();
  refreshCategories.mockReset();
  updateCategory.mockReset();
  updateCategory.mockResolvedValue(undefined);
  refreshCategories.mockResolvedValue(undefined);
  categories = [];
  categoriesLoading = false;
  categoriesError = null;
  createCategory.mockResolvedValue({ id: 99, businessProfileId: 1, name: 'Rent', description: null, createdAt: '2026-01-01', costBehavior: 'FIXED' });
});

describe('Category create form — cost-behavior classification', () => {
  it('mounts at most ten of 70 categories initially and searches the complete loaded collection', async () => {
    categories = Array.from({ length: 70 }, (_, index) => ({ ...fixtures.categories[0]!, id: index + 1, name: `Synthetic category ${String(index).padStart(2, '0')}` }));
    const screen = await renderScreen();
    const rows = screen.getAllByText(/^Synthetic category \d{2}$/);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.length).toBeLessThanOrEqual(10);
    expect(screen.queryByText('Synthetic category 69')).toBeNull();
    await fireEvent.changeText(screen.getByLabelText('Search categories'), 'category 69');
    expect(screen.getByText('Synthetic category 69')).toBeTruthy();
    expect(screen.queryByText('Synthetic category 00')).toBeNull();
  });
  it('offers three cost types in plain words and lets FinSight decide when left unset', async () => {
    const queries = await renderScreen();

    await fireEvent.press(queries.getByRole('button', { name: 'Add category' }));

    expect(queries.getByText('Cost type (optional)')).toBeTruthy();
    expect(queries.getByRole('button', { name: 'Cost type: Same every month' })).toBeTruthy();
    expect(queries.getByRole('button', { name: 'Cost type: Goes up when you sell more' })).toBeTruthy();
    expect(queries.getByRole('button', { name: 'Cost type: Undetermined' })).toBeTruthy();
    expect(queries.queryByText(/Mixed/)).toBeNull();

    await chooseFromList(queries, 'Transportation and Delivery');
    await fireEvent.press(queries.getByRole('button', { name: 'Add category' }));

    await waitFor(() => expect(createCategory).toHaveBeenCalledTimes(1));
    expect(createCategory).toHaveBeenCalledWith({
      name: 'Transportation and Delivery',
      costBehavior: undefined,
    });
  });

  it('sends the chosen classification when the owner picks one', async () => {
    const queries = await renderScreen();

    await fireEvent.press(queries.getByRole('button', { name: 'Add category' }));
    await chooseFromList(queries, 'Rent and Lease');
    await fireEvent.press(queries.getByRole('button', { name: 'Cost type: Same every month' }));
    await fireEvent.press(queries.getByRole('button', { name: 'Add category' }));

    await waitFor(() => expect(createCategory).toHaveBeenCalledTimes(1));
    expect(createCategory).toHaveBeenCalledWith({
      name: 'Rent and Lease',
      costBehavior: 'FIXED',
    });
  });

  it('deselects on a second tap of the same chip, back to letting FinSight decide', async () => {
    const queries = await renderScreen();

    await fireEvent.press(queries.getByRole('button', { name: 'Add category' }));
    const fixedChip = queries.getByRole('button', { name: 'Cost type: Same every month' });
    await fireEvent.press(fixedChip);
    expect(fixedChip.props.accessibilityState?.selected).toBe(true);

    await fireEvent.press(fixedChip);
    expect(fixedChip.props.accessibilityState?.selected).toBe(false);
  });
});

describe('Category row cost-behavior edit', () => {
  it('can mark an existing category as Undetermined', async () => {
    categories = [{ ...fixtures.categories[0]!, costBehavior: 'FIXED' }];
    const queries = await renderScreen();
    await fireEvent.press(queries.getByRole('button', { name: 'Stock cost type: Undetermined' }));
    await waitFor(() => expect(updateCategory).toHaveBeenCalledWith(10, { costBehavior: 'UNCLASSIFIED' }));
  });

  it('changes an existing category, says FinSight set it, and never clears it to "not set"', async () => {
    categories = [{ ...fixtures.categories[0]!, costBehavior: 'VARIABLE', costBehaviorSetBy: 'finsight' }];
    const queries = await renderScreen();

    expect(queries.getByText('Cost type · Set by FinSight')).toBeTruthy();
    const variable = queries.getByRole('button', { name: 'Stock cost type: Goes up when you sell more' });
    expect(variable.props.accessibilityState?.selected).toBe(true);

    await fireEvent.press(variable);
    expect(updateCategory).not.toHaveBeenCalled();

    await fireEvent.press(queries.getByRole('button', { name: 'Stock cost type: Same every month' }));
    await waitFor(() => expect(updateCategory).toHaveBeenLastCalledWith(10, { costBehavior: 'FIXED' }));
  });

  it('shows why a change did not save and still opens the records', async () => {
    categories = [{ ...fixtures.categories[0]!, costBehavior: 'VARIABLE' }];
    updateCategory.mockRejectedValue(new Error('Network unavailable.'));
    const queries = await renderScreen();

    await fireEvent.press(queries.getByRole('button', { name: 'Stock cost type: Same every month' }));
    expect(await queries.findByText('Network unavailable.')).toBeTruthy();

    await fireEvent.press(queries.getByRole('button', { name: 'Stock, view records' }));
    expect(navigation.navigate).toHaveBeenCalledWith('RecordsList', { type: 'expense', categoryId: 10 });
  });
});

describe('Category list request states', () => {
  it('shows loading separately from a genuine empty list', async () => {
    categoriesLoading = true;

    const queries = await renderScreen();

    expect(queries.getByText('Loading categories…')).toBeTruthy();
    expect(queries.queryByText('No categories yet')).toBeNull();
  });

  it('shows a recoverable load error instead of the empty state', async () => {
    categoriesError = 'Network unavailable.';

    const queries = await renderScreen();

    expect(queries.getByText("Couldn't load categories. Network unavailable.")).toBeTruthy();
    expect(queries.queryByText('No categories yet')).toBeNull();
    await fireEvent.press(queries.getByRole('button', { name: 'Try loading again' }));
    expect(refreshCategories).toHaveBeenCalledTimes(1);
  });

  it('keeps safe stale rows visible when a refresh fails', async () => {
    categories = [fixtures.categories[0]!];
    categoriesError = 'Request timed out.';

    const queries = await renderScreen();

    expect(queries.getByText('Stock')).toBeTruthy();
    expect(
      queries.getByText("Couldn't refresh categories. The list below may be out of date. Request timed out."),
    ).toBeTruthy();
    expect(queries.queryByText('No categories yet')).toBeNull();
  });

  it('uses the empty state only after a successful empty response', async () => {
    const queries = await renderScreen();

    expect(queries.getByText('No categories yet')).toBeTruthy();
    expect(queries.queryByText('Loading categories…')).toBeNull();
    expect(queries.queryByRole('button', { name: 'Try loading again' })).toBeNull();
  });
});
