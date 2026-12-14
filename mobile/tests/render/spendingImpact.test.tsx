import { testScreen } from './support/screen';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, fireEvent, waitFor } from '@testing-library/react-native';

import * as fixtures from './support/fixtures';
import { chartReadout, tapChart } from './support/chartInteractions';
import { businessToday } from '../../src/lib/businessDate';
import { toLocalISODate } from '../../src/lib/localDate';
import type { SpendingPaymentPlanComparison } from '../../src/lib/spendingImpactPlans';

/**
 * Rendered accessibility tests for Spending Impact (plan ticket §9.12).
 *
 * These replace disclosure with evidence for the announcements the earlier
 * phases could only assert existed in the source: that the gauge is actually
 * reachable as a progressbar carrying its value text, that the stale banner
 * appears and names which half of the scenario moved, that the first check has
 * a live region, and that the AI-unavailable path still shows the calculated
 * figures.
 *
 * Out of scope, and still device-only: VoiceOver/TalkBack focus order and
 * announcement timing on a real screen reader, gesture handling, and anything
 * to do with the camera.
 */

const apiPost = vi.fn();
const apiGet = vi.fn();
// The payment section reads this on its own; kept apart so it never takes a queued Spending Impact answer.
const suggestionGet = vi.fn();
let selectedBusiness = fixtures.businessProfile;
let pickedDate = new Date();

vi.mock('../../src/lib/api', () => ({
  api: {
    get: (...args: unknown[]) => args[0] === '/insights/spending-impact/inflow-suggestion' ? suggestionGet(...args) : apiGet(...args),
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

vi.mock('@react-native-community/datetimepicker', async () => {
  const { Pressable } = await import('react-native');
  return {
    default: ({ onChange }: { onChange: (event: { type: 'set' }, date: Date) => void }) => (
      <Pressable accessibilityRole="button" accessibilityLabel="Select a test date" onPress={() => onChange({ type: 'set' }, pickedDate)} />
    ),
  };
});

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

/** Types an amount and presses Check, resolving with the given impact. */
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
  await fireEvent.press(queries.getByLabelText('Check this planned amount'));
  await waitFor(() =>
    expect(
      queries.getByRole('progressbar', {
        name: 'This purchase as a share of your available funds',
      }),
    ).toBeTruthy(),
  );
}

beforeEach(() => {
  apiPost.mockReset();
  apiGet.mockReset();
  suggestionGet.mockReset();
  suggestionGet.mockResolvedValue({ from: '', to: '', weeks: 8, available: false, reason: 'limited_history', weeksWithRecords: 1 });
  selectedBusiness = fixtures.businessProfile;
});

describe('Spending Impact payment plans', () => {
  const asOfDate = businessToday(fixtures.businessProfile.timezone);
  const comparison: SpendingPaymentPlanComparison = {
    asOfDate,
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

  async function selectDate(q: Awaited<ReturnType<typeof renderScreen>>, label: string, daysFromToday: number) {
    const [year, month, day] = asOfDate.split('-').map(Number);
    pickedDate = new Date(year!, month! - 1, day! + daysFromToday);
    await fireEvent.press(q.getByRole('button', { name: new RegExp(`^${label}\\.`) }));
    await fireEvent.press(q.getByRole('button', { name: 'Select a test date' }));
    const done = q.queryByRole('button', { name: 'Done' });
    if (done) await fireEvent.press(done);
    return toLocalISODate(pickedDate);
  }

  it('shows the current budget and category overrun for the selected payment plan', async () => {
    apiPost.mockResolvedValue({
      ...comparison,
      scenarios: [{
        ...comparison.scenarios[0]!, kind: 'cash', totalCost: 6000,
        budgetPreview: {
          dueThisMonth: 6000, dueLater: 0, before: 12000, after: 6000,
          dailyBefore: 1000, dailyAfter: 500, dayBasis: 'operating', billCoverage: 'included',
          category: { name: 'Equipment', before: 4000, after: -2000 },
        },
      }],
    });
    const q = await renderScreen();
    await fireEvent.changeText(q.getByLabelText('Planned amount, in Philippine pesos'), '6000');
    expect(await q.findByText("This month's budget")).toBeTruthy();
    expect(q.getByText('Equipment')).toBeTruthy();
    expect(q.getByText(/2,000\.00 over/)).toBeTruthy();
    expect(q.getByText('Per open day')).toBeTruthy();
  });

  it('shows what paying today leaves from the price alone', async () => {
    const billDate = toLocalISODate(new Date(Date.now() + 6 * 86_400_000));
    apiPost.mockResolvedValue({
      ...comparison, monthlyInflow: null, minimumReserve: 0, scheduledBillCount: 1,
      upcomingBills: [{ date: billDate, amount: 3500, label: 'Rent' }],
      scenarios: [{
        ...comparison.scenarios[0]!, kind: 'cash', totalCost: 500, dueToday: 500, fundsAfterDueToday: 1500, additionalCost: 0,
        firstShortfall: { date: billDate, amount: 2000 }, firstBelowReserve: null,
      }],
    });
    const q = await renderScreen();
    await fireEvent.changeText(q.getByLabelText('Planned amount, in Philippine pesos'), '500');

    expect(await q.findByText(/^Paying today leaves ₱1,500\.00, but you would be ₱2,000\.00 short on .+, when Rent \(₱3,500\.00\) is due\.$/)).toBeTruthy();
    expect(apiPost).toHaveBeenCalledWith('/insights/spending-impact/payment-plans', {
      businessProfileId: fixtures.businessProfile.id, purchaseAmount: 500, monthlyRate: 3,
    }, expect.anything());
    expect(q.getByText('Uses your recorded cash of ₱2,000.00 and 1 scheduled bill. Future sales are not counted.')).toBeTruthy();
  });

  it('counts a suggested weekly inflow once accepted and compares the date waiting helps', async () => {
    suggestionGet.mockResolvedValue({ from: '', to: '', weeks: 8, available: true, weeksWithRecords: 8, averageWeekly: 1475, suggestedWeekly: 1000 });
    const payToday = { ...comparison.scenarios[0]!, kind: 'cash' as const, totalCost: 900, dueToday: 900, fundsAfterDueToday: 1100, additionalCost: 0 };
    apiPost.mockResolvedValue({ ...comparison, monthlyInflow: null, scenarios: [payToday] });
    const q = await renderScreen();
    await fireEvent.changeText(q.getByLabelText('Planned amount, in Philippine pesos'), '900');
    expect(await q.findByText(/^Your recorded sales, less day-to-day spending, averaged ₱1,475\.00 a week/)).toBeTruthy();
    expect(suggestionGet).toHaveBeenCalledWith('/insights/spending-impact/inflow-suggestion', { businessProfileId: fixtures.businessProfile.id }, expect.anything());
    await waitFor(() => expect(apiPost).toHaveBeenCalledTimes(1));

    const waitDate = toLocalISODate(new Date(Date.now() + 9 * 86_400_000));
    apiPost.mockResolvedValue({ ...comparison, monthlyInflow: null, weeklyInflow: 1000, suggestedLaterDate: waitDate, scenarios: [payToday] });
    await fireEvent.press(q.getByRole('button', { name: 'Count it in the projection' }));
    await waitFor(() => expect(apiPost).toHaveBeenLastCalledWith('/insights/spending-impact/payment-plans', {
      businessProfileId: fixtures.businessProfile.id, purchaseAmount: 900, weeklyInflow: 1000, monthlyRate: 3,
    }, expect.anything()));
    expect(await q.findByText(/^Waiting until .+ avoids the shortfall, if the expected inflow comes in\.$/)).toBeTruthy();
    expect(q.getByText('Counting ₱1,000.00 coming in each week, from your recorded sales.')).toBeTruthy();

    await fireEvent.press(q.getByRole('button', { name: /^Compare paying on / }));
    await waitFor(() => expect(apiPost).toHaveBeenLastCalledWith('/insights/spending-impact/payment-plans', {
      businessProfileId: fixtures.businessProfile.id, purchaseAmount: 900, weeklyInflow: 1000, laterDate: waitDate, monthlyRate: 3,
    }, expect.anything()));
  });

  it('estimates monthly payments from a term chosen under the summary', async () => {
    const payToday = { ...comparison.scenarios[0]!, kind: 'cash' as const, totalCost: 900, dueToday: 900, fundsAfterDueToday: 1100,
      additionalCost: 0, firstShortfall: null, firstBelowReserve: null };
    apiPost.mockResolvedValue({ ...comparison, scenarios: [payToday] });
    const q = await renderScreen();
    await fireEvent.changeText(q.getByLabelText('Planned amount, in Philippine pesos'), '900');
    await waitFor(() => expect(apiPost).toHaveBeenCalledTimes(1));

    apiPost.mockResolvedValue({ ...comparison, scenarios: [payToday, {
      ...comparison.scenarios[0]!, estimated: true, totalCost: 900, dueToday: 0, additionalCost: 0,
      payments: [{ date: asOfDate, amount: 300 }, { date: asOfDate, amount: 300 }, { date: asOfDate, amount: 300 }],
    }] });
    await fireEvent.press(q.getByRole('button', { name: 'Payment plan: Pay in full today' }));
    await fireEvent.press(q.getByRole('button', { name: '3 months' }));

    expect(await q.findByText('Total monthly due')).toBeTruthy();
    expect(q.getByRole('button', { name: /^Pay monthly, due today/ }).props.accessibilityState.selected).toBe(true);
    expect(q.getByLabelText(/^Pay monthly: lowest /)).toBeTruthy();
    await fireEvent.press(q.getByRole('button', { name: 'Month-by-month details' }));
    expect(q.getByText(/^About ₱300\.00 a month for 3 months, no interest counted\./)).toBeTruthy();
    expect(apiPost).toHaveBeenLastCalledWith('/insights/spending-impact/payment-plans', {
      businessProfileId: fixtures.businessProfile.id, purchaseAmount: 900, installmentTerm: 3, monthlyRate: 3,
    }, expect.anything());
    expect(q.queryByText('Extra cost vs. paying in full')).toBeNull();
    expect(q.getByText('Total monthly due')).toBeTruthy();
    expect(q.getByRole('button', { name: 'Payment plan: 3 months' })).toBeTruthy();

    await fireEvent.changeText(q.getByLabelText(/^Monthly interest rate/), '12');
    expect(q.getByText('Enter a rate from 0 to 10%, with up to two decimal places.')).toBeTruthy();
    await fireEvent.changeText(q.getByLabelText(/^Monthly interest rate/), '1.5');
    await waitFor(() => expect(apiPost).toHaveBeenLastCalledWith('/insights/spending-impact/payment-plans', {
      businessProfileId: fixtures.businessProfile.id, purchaseAmount: 900, installmentTerm: 3, monthlyRate: 1.5,
    }, expect.anything()));
  });

  it('answers "What should I do?" and shows the recommended term on request', async () => {
    const shortfall = { kind: 'shortfall' as const, date: asOfDate, amount: 400 };
    const payToday = { ...comparison.scenarios[0]!, kind: 'cash' as const, totalCost: 900, dueToday: 900, fundsAfterDueToday: 1100, additionalCost: 0 };
    apiPost.mockResolvedValue({ ...comparison, scenarios: [payToday], recommendation: {
      kind: 'installments', term: 6, monthlyPayment: 159, totalInterest: 54, payToday: shortfall, shorterTerm: { ...shortfall, term: 3 }, billsAloneShort: null,
    } });
    const q = await renderScreen();
    await fireEvent.changeText(q.getByLabelText('Planned amount, in Philippine pesos'), '900');

    expect(await q.findByText('Pay over 6 months')).toBeTruthy();
    expect(q.getByText('About ₱159.00 a month, with ₱54.00 in interest at 3% a month. It is the shortest plan that keeps your cash above your reserve.')).toBeTruthy();
    await fireEvent.press(q.getByRole('button', { name: 'Show this plan' }));
    await waitFor(() => expect(apiPost).toHaveBeenLastCalledWith('/insights/spending-impact/payment-plans', {
      businessProfileId: fixtures.businessProfile.id, purchaseAmount: 900, installmentTerm: 6, monthlyRate: 3,
    }, expect.anything()));
  });

  it('validates manually entered terms and sends them with the amount from the current spending scenario', async () => {
    const q = await renderScreen();
    await fireEvent.changeText(q.getByLabelText('Planned amount, in Philippine pesos'), '1,000');
    await waitFor(() => expect(apiPost).toHaveBeenCalledTimes(1));
    await fireEvent.press(q.getByRole('button', { name: 'Adjust payment details' }));
    await fireEvent.press(q.getByRole('checkbox', { name: 'Include installments' }));
    await fireEvent.changeText(q.getByLabelText('Down payment (₱)'), '100');
    await fireEvent.changeText(q.getByLabelText('Monthly payment (₱)'), '400');
    await fireEvent.changeText(q.getByLabelText('Number of payments'), '25');
    await fireEvent.press(q.getByRole('button', { name: 'Compare plans' }));
    expect(q.getByText('Enter a whole number from 1 to 24.')).toBeTruthy();
    expect(apiPost).toHaveBeenCalledTimes(1);

    await fireEvent.changeText(q.getByLabelText(/^Number of payments/), '3');
    const firstDueDate = await selectDate(q, 'First payment date', 20);
    const laterDate = await selectDate(q, 'Buy later on', 40);
    await fireEvent.changeText(q.getByLabelText('Upfront fee (₱)'), '50');
    await fireEvent.changeText(q.getByLabelText('Expected monthly inflow (₱)'), '500');
    await fireEvent.changeText(q.getByLabelText('Minimum cash reserve (₱)'), '300');
    // The server always includes paying today next to the plans asked for.
    apiPost.mockResolvedValue({ ...comparison, scenarios: [
      { ...comparison.scenarios[0]!, kind: 'cash', totalCost: 1000, dueToday: 1000, fundsAfterDueToday: 1000, additionalCost: 0,
        lowestFunds: 50, firstShortfall: null, firstBelowReserve: null },
      ...comparison.scenarios,
    ] });
    await fireEvent.press(q.getByRole('button', { name: 'Compare plans' }));

    await waitFor(() => expect(apiPost).toHaveBeenCalledTimes(2));
    expect(apiPost).toHaveBeenLastCalledWith('/insights/spending-impact/payment-plans', {
      businessProfileId: fixtures.businessProfile.id,
      purchaseAmount: 1000,
      installment: { downPayment: 100, paymentAmount: 400, paymentCount: 3, firstDueDate, upfrontFee: 50 },
      laterDate,
      monthlyInflow: 500,
      minimumReserve: 300,
      monthlyRate: 3,
    }, expect.anything());
    await fireEvent.press(await q.findByRole('button', { name: 'Month-by-month details' }));
    expect(q.getByText('Pay in installments')).toBeTruthy();
    expect(q.getByText('Pay in full today')).toBeTruthy();
    expect(q.getByText(/Shortfall on/)).toBeTruthy();
    expect(q.getByText(/Below reserve on/)).toBeTruthy();
    await fireEvent.press(q.getByRole('button', { name: 'Payment dates and monthly breakdown: Pay in installments' }));
    expect(q.getByText('Scheduled bills')).toBeTruthy();
    expect(q.getByText('Closing funds')).toBeTruthy();

    // A new price reruns the comparison with the terms already applied.
    await fireEvent.changeText(q.getByLabelText('Planned amount, in Philippine pesos'), '1100');
    await waitFor(() => expect(apiPost).toHaveBeenLastCalledWith('/insights/spending-impact/payment-plans',
      expect.objectContaining({ purchaseAmount: 1100, laterDate, minimumReserve: 300 }), expect.anything()));
    await fireEvent.press(q.getByRole('button', { name: 'Start a fresh scenario' }));
    expect(q.queryByText('Plan comparison')).toBeNull();
    expect(q.getByRole('button', { name: 'Adjust payment details' }).props.accessibilityState.expanded).toBe(false);
  });

  it('aborts a pending comparison and keeps it off screen after changing businesses', async () => {
    let complete: (result: SpendingPaymentPlanComparison) => void = () => {};
    apiPost.mockImplementation(() => new Promise((resolve) => { complete = resolve; }));
    const q = await renderScreen();
    await fireEvent.changeText(q.getByLabelText('Planned amount, in Philippine pesos'), '1000');
    await waitFor(() => expect(apiPost).toHaveBeenCalledTimes(1));
    const signal = apiPost.mock.calls[0]![2] as AbortSignal;
    expect(apiPost.mock.calls[0]![1]).toEqual({ businessProfileId: fixtures.businessProfile.id, purchaseAmount: 1000, monthlyRate: 3 });

    selectedBusiness = { ...fixtures.businessProfile, id: fixtures.businessProfile.id + 1 };
    await q.rerender(<ThemeProvider initialMode="light"><SpendingImpactScreen navigation={navigation} /></ThemeProvider>);
    expect(signal.aborted).toBe(true);
    complete(comparison);
    expect(q.queryByText('Plan comparison')).toBeNull();
  });
});

describe('Spending Impact — the impact gauge', () => {
  it('selects exact gauge values and lists the slip lines with hypothetical labels', async () => {
    const q = await renderScreen();
    await check(q, '11000');
    await waitFor(() => expect(apiPost).toHaveBeenCalledWith(
      '/insights/spending-impact/payment-plans',
      { businessProfileId: fixtures.businessProfile.id, purchaseAmount: 11000, monthlyRate: 3 },
      expect.anything(),
    ), { timeout: 3000 });
    await tapChart(q, 'Spending impact');
    const name = chartReadout(q, 'Spending impact').props.accessibilityLabel;
    expect(name).toContain('Planned purchase: ₱11,000.00');
    expect(name).toContain('High-impact threshold: ₱3,928.50');
    expect(name).toContain('Hypothetical purchase; no records are changed.');
    // The what-if slip: funds, the purchase taken off, then expenses now and with it.
    expect(q.getAllByText('₱13,095.00').length).toBeGreaterThan(0);
    expect(q.getAllByText('−₱11,000.00').length).toBeGreaterThan(0);
    expect(q.getAllByText('₱8,400.00').length).toBeGreaterThan(0);
    expect(q.getAllByText('₱19,400.00').length).toBeGreaterThan(0);
    expect(q.getByText('What-if slip')).toBeTruthy();
    expect(apiPost).toHaveBeenCalledTimes(1);
  });
  it('exposes the gauge as a progressbar that announces its value in words', async () => {
    const queries = await renderScreen();
    await check(queries, '11000');

    const gauge = queries.getByRole('progressbar', {
      name: 'This purchase as a share of your available funds',
    });

    // The value text is the only thing that carries the meaning: the numeric
    // now/min/max say "84 out of 100" and nothing about what that implies.
    expect(gauge.props.accessibilityValue.text).toBe(
      '84.0% of your available funds — high impact.',
    );
    expect(gauge.props.accessibilityValue.now).toBe(84);
    expect(gauge.props.accessibilityValue.min).toBe(0);
  });

  it('rewords the gauge announcement when the band changes', async () => {
    const queries = await renderScreen();
    await check(queries, '500', fixtures.lowImpact);

    const gauge = queries.getByRole('progressbar', {
      name: 'This purchase as a share of your available funds',
    });
    expect(gauge.props.accessibilityValue.text).toContain('3.8%');
    expect(gauge.props.accessibilityValue.text).not.toContain('high impact');
  });
});

describe('Spending Impact — the stale banner', () => {
  it('appears once the amount moves away from the one that was checked, and names the amount', async () => {
    const queries = await renderScreen();
    await check(queries, '11000');

    expect(queries.queryByText('Amount changed — check again')).toBeNull();

    await fireEvent.changeText(
      queries.getByLabelText('Planned amount, in Philippine pesos'),
      '12000',
    );

    const banner = await queries.findByRole('button', {
      name: 'Amount changed — check again. These figures describe the previous scenario.',
    });
    expect(banner).toBeTruthy();
  });

  it('does not appear while the typed amount still matches the checked one', async () => {
    const queries = await renderScreen();
    await check(queries, '11000');

    await fireEvent.changeText(
      queries.getByLabelText('Planned amount, in Philippine pesos'),
      '11000',
    );

    await waitFor(() =>
      expect(
        queries.queryByRole('button', {
          name: /These figures describe the previous scenario/,
        }),
      ).toBeNull(),
    );
  });

  it('rechecks from the banner rather than making the owner find the Check button', async () => {
    const queries = await renderScreen();
    await check(queries, '11000');

    await fireEvent.changeText(
      queries.getByLabelText('Planned amount, in Philippine pesos'),
      '12000',
    );
    const banner = await queries.findByRole('button', {
      name: 'Amount changed — check again. These figures describe the previous scenario.',
    });

    apiGet.mockResolvedValueOnce({
      ...fixtures.highImpact,
      plannedAmount: 12000,
    });
    await fireEvent.press(banner);

    await waitFor(() =>
      expect(
        queries.queryByRole('button', {
          name: /These figures describe the previous scenario/,
        }),
      ).toBeNull(),
    );
  });
});

describe('Spending Impact — the first check', () => {
  it('renders a polite live region while the very first check is in flight', async () => {
    const queries = await renderScreen();

    // Nothing on screen yet: this is the case that used to announce nothing,
    // because "Updating…" only existed inside the result card.
    expect(queries.queryByLabelText('Updating the estimate')).toBeNull();

    let resolve: (value: unknown) => void = () => {};
    apiGet.mockReturnValueOnce(
      new Promise((r) => {
        resolve = r;
      }),
    );

    await fireEvent.changeText(
      queries.getByLabelText('Planned amount, in Philippine pesos'),
      '11000',
    );
    // Deliberately not awaited: the press is what puts the screen into the
    // in-flight state we want to observe, and the request behind it is still
    // pending. Awaiting here would wait for a settlement that has not happened.
    void fireEvent.press(queries.getByLabelText('Check this planned amount'));

    const live = await queries.findByLabelText('Updating the estimate');
    expect(live.props.accessibilityLiveRegion).toBe('polite');
    expect(queries.getByText('Updating…')).toBeTruthy();

    // The button reports its own busy state at the same time, so a reader
    // parked on the button is not left waiting in silence either.
    const button = queries.getByLabelText('Checking this planned amount');
    expect(button.props.accessibilityState.busy).toBe(true);

    resolve(fixtures.highImpact);
    await waitFor(() =>
      expect(queries.queryByLabelText('Updating the estimate')).toBeNull(),
    );
  });
});

describe('Spending Impact — when the AI is unreachable', () => {
  /** Types an item and asks FinSight to describe it. */
  async function askAboutItem(
    queries: Awaited<ReturnType<typeof renderScreen>>,
    response: unknown,
  ) {
    await fireEvent.changeText(
      queries.getByLabelText('What are you planning to buy? (optional)'),
      'Display fridge',
    );
    apiPost.mockResolvedValueOnce(response);
    await fireEvent.press(
      queries.getByLabelText(
        'What am I buying? Ask FinSight to describe this item.',
      ),
    );
  }

  it('selects record-derived price-range marks with exact amounts and source notes', async () => {
    const q = await renderScreen();
    await check(q, '11000');
    await askAboutItem(q, { review: null, priceContext: fixtures.priceContext });
    await q.findByRole('button', { name: 'Explore Purchase price range values' });
    await tapChart(q, 'Purchase price range', 0);
    expect(chartReadout(q, 'Purchase price range').props.accessibilityLabel).toContain('₱7,800.00');
    expect(chartReadout(q, 'Purchase price range').props.accessibilityLabel).toContain('From your own expense records');
    await fireEvent.press(q.getByRole('button', { name: 'Next value in Purchase price range' }));
    expect(chartReadout(q, 'Purchase price range').props.accessibilityLabel).toContain('Median amount from your own expense records');
    expect(chartReadout(q, 'Purchase price range').props.accessibilityLabel).toContain('₱9,200.00');
  });

  it('keeps the calculated figures on screen and says why the written half is missing', async () => {
    const queries = await renderScreen();
    await check(queries, '11000');

    await askAboutItem(queries, { review: null, priceContext: null });

    // The explanation has to distinguish the two halves, because the figures
    // are arithmetic and stay true whether or not the model answered.
    const note = await queries.findByText(/the AI is unreachable|couldn't describe this item/);
    expect(note).toBeTruthy();
    expect(
      queries.getByText(
        /Your figures above are calculated, not written by AI, so they are unaffected/,
      ),
    ).toBeTruthy();

    // And the figures really are still there, announced exactly as before.
    const gauge = queries.getByRole('progressbar', {
      name: 'This purchase as a share of your available funds',
    });
    expect(gauge.props.accessibilityValue.text).toBe(
      '84.0% of your available funds — high impact.',
    );
  });

  it('still shows the record-derived price context, and names it as counted rather than written', async () => {
    const queries = await renderScreen();
    await check(queries, '11000');

    await askAboutItem(queries, {
      review: null,
      priceContext: fixtures.priceContext,
    });

    // The panel's whole reason for existing is that these numbers are not the
    // model's, so it has to survive the model being unavailable.
    expect(
      await queries.findByText('Counted from your own records — not written by AI'),
    ).toBeTruthy();
    expect(queries.getByText('Chest freezer')).toBeTruthy();
  });
});

/**
 * The comparison period is the shared one (This week | Month | All time),
 * the same selector Home and Expense Insights show.
 */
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
      expect.objectContaining({ plannedAmount: 11000, period: 'all' }),
    );
  });
});

it('binds the spending-impact view to its own reporting period scope', () => {
  const wrapper = TypedSpendingImpactScreen({} as never);
  expect(wrapper.props.scope).toBe('spending-impact');
  expect(typeof wrapper.props.children.type).toBe('function');
});
