import { testScreen } from './support/screen';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, fireEvent, waitFor } from '@testing-library/react-native';

import * as fixtures from './support/fixtures';
import { businessToday } from '../../src/lib/businessDate';
import type { SpendingPaymentPlanComparison } from '../../src/lib/spendingImpactPlans';


const apiPost = vi.fn();
const apiGet = vi.fn();
let selectedBusiness = fixtures.businessProfile;

vi.mock('../../src/lib/api', () => ({
  api: {
    get: (...args: unknown[]) => apiGet(...args),
    post: (...args: unknown[]) => apiPost(...args),
    patch: vi.fn(),
    delete: vi.fn(),
  },
  errorMessage: (err: unknown) =>
    err instanceof Error ? err.message : 'Something went wrong.',
  ApiError: class ApiError extends Error {},
}));

vi.mock('../../src/context/BusinessProfileContext', () => ({
  useBusinessProfiles: () => ({
    profiles: [fixtures.businessProfile],
    selected: selectedBusiness,
    categories: fixtures.categories,
    loading: false,
    error: null,
    selectProfile: vi.fn(),
    refresh: vi.fn(),
    refreshCategories: vi.fn(),
    createCategory: vi.fn(),
  }),
  BusinessProfileProvider: ({ children }: { children: React.ReactNode }) =>
    children,
}));

vi.mock('../../src/context/AiChatContext', () => ({
  useAiChat: () => ({
    input: '',
    setInput: vi.fn(),
    messages: [],
    conversations: [],
    sending: false,
    error: null,
    send: vi.fn(),
    subscribe: vi.fn(),
    getState: vi.fn(),
  }),
  AiChatProvider: ({ children }: { children: React.ReactNode }) => children,
}));

// The FAB and the chat sheet are their own surfaces; keeping them out of the
// tree means a query for "the only progressbar on screen" stays unambiguous.
vi.mock('../../src/components/AskFinSight', () => ({
  AskFinSight: () => null,
}));
vi.mock('../../src/components/AskFinSightFab', () => ({
  AskFinSightFab: () => null,
  FAB_CLEARANCE: 0,
}));

const { SpendingImpactScreen: TypedSpendingImpactScreen } = await import('../../src/screens/SpendingImpactScreen');
const SpendingImpactScreen = testScreen(TypedSpendingImpactScreen);
const { ThemeProvider } = await import('../../src/context/ThemeContext');

const navigation = { navigate: vi.fn(), goBack: vi.fn(), setOptions: vi.fn() };

function renderScreen() {
  return render(
    <ThemeProvider initialMode="light">
      <SpendingImpactScreen navigation={navigation} />
    </ThemeProvider>,
  );
}

/** The calculator refreshes both the estimates and the recorded balance after typing. */
async function check(
  queries: Awaited<ReturnType<typeof renderScreen>>,
  amount: string,
  impact: unknown = fixtures.highImpact,
) {
  apiGet.mockResolvedValueOnce(impact);
  await fireEvent.changeText(
    queries.getByLabelText('Planned amount, in Philippine pesos'),
    amount,
  );
  await waitFor(() => expect(apiGet).toHaveBeenCalled());
  await waitFor(() => expect(apiPost).toHaveBeenCalled());
}

beforeEach(() => {
  apiPost.mockReset();
  apiGet.mockReset().mockResolvedValue(fixtures.highImpact);
  selectedBusiness = fixtures.businessProfile;
});

const asOfDate = businessToday(fixtures.businessProfile.timezone);
const defaults = { installmentTerm: 24, includeInstallmentOptions: true, monthlyRate: 3 };

describe('Spending Impact payment plans', () => {
  const comparison: SpendingPaymentPlanComparison = {
    asOfDate,
    installmentOptions: ([1, 3, 6, 9, 12, 18, 24] as const).map(term => ({
      term, firstDue: asOfDate, lastDue: asOfDate, monthlyPayment: 1000 / term + 30, lastPayment: 1000 / term + 30,
      interest: term * 30, totalCost: 1000 + term * 30, lowestFunds: -100,
      firstShortfall: { date: asOfDate, amount: 100 }, firstBelowReserve: null,
    })),
    projectedThrough: asOfDate,
    startingFunds: 2000,
    monthlyInflow: 500,
    weeklyInflow: null,
    minimumReserve: 300,
    suggestedLaterDate: null,
    monthlyRate: 3,
    recommendation: { kind: 'cash', payToday: null, shorterTerm: null, billsAloneShort: null },
    scheduledBillCount: 3,
    recurringBillsIncluded: true,
    upcomingBills: [],
    baseline: [{ date: asOfDate, funds: 2000 }],
    scenarios: [{
      kind: 'installments',
      estimated: false,
      totalCost: 1350,
      dueToday: 150,
      fundsAfterDueToday: 1850,
      additionalCost: 350,
      lowestFunds: -100,
      firstShortfall: { date: asOfDate, amount: 100 },
      firstBelowReserve: { date: asOfDate, amount: 400 },
      payments: [{ date: asOfDate, amount: 150 }],
      months: [{ month: asOfDate.slice(0, 7), openingFunds: 2000, scheduledBills: 1950, purchasePayments: 150, expectedInflow: 500, closingFunds: 400, lowestFunds: -100 }],
      timeline: [{ date: asOfDate, funds: 2000 }, { date: asOfDate, funds: -100 }],
    }],
  };

  it('lists all installment terms automatically and clears them for an invalid rate', async () => {
    apiPost.mockResolvedValue(comparison);
    const q = await renderScreen();
    await check(q, '1000');
    expect(await q.findByText('24 months')).toBeTruthy();
    expect(q.getByText('1 month')).toBeTruthy();
    expect(q.getAllByText(/Lowest balance .*Shortfall/)).toHaveLength(7);
    expect(q.queryByText(/Pay today|Pay later/)).toBeNull();
    expect(apiPost).toHaveBeenCalledExactlyOnceWith('/insights/spending-impact/payment-plans', {
      businessProfileId: fixtures.businessProfile.id, purchaseAmount: 1000, ...defaults,
    }, expect.anything());
    await fireEvent.changeText(q.getByLabelText('Monthly interest (%)'), '11');
    expect(q.queryByText('24 months')).toBeNull();
    await fireEvent.changeText(q.getByLabelText(/^Monthly interest \(%\)/), '0');
    await waitFor(() => expect(apiPost.mock.calls.at(-1)![1].monthlyRate).toBe(0));
  });

  it('sends yearly interest without rounding it to a monthly percentage', async () => {
    apiPost.mockResolvedValue(comparison);
    const q = await renderScreen();
    await fireEvent.press(q.getByRole('button', { name: 'Interest period, Yearly' }));
    await fireEvent.changeText(q.getByLabelText(/^Yearly interest/), '10');
    await check(q, '1000');
    expect(apiPost.mock.calls.at(-1)![1]).toEqual({
      businessProfileId: fixtures.businessProfile.id, purchaseAmount: 1000, includeInstallmentOptions: true,
      installmentTerm: 24, annualRate: 10,
    });
    await fireEvent.changeText(q.getByLabelText(/^Yearly interest/), '120.01');
    expect(q.queryByText('24 months')).toBeNull();
    expect(q.getByText(/rate from 0 to 120%/)).toBeTruthy();
  });

  it('lets the owner retry a failed payment comparison without retyping', async () => {
    apiPost.mockRejectedValueOnce(new Error('Cannot connect')).mockResolvedValueOnce({
      ...comparison, scenarios: [{ ...comparison.scenarios[0]!, kind: 'cash' }],
    });
    const q = await renderScreen();
    await fireEvent.changeText(q.getByLabelText('Planned amount, in Philippine pesos'), '1000');
    await fireEvent.press(await q.findByRole('button', { name: 'Retry comparison' }));
    expect(await q.findByText('24 months')).toBeTruthy();
    expect(apiPost).toHaveBeenCalledTimes(2);
  });

  it('has no cash flow, lender quote or item fields, and resets the scenario', async () => {
    apiPost.mockResolvedValue(comparison);
    const q = await renderScreen();
    await check(q, '1000');
    expect(apiPost).toHaveBeenLastCalledWith('/insights/spending-impact/payment-plans',
      { businessProfileId: fixtures.businessProfile.id, purchaseAmount: 1000, ...defaults }, expect.anything());
    for (const gone of [/Cash flow/, /Lender quote/, /Item and category/, /What am I buying/]) expect(q.queryByText(gone)).toBeNull();
    await fireEvent.press(q.getByRole('button', { name: 'Start a fresh scenario' }));
    expect(q.queryByText('24 months')).toBeNull();
  });

  it('aborts a pending comparison and keeps it off screen after changing businesses', async () => {
    let complete: (result: SpendingPaymentPlanComparison) => void = () => {};
    apiPost.mockImplementation(() => new Promise((resolve) => { complete = resolve; }));
    const q = await renderScreen();
    await fireEvent.changeText(q.getByLabelText('Planned amount, in Philippine pesos'), '1000');
    await waitFor(() => expect(apiPost).toHaveBeenCalledTimes(1));
    const signal = apiPost.mock.calls[0]![2] as AbortSignal;
    expect(apiPost.mock.calls[0]![1]).toEqual({ businessProfileId: fixtures.businessProfile.id, purchaseAmount: 1000, ...defaults });

    selectedBusiness = { ...fixtures.businessProfile, id: fixtures.businessProfile.id + 1 };
    await q.rerender(<ThemeProvider initialMode="light"><SpendingImpactScreen navigation={navigation} /></ThemeProvider>);
    expect(signal.aborted).toBe(true);
    expect(q.getByLabelText('Planned amount, in Philippine pesos').props.value).toBe('');
    complete(comparison);
    expect(q.queryByText('24 months')).toBeNull();
  });
});

describe('Automatic spending projections', () => {
  it('announces a pending comparison and clears stale estimates immediately', async () => {
    const q = await renderScreen();
    apiPost.mockReturnValue(new Promise(() => {}));
    await fireEvent.changeText(q.getByLabelText('Planned amount, in Philippine pesos'), '11000');
    expect(q.getByText(/Checking installments/).props.accessibilityLiveRegion).toBe('polite');
    await fireEvent.changeText(q.getByLabelText('Planned amount, in Philippine pesos'), '');
    expect(q.queryByText(/Checking installments/)).toBeNull();
  });
});

describe('Spending Impact — the period control', () => {
  it('reports which comparison period is selected', async () => {
    const queries = await renderScreen();

    // No months with records in this fixture, so it opens on This week.
    await waitFor(() =>
      expect(queries.getByRole('radio', { name: 'This week' }).props.accessibilityState.checked).toBe(true),
    );
    expect(queries.getByRole('radio', { name: 'All time' }).props.accessibilityState.checked).toBe(false);
  });

  it('moves the selected state when a different period is chosen', async () => {
    const queries = await renderScreen();
    await waitFor(() => expect(queries.getByRole('radio', { name: 'This week' })).toBeTruthy());

    await fireEvent.press(queries.getByRole('radio', { name: 'All time' }));

    await waitFor(() => {
      expect(queries.getByRole('radio', { name: 'All time' }).props.accessibilityState.checked).toBe(true);
      expect(queries.getByRole('radio', { name: 'This week' }).props.accessibilityState.checked).toBe(false);
    });
  });

  it('asks for the chosen period when checking', async () => {
    const queries = await renderScreen();
    await waitFor(() => expect(queries.getByRole('radio', { name: 'All time' })).toBeTruthy());
    await fireEvent.press(queries.getByRole('radio', { name: 'All time' }));
    await check(queries, '11000');
    expect(apiGet).toHaveBeenCalledWith(
      '/insights/spending-impact',
      expect.objectContaining({ plannedAmount: 11000, period: 'all' }), expect.anything(),
    );
  });
});

it('binds the spending-impact view to its own reporting period scope', () => {
  const wrapper = TypedSpendingImpactScreen({} as never);
  expect(wrapper.props.scope).toBe('spending-impact');
  expect(typeof wrapper.props.children.type).toBe('function');
});
