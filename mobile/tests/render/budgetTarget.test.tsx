import { testScreen } from './support/screen';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, waitFor } from '@testing-library/react-native';

import * as fixtures from './support/fixtures';
import type { BudgetTarget } from '../../src/lib/types';

const apiGet = vi.fn();
const apiPut = vi.fn();
const prepareQuestion = vi.fn();

vi.mock('@react-navigation/native', () => ({
  useFocusEffect: (effect: () => void | (() => void)) => {
    React.useEffect(() => effect(), [effect]);
  },
}));
vi.mock('../../src/lib/api', () => ({
  api: {
    get: (...args: unknown[]) => apiGet(...args),
    put: (...args: unknown[]) => apiPut(...args),
    post: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
  },
  errorMessage: (err: unknown) => (err instanceof Error ? err.message : 'Something went wrong.'),
  ApiError: class ApiError extends Error {},
}));
vi.mock('../../src/context/BusinessProfileContext', () => ({
  useBusinessProfiles: () => ({
    profiles: [fixtures.businessProfile],
    selected: fixtures.businessProfile,
    categories: fixtures.categories,
    loading: false,
    error: null,
    selectProfile: vi.fn(),
    refresh: vi.fn(),
    refreshCategories: vi.fn(),
    createCategory: vi.fn(),
  }),
  BusinessProfileProvider: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock('../../src/context/AiChatContext', () => ({ useAiChat: () => ({ prepareQuestion }) }));
vi.mock('../../src/components/AskFinSight', () => ({ AskFinSight: () => null }));
vi.mock('../../src/components/AskFinSightFab', () => ({ AskFinSightFab: () => null, FAB_CLEARANCE: 0 }));

const { ThemeProvider } = await import('../../src/context/ThemeContext');
const { BudgetTargetScreen: TypedScreen } = await import('../../src/screens/BudgetTargetScreen');
const BudgetTargetScreen = testScreen(TypedScreen);

const BUDGET: BudgetTarget = {
  month: '2026-12',
  asOf: '2026-12-10',
  daysElapsed: 10,
  daysInMonth: 31,
  basis: { months: ['2026-11', '2026-10', '2026-09'], avgSales: 50000, capped: false },
  total: { budget: 11100, recommended: 11100, spent: 12000, remaining: -900, projected: 20000, status: 'over' },
  categories: [
    { categoryId: 1, name: 'Rent', costBehavior: 'FIXED', recommended: 8000, budget: 8000, overridden: false, spent: 8000, remaining: 0, projected: 8000, status: 'on_track' },
    { categoryId: 2, name: 'Ingredients', costBehavior: 'VARIABLE', recommended: 3100, budget: 3100, overridden: false, spent: 4000, remaining: -900, projected: 12400, status: 'over' },
  ],
  nextMonth: {
    month: '2027-01',
    estimate: true,
    basis: { months: ['2026-12', '2026-11', '2026-10'], avgSales: 50000, capped: false },
    total: 11100,
    categories: [
      { categoryId: 1, name: 'Rent', recommended: 8000, budget: 8000, overridden: false },
      { categoryId: 2, name: 'Ingredients', recommended: 3100, budget: 3100, overridden: false },
    ],
  },
  advice: [{ kind: 'variable_over', categoryId: 2, amount: 900, message: 'Ingredients is ₱900 over budget. Hold off on it for the 21 days left.' }],
};

const navigation = { navigate: vi.fn(), goBack: vi.fn(), setOptions: vi.fn() };

function renderScreen(data: BudgetTarget = BUDGET) {
  apiGet.mockImplementation((path: string) =>
    path === '/insights/budget' ? Promise.resolve(data) : Promise.reject(new Error(`unexpected path ${path}`)),
  );
  return render(
    <ThemeProvider initialMode="light">
      <BudgetTargetScreen navigation={navigation} />
    </ThemeProvider>,
  );
}

beforeEach(() => {
  apiGet.mockReset();
  apiPut.mockReset();
  prepareQuestion.mockReset();
});

describe('BudgetTargetScreen', () => {
  it('shows the total, basis, category status and advice', async () => {
    const screen = await renderScreen();
    expect(await screen.findByText('over budget')).toBeTruthy();
    expect(screen.getByText('21 days left')).toBeTruthy();
    expect(screen.getByText('₱900.00 over')).toBeTruthy();
    expect(screen.getByText(/Based on 3 months/)).toBeTruthy();
    expect(screen.getAllByText('Over budget').length).toBeGreaterThan(0);
    expect(screen.getByText(/Hold off on it for the 21 days left/)).toBeTruthy();
  });

  it('opens Ask FinSight with a question about the category that is over', async () => {
    const screen = await renderScreen();
    await fireEvent.press(await screen.findByLabelText('Ask how to cut Ingredients'));
    expect(prepareQuestion).toHaveBeenCalledWith('How can I cut my Ingredients spending this month?', undefined, undefined, 'Budget Target');
  });

  it('never asks the owner to set cost types', async () => {
    const screen = await renderScreen({
      ...BUDGET,
      categories: [BUDGET.categories[0]!, { ...BUDGET.categories[1]!, costBehavior: 'FIXED' }],
      advice: [],
    });
    await fireEvent.press(await screen.findByRole('button', { name: 'Ask FinSight about my budget' }));
    expect(screen.queryByRole('button', { name: 'Edit categories' })).toBeNull();
    expect(prepareQuestion).toHaveBeenCalledWith('How is my budget looking this month?', undefined, undefined, 'Budget Target');
  });

  it('saves an edited category amount for this month', async () => {
    apiPut.mockResolvedValue(BUDGET);
    const screen = await renderScreen();
    await fireEvent.press(await screen.findByLabelText('Edit Ingredients budget'));
    await fireEvent.changeText(screen.getByLabelText('Ingredients budget (PHP)'), '4500');
    await fireEvent.press(screen.getByText('Save'));
    await waitFor(() =>
      expect(apiPut).toHaveBeenCalledWith('/business-profiles/' + fixtures.businessProfile.id + '/budgets/2026-12', {
        categories: [{ categoryId: 2, amount: 4500 }],
      }),
    );
  });

  it('shows a fixed bill paid in full, and spending that has no budget yet', async () => {
    const screen = await renderScreen({
      ...BUDGET,
      categories: [
        BUDGET.categories[0]!,
        { categoryId: 3, name: 'Packaging', costBehavior: 'VARIABLE', recommended: 0, budget: 0, overridden: false, spent: 650, remaining: -650, projected: 2015, status: 'no_budget' },
      ],
    });
    expect(await screen.findByText('Paid')).toBeTruthy();
    expect(screen.getByText('₱650.00 spent')).toBeTruthy();
    expect(screen.getByText('No budget yet. Tap the pencil to set one.')).toBeTruthy();
    expect(screen.getByLabelText('Packaging, No budget, no budget set, ₱650.00 spent')).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('Edit Packaging budget'));
    expect(screen.getByLabelText('Packaging budget (PHP)').props.value).toBe('');
  });

  it('refuses a negative or malformed amount without saving', async () => {
    const screen = await renderScreen();
    await fireEvent.press(await screen.findByLabelText('Edit Rent budget'));
    await fireEvent.changeText(screen.getByLabelText('Rent budget (PHP)'), '-5');
    await fireEvent.press(screen.getByText('Save'));
    expect(await screen.findByText('Enter an amount of zero or more, like 2500.')).toBeTruthy();
    expect(apiPut).not.toHaveBeenCalled();
  });

  it("saves next month's suggestion with one button", async () => {
    apiPut.mockResolvedValue(BUDGET);
    const screen = await renderScreen();
    expect(await screen.findByText('Estimate')).toBeTruthy();
    await fireEvent.press(screen.getByText('Use for January'));
    await waitFor(() =>
      expect(apiPut).toHaveBeenCalledWith('/business-profiles/' + fixtures.businessProfile.id + '/budgets/2027-01', {
        categories: [{ categoryId: 1, amount: 8000 }, { categoryId: 2, amount: 3100 }],
      }),
    );
  });

  it('folds categories with nothing spent behind one line and counts each status', async () => {
    const screen = await renderScreen({
      ...BUDGET,
      categories: [{ ...BUDGET.categories[0]!, spent: 0, remaining: 8000, projected: 8000 }, BUDGET.categories[1]!],
    });
    expect(await screen.findByText(' 1 category over', { exact: false })).toBeTruthy();
    expect(screen.queryByLabelText('Edit Rent budget')).toBeNull();
    await fireEvent.press(screen.getByLabelText('Not spent yet, 1 category, ₱8,000.00'));
    expect(screen.getByLabelText('Edit Rent budget')).toBeTruthy();
  });

  it('shows a daily allowance for variable costs', async () => {
    const screen = await renderScreen({
      ...BUDGET,
      categories: [BUDGET.categories[0]!, { ...BUDGET.categories[1]!, spent: 1000, remaining: 2100, projected: 3100, status: 'on_track' as const }],
    });
    expect(await screen.findByText('About ₱100.00 a day for variable costs.')).toBeTruthy();
    expect(screen.getByText(/₱1,000.00 of ₱3,100.00 · ₱100.00 a day/)).toBeTruthy();
  });

  it('asks for a budget when there are no past months', async () => {
    const screen = await renderScreen({
      ...BUDGET,
      basis: { months: [], avgSales: 0, capped: false },
      total: { budget: 0, recommended: 0, spent: 0, remaining: 0, projected: 0, status: 'no_budget' },
      categories: BUDGET.categories.map((c) => ({ ...c, recommended: 0, budget: 0, spent: 0, remaining: 0, projected: 0, status: 'no_budget' as const })),
      advice: [],
    });
    expect(await screen.findByText(/No finished months to average yet/)).toBeTruthy();
  });
});
