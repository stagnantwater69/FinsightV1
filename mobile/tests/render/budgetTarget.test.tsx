import { testScreen } from './support/screen';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, waitFor } from '@testing-library/react-native';

import * as fixtures from './support/fixtures';
import type { BudgetTarget } from '../../src/lib/types';

const apiGet = vi.fn();
const apiPut = vi.fn();
const apiPost = vi.fn();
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
    post: (...args: unknown[]) => apiPost(...args),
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
  advice: [{ kind: 'variable_over', categoryId: 2, amount: 900, message: 'Ingredients is ₱900 over budget.' }],
};

const CURRENT: BudgetTarget = {
  ...BUDGET, revision: 3,
  total: { ...BUDGET.total, budget: 20000, remaining: 8000, status: 'on_track' },
  availability: {
    asOf: BUDGET.asOf, status: 'ready', daysRemaining: 10, dayBasis: 'operating', billCoverage: 'included',
    protectedAmount: 4000, billsTotal: 4000, available: 4000, shortfall: 0, dailyAmount: 400,
    bills: [{scheduleId: 4, categoryId: 1, label: 'Rent balance', dueDate: '2026-12-26', amount: 4000, needsReview: false}],
    protectedByCategory: [{ categoryId: 1, amount: 4000 }],
  },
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
  navigation.navigate.mockReset();
  apiGet.mockReset();
  apiPut.mockReset();
  apiPost.mockReset();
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
    expect(screen.getByText(/Ingredients is ₱900 over budget/)).toBeTruthy();
  });

  it('opens Ask FinSight with a question about the category that is over', async () => {
    const screen = await renderScreen();
    await fireEvent.press(await screen.findByLabelText('Ask FinSight about Ingredients spending'));
    expect(prepareQuestion).toHaveBeenCalledWith('What does my Ingredients spending look like this month?', undefined, undefined, 'Budget Target');
  });

  it('opens the expenses behind an over-budget tip for the displayed month to date', async () => {
    const screen = await renderScreen();
    await fireEvent.press(await screen.findByLabelText('See Ingredients records'));
    expect(navigation.navigate).toHaveBeenCalledWith('Records', {
      initial: false, screen: 'RecordsList',
      params: { type: 'expense', categoryId: 2, dateFrom: '2026-12-01', dateTo: '2026-12-10' },
    });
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
    await fireEvent.changeText(screen.getByLabelText(/^Rent budget \(PHP\), Enter/), '8,500.75');
    expect(screen.queryByText('Enter an amount of zero or more, like 2500.')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Cancel editing Rent budget' }));
    expect(apiPut).not.toHaveBeenCalled();
  });

  it('keeps a deliberate zero visible when editing a category that has spending', async () => {
    const screen = await renderScreen({
      ...BUDGET,
      total: { ...BUDGET.total, budget: 8000, remaining: -4000, projected: 20400 },
      categories: [BUDGET.categories[0]!, {
        ...BUDGET.categories[1]!, budget: 0, overridden: true, remaining: -4000, status: 'over',
      }],
      advice: [],
    });
    await fireEvent.press(await screen.findByLabelText('Edit Ingredients budget'));
    expect(screen.getByLabelText('Ingredients budget (PHP)').props.value).toBe('0');
    await fireEvent.press(screen.getByText('Cancel'));
    expect(apiPut).not.toHaveBeenCalled();
  });

  it("saves next month's suggestion with one button", async () => {
    apiPut.mockResolvedValue(BUDGET);
    // A category with no recommendation stays unbudgeted instead of getting a ₱0 limit.
    const screen = await renderScreen({ ...BUDGET, nextMonth: { ...BUDGET.nextMonth, categories: [...BUDGET.nextMonth.categories,
      { categoryId: 3, name: 'Packaging', recommended: 0, budget: 0, overridden: false }] } });
    expect(await screen.findByText('Estimate')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'January budget by category' }));
    expect(apiPut).not.toHaveBeenCalled();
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

  it('uses the server allowance and shows scheduled bills only once in the breakdown', async () => {
    const screen = await renderScreen(CURRENT);
    expect(await screen.findByText('₱400.00 per open day')).toBeTruthy();
    expect(screen.getByText('for everyday expenses after bills')).toBeTruthy();
    expect(screen.getByText('10 open days left')).toBeTruthy();
    expect(screen.queryByText('Rent balance')).toBeNull();
    await fireEvent.press(screen.getByText('See breakdown'));
    expect(screen.getByText('Rent balance')).toBeTruthy();
    expect(screen.getByText('Budget remaining')).toBeTruthy();
  });

  it('withholds the daily amount when a bill needs review', async () => {
    const screen = await renderScreen({ ...CURRENT, availability: {
      ...CURRENT.availability!, billCoverage: 'review', status: 'review', dailyAmount: null, available: null, shortfall: null,
      bills: [{ ...CURRENT.availability!.bills[0]!, needsReview: true }],
    } });
    expect(await screen.findByText(/Review scheduled bills/)).toBeTruthy();
    expect(screen.queryByText(/per open day/)).toBeNull();
    await fireEvent.press(screen.getByText('Review Rent balance records'));
    expect(navigation.navigate).toHaveBeenCalledWith('Records', {
      initial: false, screen: 'RecordsList',
      params: { type: 'expense', categoryId: 1, dateFrom: '2026-12-01', dateTo: '2026-12-10' },
    });
  });

  it.each(['review', 'unavailable'] as const)('keeps manual editing but hides blocked plans during %s', async (status) => {
    const screen = await renderScreen({ ...CURRENT, availability: {
      ...CURRENT.availability!, status, billCoverage: status, dailyAmount: null, available: null, shortfall: null,
    } });
    expect(await screen.findByLabelText('Edit Ingredients budget')).toBeTruthy();
    expect(screen.queryByText('Set a goal')).toBeNull();
    expect(screen.queryByText('Transfer budget')).toBeNull();
  });

  it('omits the allowance when an older API has no availability data', async () => {
    const screen = await renderScreen({
      ...BUDGET,
      categories: [BUDGET.categories[0]!, { ...BUDGET.categories[1]!, spent: 1000, remaining: 2100, projected: 3100, status: 'on_track' as const }],
    });
    expect(await screen.findByText(/₱1,000.00 of ₱3,100.00/)).toBeTruthy();
    expect(screen.queryByText(/a day for variable costs/)).toBeNull();
  });

  it('previews a goal without writing until approved', async () => {
    const screen = await renderScreen(CURRENT);
    const categories = [{categoryId: 1, amount: 8000}, {categoryId: 2, amount: 7000}];
    apiPost.mockResolvedValue({ categories, total: 15000, minimum: 12000, feasible: true, revision: 3, month: CURRENT.month });
    apiPut.mockResolvedValue(CURRENT);
    await fireEvent.press(await screen.findByText('Set a goal'));
    expect(screen.queryByText('Reduce by %')).toBeNull();
    await fireEvent.press(screen.getByText('Spending limit'));
    await fireEvent.changeText(screen.getByLabelText('Spending limit (PHP)'), '15000');
    await fireEvent.press(screen.getByText('Spending limit'));
    expect(screen.getByLabelText('Spending limit (PHP)').props.value).toBe('15000');
    await fireEvent.press(screen.getByText('Preview changes'));
    const plan = {kind: 'cap', amount: 15000};
    expect(apiPost).toHaveBeenCalledWith('/insights/budget/preview', {businessProfileId: fixtures.businessProfile.id, plan});
    expect(apiPut).not.toHaveBeenCalled();
    await fireEvent.press(await screen.findByText('Apply changes'));
    expect(apiPut).toHaveBeenCalledWith('/business-profiles/' + fixtures.businessProfile.id + '/budgets/2026-12',
      {categories, plan, expectedRevision: 3, requestId: expect.any(String)});
  });

  it('loads history on demand and provides exact daily amounts', async () => {
    const screen = await renderScreen(CURRENT);
    await screen.findByText('Budget history');
    apiGet.mockResolvedValue({
      month: CURRENT.month, categories: [], months: [{month: CURRENT.month, original: 11100, revised: 20000, actual: 12000, source:'approved', revision:3}],
      days: [{date:'2026-12-01', planned: 1234, actual: 1070, forecast:null}, {date:'2026-12-02', planned: 2425, actual: null, forecast: 2100}],
    });
    await fireEvent.press(screen.getByText('Budget history'));
    await fireEvent.press(await screen.findByLabelText('Explore Budget trend values'));
    await fireEvent.press(screen.getByLabelText('Next value in Budget trend'));
    expect(screen.getByText('₱2,100.00')).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('Clear Budget trend value'));
    await fireEvent.press(await screen.findByText('Daily totals'));
    expect(screen.getByText(/₱1,234.00/)).toBeTruthy();
  });

  it('suggests only the unprotected portion of an unused allocation and lets the owner cancel', async () => {
    const screen = await renderScreen({
      ...CURRENT,
      suggestedTransfer: { fromCategoryId: 3, toCategoryId: 2, amount: 700 },
      total: { budget: 13300, recommended: 13300, spent: 12900, remaining: 400, projected: 22400, status: 'at_risk' },
      categories: [
        BUDGET.categories[0]!,
        { ...BUDGET.categories[1]!, budget: 3300, recommended: 3300, remaining: -700 },
        { categoryId: 3, name: 'Advertising', costBehavior: 'VARIABLE', overridden: false, recommended: 2000,
          budget: 2000, spent: 900, remaining: 1100, projected: 2000, status: 'on_track' },
      ],
      availability: {
        ...CURRENT.availability!, protectedAmount: 400, billsTotal: 400, available: 0, dailyAmount: 0,
        bills: [{ scheduleId: 4, categoryId: 3, label: 'Ad subscription', dueDate: '2026-12-26', amount: 400, needsReview: false }],
        protectedByCategory: [{ categoryId: 3, amount: 400 }],
      },
      advice: [],
    });
    await fireEvent.press(await screen.findByText('Transfer budget'));
    await fireEvent.press(screen.getByText('Use suggestion'));
    expect(screen.getByLabelText('Transfer amount (PHP)').props.value).toBe('700');
    await fireEvent.changeText(screen.getByLabelText('Transfer amount (PHP)'), '700.01');
    await fireEvent.press(screen.getByText('Preview changes'));
    expect(apiPost).not.toHaveBeenCalled();
    expect(screen.getByText('You can transfer up to ₱700.00 from Advertising.')).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText('Transfer amount (PHP)'), '700');
    apiPost.mockResolvedValue({
      categories: [{ categoryId: 2, amount: 4000 }, { categoryId: 3, amount: 1300 }],
      total: 13300, minimum: 13300, feasible: true, revision: 3, month: CURRENT.month,
    });
    await fireEvent.press(screen.getByText('Preview changes'));
    expect(apiPost).toHaveBeenCalledWith('/insights/budget/preview', {businessProfileId: fixtures.businessProfile.id,
      plan: {kind:'transfer', fromCategoryId:3, toCategoryId:2, amount:700}});
    await fireEvent.press(await screen.findByText('Cancel'));
    expect(apiPut).not.toHaveBeenCalled();
  });

  it('prevents an impossible goal from being approved', async () => {
    const screen = await renderScreen(CURRENT);
    apiPost.mockResolvedValue({ categories: [], total:11100, minimum:12000, feasible:false, revision:3, month:CURRENT.month });
    await fireEvent.press(await screen.findByText('Set a goal'));
    await fireEvent.press(screen.getByText('Preview changes'));
    expect(await screen.findByText(/Increase the target by ₱900.00/)).toBeTruthy();
    expect(screen.queryByText('Apply changes')).toBeNull();
    expect(apiPut).not.toHaveBeenCalled();
  });

  it('links bills needing review to matching expense dates', async () => {
    const screen = await renderScreen({ ...CURRENT, availability: {
      ...CURRENT.availability!, status:'review', billCoverage:'review', available:null, dailyAmount:null, shortfall:null,
      bills:[{ ...CURRENT.availability!.bills[0]!, needsReview:true, matchingRecords:[{id:5,date:'2026-12-08'}, {id:7,date:'2026-12-05'}] }],
    }});
    await fireEvent.press(await screen.findByText('Review Rent balance records'));
    expect(navigation.navigate).toHaveBeenCalledWith('Records', {initial:false, screen:'RecordsList',
      params:{type:'expense',categoryId:1,dateFrom:'2026-12-05',dateTo:'2026-12-08'}});
  });

  it('saves only the selected budget alert rules', async () => {
    const screen = await renderScreen(CURRENT);
    await screen.findByText('Budget alerts');
    const preferences = {thresholds: [], forecast:false, categories:false, bills:false};
    apiGet.mockResolvedValue(preferences);
    apiPut.mockResolvedValue({...preferences, thresholds:[90]});
    await fireEvent.press(screen.getByText('Budget alerts'));
    await fireEvent.press(await screen.findByText('90%'));
    await fireEvent.press(screen.getByText('Save alerts'));
    expect(apiPut).toHaveBeenCalledWith('/insights/budget/alerts', {businessProfileId: fixtures.businessProfile.id, preferences:{...preferences, thresholds:[90]}});
  });

  function renderFirstMonth(availability?: BudgetTarget['availability']) {
    return renderScreen({
      ...BUDGET,
      revision: 0,
      availability,
      nextMonth: {
        ...BUDGET.nextMonth, total: 0, basis: { months: [], avgSales: 0, capped: false },
        categories: BUDGET.nextMonth.categories.map((c) => ({ ...c, recommended: 0, budget: 0 })),
      },
      basis: { months: [], avgSales: 0, capped: false },
      total: { budget: 0, recommended: 0, spent: 0, remaining: 0, projected: 0, status: 'no_budget' },
      categories: BUDGET.categories.map((c) => ({ ...c, recommended: 0, budget: 0, spent: 0, remaining: 0, projected: 0, status: 'no_budget' as const })),
      advice: [],
    });
  }

  it('offers retry even in an empty month if bill estimates failed to load', async () => {
    const screen = await renderFirstMonth({
      asOf: BUDGET.asOf, status: 'unavailable', billCoverage: 'unavailable', daysRemaining: 21, dayBasis: 'calendar',
      protectedAmount: 0, billsTotal: 0, available: null, shortfall: null, dailyAmount: null, bills: [], protectedByCategory: [],
    });
    await screen.findByLabelText('Edit Ingredients budget');
    await fireEvent.press(screen.getByRole('button', { name: 'Retry estimate' }));
    await waitFor(() => expect(apiGet).toHaveBeenCalledTimes(2));
  });

  it('starts goal setup with a spending limit when there is no suggested amount', async () => {
    const screen = await renderFirstMonth();
    await fireEvent.press(await screen.findByText('Set a goal'));
    expect(screen.getByLabelText('Spending limit (PHP)').props.value).toBe('');
    expect(apiPost).not.toHaveBeenCalled();
  });

  it('lets a new owner enter a first budget without expanding a hidden group', async () => {
    const screen = await renderFirstMonth();
    expect(await screen.findByText(/No finished months to average yet/)).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('Edit Ingredients budget'));
    expect(screen.getByLabelText('Ingredients budget (PHP)').props.value).toBe('');
    await fireEvent.changeText(screen.getByLabelText('Ingredients budget (PHP)'), '4,500.75');
    expect(apiPut).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('button', { name: 'Save Ingredients budget' }));
    expect(apiPut).toHaveBeenCalledWith(`/business-profiles/${fixtures.businessProfile.id}/budgets/2026-12`, {
      categories: [{ categoryId: 2, amount: 4500.75 }], expectedRevision: 0, requestId: expect.any(String),
    });
  });
});
