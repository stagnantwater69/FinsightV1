import { testScreen } from './support/screen';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { clearServerStateCache } from '../../src/lib/serverStateCache';

import * as fixtures from './support/fixtures';
import type { RecoveryTarget } from '../../src/screens/RecoveryTargetScreen';

const apiGet = vi.fn();
const apiPut = vi.fn();
const prepareQuestion = vi.fn();
let selected = fixtures.businessProfile;

vi.mock('@react-navigation/native', () => ({
  useFocusEffect: (effect: () => void | (() => void)) => {
    React.useEffect(() => effect(), [effect]);
  },
}));
vi.mock('../../src/lib/api', () => ({
  api: { get: (...args: unknown[]) => apiGet(...args), put: (...args: unknown[]) => apiPut(...args), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  errorMessage: (err: unknown) => (err instanceof Error ? err.message : 'Something went wrong.'),
  ApiError: class ApiError extends Error {},
}));
vi.mock('../../src/context/BusinessProfileContext', () => ({
  useBusinessProfiles: () => ({
    profiles: [fixtures.businessProfile], selected, categories: fixtures.categories,
    loading: false, error: null, selectProfile: vi.fn(), refresh: vi.fn(), refreshCategories: vi.fn(), createCategory: vi.fn(),
  }),
  BusinessProfileProvider: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock('../../src/context/AiChatContext', () => ({ useAiChat: () => ({ prepareQuestion }) }));
vi.mock('../../src/components/AskFinSight', () => ({ AskFinSight: () => null }));
vi.mock('../../src/components/AskFinSightFab', () => ({ AskFinSightFab: () => null, FAB_CLEARANCE: 0 }));

const { ThemeProvider } = await import('../../src/context/ThemeContext');
const { RecoveryTargetScreen: TypedScreen } = await import('../../src/screens/RecoveryTargetScreen');
const RecoveryTargetScreen = testScreen(TypedScreen);

const BELOW: RecoveryTarget = {
  asOf: '2026-12-17', month: '2026-12', status: 'below_target', target: 50000, sales: 32500, progress: 65,
  remaining: 17500, salesAboveTarget: 0, estimatedProfit: -10500, reviewReasons: [], excluded: { count: 0, amount: 0 },
  contributionMargin: 19500, marginRatio: 0.6, marginPercent: 60, marginBasis: 'this_month', marginBasisMonth: '2026-12',
  marginWarning: null,
  costs: { fixed: 30000, recordedFixed: 15000, expectedBills: 15000, variable: 13000, total: 43000 },
  pending: { count: 0, amount: 0, significant: false },
  categories: [
    { categoryId: 1, name: 'Rent', costType: 'FIXED', amount: 15000 },
    { categoryId: 2, name: 'Ingredients', costType: 'VARIABLE', amount: 13000 },
  ],
  expectedBills: [{ label: 'Salaries', dueDate: '2026-12-30', amount: 15000 }],
  history: [
    { month: '2026-11', sales: 45000, target: 50000, status: 'below_target' },
    { month: '2026-12', sales: 32500, target: 50000, status: 'in_progress' },
  ],
  insights: [{ kind: 'what_if', title: 'How bills move your target', message: 'Each ₱1,000 change in monthly bills moves your target by about ₱1,666.67.' }],
};

const navigation = { navigate: vi.fn(), goBack: vi.fn(), setOptions: vi.fn() };

function screenTree(mode: 'light' | 'dark' | 'classic' = 'light') {
  return <ThemeProvider initialMode={mode}><RecoveryTargetScreen navigation={navigation} /></ThemeProvider>;
}

function renderScreen(data: RecoveryTarget = BELOW) {
  apiGet.mockImplementation((path: string) =>
    path === '/insights/recovery-target' ? Promise.resolve(data) : Promise.reject(new Error(`unexpected path ${path}`)),
  );
  return render(screenTree());
}

beforeEach(() => {
  clearServerStateCache();
  selected = fixtures.businessProfile;
  prepareQuestion.mockReset();
  navigation.navigate.mockReset();
  apiGet.mockReset();
  apiPut.mockReset();
});

describe('RecoveryTargetScreen', () => {
  const options = {
    desiredProfit: null, monthly: null, daily: null, marginRatio: 0.6, provisional: false,
    operatingDays: 24, dayBasis: 'schedule' as const,
  };
  const saved = { ...options, desiredProfit: 6000, monthly: 60000, daily: 2500 };
  const path = '/insights/recovery-target/sales-target';
  const scope = { businessProfileId: fixtures.businessProfile.id, month: BELOW.month };

  it('opens only expenses missing a category for the active business and reporting dates', async () => {
    const screen = await renderScreen({
      ...BELOW, status: 'needs_review', undetermined: { count: 2, amount: 1234.56 },
      reviewReasons: ['Choose categories for unresolved expenses before relying on this target.'],
    });
    expect(await screen.findByText(/2 expenses.*1,234\.56.*need a category/)).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Review 2 expenses' }));
    expect(navigation.navigate).toHaveBeenCalledWith('Records', {
      initial: false, screen: 'RecordsList', params: {
        businessProfileId: selected.id, type: 'expense', categoryStatus: 'undetermined',
        dateFrom: '2026-12-01', dateTo: '2026-12-17',
      },
    });
  });

  it('sets operating days with a new sales target and includes special openings', async () => {
    const week = { openWeekdays: null, weekdayCounts: [4, 4, 5, 5, 4, 4, 3], specialOpenDays: 1 };
    const screen = await renderScreen({ ...BELOW, salesTarget: { ...options, week, dayBasis: 'estimate' } });
    await fireEvent.press(await screen.findByRole('button', { name: 'Add sales target' }));
    await fireEvent.changeText(screen.getByLabelText('Desired profit (₱)'), '6000');
    await fireEvent.press(screen.getByRole('button', { name: 'Monday' }));
    expect(screen.getByText('5 open days this month')).toBeTruthy();
    expect(screen.getByText('₱12,000.00')).toBeTruthy();
    apiGet.mockResolvedValueOnce({ ...BELOW, salesTarget: saved });
    await fireEvent.press(screen.getByRole('button', { name: 'Save target' }));
    expect(apiPut).toHaveBeenCalledWith(path, { ...scope, desiredProfit: 6000, openWeekdays: [1] });
  });

  it('previews sales separately from break-even, validates profit and refreshes the saved target', async () => {
    const screen = await renderScreen({ ...BELOW, salesTarget: options });
    await fireEvent.press(await screen.findByRole('button', { name: 'Add sales target' }));
    const input = screen.getByLabelText('Desired profit (₱)');
    for (const bad of ['-2', '5.001', '1e5', '10000000000', '']) {
      await fireEvent.changeText(input, bad);
      await fireEvent.press(screen.getByRole('button', { name: 'Save target' }));
      expect(apiPut).not.toHaveBeenCalled();
    }
    await fireEvent.changeText(input, '6,000');
    expect(screen.getByText('₱60,000.00')).toBeTruthy();
    expect(screen.getByText('₱2,500.00')).toBeTruthy();
    expect(screen.getByText(/24 open days/)).toBeTruthy();
    await fireEvent.press(screen.getByText('How does profit affect my target?'));
    expect(screen.getByText('(₱30,000.00 + ₱6,000.00) ÷ 0.6 ≈ ₱60,000.00')).toBeTruthy();
    apiGet.mockResolvedValueOnce({ ...BELOW, salesTarget: saved });
    await fireEvent.press(screen.getByRole('button', { name: 'Save target' }));
    expect(apiPut).toHaveBeenCalledWith(path, { ...scope, desiredProfit: 6000 });
    expect(await screen.findByRole('button', { name: 'Edit sales target' })).toBeTruthy();
    expect(screen.getByText('₱60,000.00')).toBeTruthy();
    expect(screen.getByLabelText('Recovery progress 65%')).toBeTruthy();
  });

  it('can set zero profit and remove the saved target independently', async () => {
    const screen = await renderScreen({ ...BELOW, salesTarget: saved });
    await fireEvent.press(await screen.findByRole('button', { name: 'Edit sales target' }));
    await fireEvent.changeText(screen.getByLabelText('Desired profit (₱)'), '0');
    apiGet.mockResolvedValueOnce({ ...BELOW, salesTarget: { ...saved, desiredProfit: 0, monthly: 50000, daily: 2083.33 } });
    await fireEvent.press(screen.getByRole('button', { name: 'Save target' }));
    expect(apiPut).toHaveBeenCalledWith(path, { ...scope, desiredProfit: 0 });
    await fireEvent.press(await screen.findByRole('button', { name: 'Edit sales target' }));
    expect(screen.getByText('₱2,083.33')).toBeTruthy();
    apiGet.mockResolvedValueOnce({ ...BELOW, salesTarget: options });
    await fireEvent.press(screen.getByRole('button', { name: 'Remove target' }));
    expect(apiPut).toHaveBeenLastCalledWith(path, { ...scope, desiredProfit: null });
    expect(await screen.findByRole('button', { name: 'Add sales target' })).toBeTruthy();
  });

  it('flags provisional data, avoids an unavailable daily average and clears the editor on a business switch', async () => {
    const screen = await renderScreen({ ...BELOW, salesTarget: { ...saved, dayBasis: 'unavailable', provisional: true } });
    expect(await screen.findByText(/Provisional target/)).toBeTruthy();
    expect(screen.queryByText('Average per open day')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Edit sales target' }));
    await fireEvent.changeText(screen.getByLabelText('Desired profit (₱)'), '5555');
    apiPut.mockRejectedValueOnce(new Error('Save failed'));
    await fireEvent.press(screen.getByRole('button', { name: 'Save target' }));
    expect(await screen.findByText('Save failed')).toBeTruthy();
    apiGet.mockResolvedValueOnce({ ...BELOW, salesTarget: options });
    selected = { ...fixtures.businessProfile, id: 995 };
    await screen.rerender(screenTree());
    expect(await screen.findByRole('button', { name: 'Add sales target' })).toBeTruthy();
    expect(screen.queryByLabelText('Desired profit (₱)')).toBeNull();
    expect(screen.queryByText('Save failed')).toBeNull();
  });

  it('asks about the visible gap, contribution margin or monthly bills without sending automatically', async () => {
    const screen = await renderScreen();
    await fireEvent.press(await screen.findByRole('button', { name: 'Explain this number' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Explain my margin' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Explain monthly bills' }));
    expect(prepareQuestion.mock.calls.map(([question, , , origin]) => [question, origin])).toEqual([
      [expect.stringMatching(/17,500\.00 more in sales/), 'Recovery Target'],
      [expect.stringMatching(/contribution margin/), 'Recovery Target'],
      [expect.stringMatching(/monthly bills/), 'Recovery Target'],
    ]);
  });

  it('shows the monthly target and gap without a daily pace or operating schedule', async () => {
    const screen = await renderScreen();
    // Once on the target card, once on November's trend row.
    expect(await screen.findAllByText('Below target')).toHaveLength(2);
    expect(screen.getByText('65%')).toBeTruthy();
    expect(screen.getByText('Sales still needed')).toBeTruthy();
    expect(screen.getByText('₱17,500.00')).toBeTruthy();
    expect(screen.getByText('Break-even target')).toBeTruthy();
    expect(screen.getByText('Sales so far')).toBeTruthy();
    expect(screen.queryByText(/open days|a day|daily amount/i)).toBeNull();
    expect(screen.getByText(/Estimated operating loss/)).toBeTruthy();
    expect(screen.getByRole('progressbar', { name: 'Recovery progress 65%' }).props.accessibilityValue)
      .toMatchObject({ min: 0, max: 100, now: 65 });
    expect(apiGet).toHaveBeenCalledWith('/insights/recovery-target', { businessProfileId: fixtures.businessProfile.id, months: 6 });
  });

  it('keeps extra sales separate from profit and caps only the filled meter', async () => {
    const screen = await renderScreen({
      ...BELOW, status: 'exceeded', sales: 100000, progress: 200, remaining: 0,
      salesAboveTarget: 50000, estimatedProfit: 30000, contributionMargin: 60000,
      costs: { ...BELOW.costs, variable: 40000, total: 70000 },
    });
    expect(await screen.findByText('Sales above target')).toBeTruthy();
    expect(screen.getByLabelText('Sales above target, ₱50,000.00')).toBeTruthy();
    expect(screen.getByText(/Estimated operating profit.*30,000/)).toBeTruthy();
    expect(screen.getByRole('progressbar', { name: 'Recovery progress 200%' }).props.accessibilityValue)
      .toMatchObject({ now: 100, text: '200%' });
    expect(screen.queryByText('Sales still needed')).toBeNull();
  });

  it('shows the exact break-even state without implying the owner made a profit', async () => {
    const screen = await renderScreen({
      ...BELOW, status: 'reached', sales: 50000, progress: 100, remaining: 0, estimatedProfit: 0,
      contributionMargin: 30000, costs: { ...BELOW.costs, variable: 20000, total: 50000 },
    });
    expect(await screen.findByText('Break-even reached')).toBeTruthy();
    expect(screen.getByText('Sales cover your operating costs.')).toBeTruthy();
    expect(screen.queryByText(/Estimated operating profit|Sales still needed/)).toBeNull();
  });

  it('explains the peso split and lets an owner inspect expected bills and sales costs', async () => {
    const screen = await renderScreen();
    expect(await screen.findByText('Where each ₱1 goes')).toBeTruthy();
    expect(screen.getByText('₱0.40')).toBeTruthy();
    expect(screen.getByText('₱0.60')).toBeTruthy();
    expect(screen.getByText('69.8%')).toBeTruthy();
    expect(screen.queryByText('Ingredients')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: /Monthly bills.*2 items/ }));
    expect(screen.getByText('Rent')).toBeTruthy();
    expect(screen.getByText(/Salaries.*expected/i)).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: /Supplies & sales costs.*1 item/ }));
    expect(screen.getByText('Ingredients')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'How is this calculated?' }));
    expect(screen.getByText(/30,000.*0.6.*50,000/)).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Manage cost types' }));
    expect(navigation.navigate).toHaveBeenCalledWith('Records', { initial: false, screen: 'Categories' });
  });

  it('never shows a target when the margin is not positive', async () => {
    const screen = await renderScreen({
      ...BELOW, status: 'no_positive_margin', target: null, progress: null, remaining: null, marginRatio: -0.2, marginPercent: -20, marginWarning: 'negative',
      contributionMargin: -6500, estimatedProfit: -36500, costs: { ...BELOW.costs, variable: 39000, total: 69000 },
    });
    expect(await screen.findByText('No break-even yet')).toBeTruthy();
    expect(screen.queryByLabelText(/Recovery progress/)).toBeNull();
    expect(screen.getByText(/Contribution margin -20%/)).toBeTruthy();
    expect(screen.queryByText(/of every/)).toBeNull();
    expect(screen.getByText(/Estimated operating loss.*36,500/)).toBeTruthy();
  });

  it('keeps long trend ranges compact and lets owners inspect the rest in dark mode', async () => {
    const history = Array.from({ length: 12 }, (_, m) => ({
      month: `2026-${String(m + 1).padStart(2, '0')}`, sales: m * 1000, target: 10000,
      status: m === 11 ? 'in_progress' : 'below_target',
    }));
    apiGet.mockImplementation((_path: string, params: { months: number }) =>
      Promise.resolve(params.months === 12 ? { ...BELOW, history } : BELOW));
    const screen = await render(screenTree('dark'));
    await fireEvent.press(await screen.findByLabelText('Months shown, 12 months'));
    const expand = await screen.findByRole('button', { name: 'Show all 12 months' });
    expect(screen.queryByText('January 2026')).toBeNull();
    await fireEvent.press(expand);
    expect(screen.getByText('January 2026')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Show fewer months' }));
    expect(screen.queryByText('January 2026')).toBeNull();
  });

  it('does not suggest a profit or a percentage split when costs need review in Classic', async () => {
    apiGet.mockResolvedValue({ ...BELOW, status: 'needs_review', target: null, marginRatio: null, marginPercent: null,
      estimatedProfit: 32500, reviewReasons: ['Check your sales costs.'] });
    const screen = await render(screenTree('classic'));
    expect(await screen.findByText('Check your sales costs.')).toBeTruthy();
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(screen.queryByText(/Estimated operating profit|Where each ₱1 goes/)).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Add sale' }));
    expect(navigation.navigate).toHaveBeenCalledWith('Records', { initial: false, screen: 'AddSales' });
  });

  it('clearly separates a historical estimate from current progress and sales', async () => {
    const screen = await renderScreen({
      ...BELOW, status: 'needs_review', sales: 0, progress: null, remaining: null, marginBasis: 'previous_month', marginBasisMonth: '2026-11',
      reviewReasons: ['Record sales to see this month’s margin.'],
    });
    expect(await screen.findByText(/Historical estimate.*November 2026/)).toBeTruthy();
    expect(screen.getByText(/Record sales to see/)).toBeTruthy();
    expect(screen.queryByLabelText(/Recovery progress/)).toBeNull();
    expect(screen.queryByText(/of every/)).toBeNull();
  });

  it('explains exclusions and uncertainty, links to Records, and only prepares chat when asked', async () => {
    const screen = await renderScreen({
      ...BELOW, status: 'needs_review', reviewReasons: ['Check your bulk purchase.'], excluded: { count: 1, amount: 60000 },
      history: [{ month: '2026-11', sales: 12000, target: null, status: 'needs_review' }],
    });
    expect(await screen.findByText('Check your bulk purchase.')).toBeTruthy();
    expect(screen.getByText(/60,000\.00.*excluded/i)).toBeTruthy();
    expect(screen.getAllByText('Needs review')).toHaveLength(2);
    expect(screen.queryByLabelText(/Recovery progress/)).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Review in Records' }));
    expect(navigation.navigate).toHaveBeenCalledWith('Records', { initial: false, screen: 'RecordsList' });
    expect(prepareQuestion).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('button', { name: 'Explain this number' }));
    expect(prepareQuestion).toHaveBeenCalledWith(expect.stringMatching(/recovery target.*50,000\.00/i), undefined, undefined, 'Recovery Target');
  });

  it('validates custom months and keeps the current summary visible when a trend request fails', async () => {
    const screen = await renderScreen();
    await fireEvent.press(await screen.findByLabelText('Months shown, Custom'));
    const from = screen.getByLabelText('Start month');
    const to = screen.getByLabelText('End month');
    const apply = screen.getByRole('button', { name: 'Apply range' });
    await fireEvent.changeText(from, '1899-12');
    await fireEvent.press(apply);
    expect(screen.getByText(/1900/)).toBeTruthy();
    await fireEvent.changeText(from, '2023-12');
    await fireEvent.press(apply);
    expect(screen.getByText(/up to 36 months/)).toBeTruthy();
    await fireEvent.changeText(from, '2026-11');
    await fireEvent.changeText(to, '2027-01');
    await fireEvent.press(apply);
    expect(screen.getByText(/future/)).toBeTruthy();
    await fireEvent.changeText(to, '2026-04');
    await fireEvent.press(apply);
    expect(screen.getByText(/before the start month/)).toBeTruthy();
    expect(apiGet).toHaveBeenCalledTimes(1);
    apiGet.mockRejectedValueOnce(new Error('Trends failed'));
    await fireEvent.changeText(to, '2026-11');
    await fireEvent.press(apply);
    expect(await screen.findByText(/Trends failed/)).toBeTruthy();
    expect(apiGet).toHaveBeenLastCalledWith('/insights/recovery-target', { businessProfileId: fixtures.businessProfile.id, startMonth: '2026-11', endMonth: '2026-11' });
    expect(screen.getByLabelText('Recovery progress 65%')).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('Months shown, 3 months'));
    await waitFor(() => expect(apiGet).toHaveBeenLastCalledWith('/insights/recovery-target', { businessProfileId: fixtures.businessProfile.id, months: 3 }));
  });

  it('cannot leak the previous business after a failed switch or a late result', async () => {
    const screen = await renderScreen();
    expect(await screen.findByText('65%')).toBeTruthy();
    let resolve!: (value: RecoveryTarget) => void;
    apiGet.mockReturnValueOnce(new Promise<RecoveryTarget>((done) => { resolve = done; }));
    selected = { ...fixtures.businessProfile, id: 991 };
    await screen.rerender(screenTree());
    expect(screen.queryByText('65%')).toBeNull();
    apiGet.mockRejectedValueOnce(new Error('No access'));
    selected = { ...fixtures.businessProfile, id: 992 };
    await screen.rerender(screenTree());
    expect(await screen.findByText(/No access/)).toBeTruthy();
    await act(async () => resolve(BELOW));
    expect(screen.queryByText('65%')).toBeNull();
    expect(screen.getByText(/No access/)).toBeTruthy();
  });

  it('invites a new business to add records and opens the existing forms', async () => {
    const screen = await renderScreen({
      ...BELOW, status: 'insufficient_data', target: null, sales: 0, progress: null, remaining: null, marginRatio: null,
      costs: { fixed: 0, recordedFixed: 0, expectedBills: 0, variable: 0, total: 0 }, categories: [], expectedBills: [],
      history: BELOW.history.map((m) => ({ ...m, sales: 0, target: null })), insights: [],
    });
    expect(await screen.findByText('Start tracking your recovery target')).toBeTruthy();
    expect(screen.getByLabelText('Months shown, Custom')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Scan receipt' }));
    expect(navigation.navigate).toHaveBeenCalledWith('Records', { initial: false, screen: 'ScanReceipt' });
  });
});
