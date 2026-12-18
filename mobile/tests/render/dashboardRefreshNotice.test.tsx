import { testScreen } from './support/screen';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react-native';
import { Text } from 'react-native';

import * as fixtures from './support/fixtures';
import type { DashboardExpenseOverview } from '../../src/lib/expenseOverview';
import type { DashboardSummary, ReductionOpportunity } from '../../src/lib/types';

const apiGet = vi.fn();
let selectedProfile = fixtures.businessProfile;

vi.mock('@react-navigation/native', () => ({
  useFocusEffect: (effect: () => void | (() => void)) => {
    React.useEffect(() => effect(), [effect]);
  },
}));

vi.mock('../../src/lib/api', () => ({
  api: { get: (...args: unknown[]) => apiGet(...args) },
  errorMessage: (error: unknown) =>
    error instanceof Error ? error.message : 'Something went wrong.',
}));

vi.mock('../../src/context/AuthContext', () => ({
  useAuth: () => ({ preferences: { showDashboardMascotMessage: false } }),
}));

vi.mock('../../src/context/BusinessProfileContext', () => ({
  useBusinessProfiles: () => ({
    selected: selectedProfile,
    profiles: [fixtures.businessProfile],
    categories: fixtures.categories,
    error: null,
    refresh: vi.fn(),
    selectProfile: vi.fn(),
  }),
}));

vi.mock('../../src/context/ReportingPeriodContext', () => ({
  ReportingPeriodScope: ({ children }: { children: React.ReactNode }) => children,
  useReportingPeriod: () => ({
    selection: { kind: 'month', month: '2026-08' },
    setSelection: vi.fn(),
    ready: true,
  }),
}));

vi.mock('../../src/context/TourContext', () => ({ useTourHomeStage: vi.fn() }));
vi.mock('../../src/components/tour/targets', () => ({
  useTourScrollView: () => ({}),
  useTourTarget: () => ({}),
}));
vi.mock('../../src/components/HomeHeader', () => ({
  HomeHeader: ({ unreadCount }: { unreadCount: number }) => <Text>{`Unread alerts: ${unreadCount}`}</Text>,
}));
vi.mock('../../src/components/GreetingHero', () => ({ GreetingHero: () => null }));
vi.mock('../../src/components/PeriodSelector', () => ({ PeriodSelector: () => null, PeriodPill: () => null, PeriodStatus: () => null }));
// RecordCard (Recent records on Home) swipes; the harness has no native gesture module.
vi.mock('react-native-gesture-handler/ReanimatedSwipeable', () => ({
  default: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock('../../src/components/AskFinSight', () => ({ AskFinSight: () => null }));
vi.mock('../../src/context/AiChatContext', () => ({
  useAiChat: () => ({ newChat: vi.fn(), prepareQuestion: vi.fn() }),
}));
vi.mock('../../src/components/AskFinSightFab', () => ({
  AskFinSightFab: () => null,
  FAB_CLEARANCE: 0,
}));
vi.mock('../../src/components/charts', () => ({
  CashflowChart: ({ data }: { data: unknown[] }) => <Text>{`Cashflow points: ${data.length}`}</Text>,
  CategoryComparison: () => null,
}));

const { DashboardScreen: TypedDashboardScreen } = await import('../../src/screens/DashboardScreen');
const DashboardScreen = testScreen(TypedDashboardScreen);
const { ThemeProvider } = await import('../../src/context/ThemeContext');
const {
  beginServerStateSession,
  clearServerStateCache,
  invalidateServerState,
} = await import('../../src/lib/serverStateCache');

const navigation = { navigate: vi.fn() };

const summary: DashboardSummary = {
  periodDays: 31,
  periodStart: '2026-08-01',
  periodEnd: '2026-08-31',
  overview: { availableFunds: 5000, totalExpenses: 2000, totalSalesReference: 7000 },
  expenseCategoryBreakdown: [
    { categoryId: 10, categoryName: 'Stock', total: 2000, percent: 100 },
  ],
  recordsNeedingReview: 0,
  alerts: [],
  unreadAlertCount: 0,
  lifetime: { recordCount: 2, latestRecordDate: '2026-08-20' },
};

const recordDerivedZeroSummary: DashboardSummary = {
  ...summary,
  overview: {
    ...summary.overview,
    availableFunds: 7200,
    availableFundsCalculation: {
      calculatedAmount: 9200,
      ownerFundsAdded: 2000,
      baselineAmount: 5000,
      baselineAt: '2026-08-01T00:00:00.000Z',
      baselineDate: '2026-08-01',
      confirmedSalesAdded: 3000,
      confirmedExpensesDeducted: 800,
      confirmedSalesRecordCount: 2,
      confirmedExpenseRecordCount: 1,
      asOfDate: '2026-10-15',
    },
  },
};

const opportunity: ReductionOpportunity = {
  id: 'dashboard-opportunity',
  type: 'CATEGORY_PRESSURE',
  categoryId: 10,
  categoryName: 'Stock',
  priority: 'high',
  confidence: 'strong',
  observation: 'Stock costs rose against the previous period.',
  rationale: 'Stock accounts for most expenses in this period.',
  evidence: {
    currentAmount: 2000,
    previousAmount: 1500,
    changeAmount: 500,
    changePercent: 33,
    expenseSharePercent: 100,
    recordCount: 2,
    unusualRecordCount: 0,
    possibleDuplicateCount: 0,
  },
  costBehavior: 'variable',
  suggestedChecks: [],
  relatedRecordIds: [1, 2],
  limitations: [],
};

const overview: DashboardExpenseOverview = {
  view: 'dashboard',
  comparison: {
    status: 'available',
    data: { totals: { current: 2000, previous: 1500 }, categoryTrends: [] },
  },
  topOpportunity: { status: 'available', data: opportunity },
};

beforeEach(() => {
  selectedProfile = fixtures.businessProfile;
  clearServerStateCache();
  apiGet.mockReset();
  navigation.navigate.mockReset();
});

afterEach(async () => {
  await cleanup();
  clearServerStateCache();
});

describe('Dashboard unread badge', () => {
  const alert = (id: number) => ({
    id, businessProfileId: 1, expenseRecordId: null, type: 'Needs Review',
    message: `Alert ${id}`, dateCreated: '2026-08-20T00:00:00.000Z', readStatus: false,
  });

  function serve(dashboard: unknown) {
    apiGet.mockImplementation((path: string) => {
      if (path === '/dashboard/summary') return Promise.resolve(dashboard);
      if (path === '/insights/expense-overview') return Promise.resolve(overview);
      return Promise.reject(new Error(`unexpected path ${path}`));
    });
  }

  it("shows the server's unread total, not the ten alerts it sent", async () => {
    // The ten newest are read; four older unread alerts sit outside the list.
    serve({ ...summary, alerts: Array.from({ length: 10 }, (_, i) => ({ ...alert(i + 1), readStatus: true })), unreadAlertCount: 4 });
    const queries = await render(
      <ThemeProvider initialMode="light"><DashboardScreen navigation={navigation} /></ThemeProvider>,
    );

    expect(await queries.findByText('Unread alerts: 4')).toBeTruthy();
  });

  it('counts the alert rows when a cached summary has no total', async () => {
    const { unreadAlertCount: _omitted, ...older } = summary;
    serve({ ...older, alerts: [alert(1), alert(2)] });
    const queries = await render(
      <ThemeProvider initialMode="light"><DashboardScreen navigation={navigation} /></ThemeProvider>,
    );

    expect(await queries.findByText('Unread alerts: 2')).toBeTruthy();
  });
});

describe('Dashboard cached overview refresh', () => {
  it('opens monthly recovery independently of period filters and hides it on a failed profile switch', async () => {
    apiGet.mockImplementation(async (path: string, query: { businessProfileId: number }) => {
      if (path === '/dashboard/summary') return summary;
      if (path === '/insights/expense-overview') return overview;
      if (path === '/insights/recovery-target' && query.businessProfileId === fixtures.businessProfile.id) {
        return { month: '2026-12', status: 'below_target', target: 50000, progress: 65, remaining: 17500 };
      }
      throw new Error('offline');
    });
    const dashboard = () => <ThemeProvider initialMode="light"><DashboardScreen navigation={navigation} /></ThemeProvider>;
    const queries = await render(dashboard());
    const row = await queries.findByRole('button', { name: /Recovery target.*65% of ₱50,000.00.*₱17,500.00 to go/i });
    expect(apiGet).toHaveBeenCalledWith('/insights/recovery-target', { businessProfileId: selectedProfile.id, months: 6 });
    await fireEvent.press(row);
    expect(navigation.navigate).toHaveBeenLastCalledWith('Insights', { initial: false, screen: 'RecoveryTarget' });
    selectedProfile = { ...selectedProfile, id: selectedProfile.id + 1 };
    await queries.rerender(dashboard());
    expect(await queries.findByRole('button', { name: /Recovery target.*Target unavailable/i })).toBeTruthy();
    expect(queries.queryByText(/₱17,500.00 to go/)).toBeNull();
  });

  it('opens just the active month and business for expenses without a category', async () => {
    apiGet.mockImplementation(async (path: string) => {
      if (path === '/dashboard/summary') return summary;
      if (path === '/insights/expense-overview') return overview;
      if (path === '/insights/recovery-target') return {
        month: '2026-12', asOf: '2026-12-17', status: 'needs_review', undetermined: { count: 2, amount: 888 },
      };
      throw new Error('offline');
    });
    const q = await render(<ThemeProvider initialMode="light"><DashboardScreen navigation={navigation} /></ThemeProvider>);
    await fireEvent.press(await q.findByRole('button', { name: /2 expenses need a category.*₱888.00/ }));
    expect(navigation.navigate).toHaveBeenLastCalledWith('Records', {
      initial: false, screen: 'RecordsList', params: {
        businessProfileId: selectedProfile.id, type: 'expense', categoryStatus: 'undetermined',
        dateFrom: '2026-12-01', dateTo: '2026-12-17',
      },
    });
  });

  it('withholds recovery progress while records need review', async () => {
    apiGet.mockImplementation(async (path: string) => {
      if (path === '/dashboard/summary') return summary;
      if (path === '/insights/expense-overview') return overview;
      if (path === '/insights/recovery-target') {
        return { month: '2026-12', status: 'needs_review', target: 50000, progress: 120, remaining: 0 };
      }
      throw new Error('offline');
    });
    const queries = await render(
      <ThemeProvider initialMode="dark"><DashboardScreen navigation={navigation} /></ThemeProvider>,
    );
    expect(await queries.findByRole('button', { name: /Recovery target.*Review records before using the target/i })).toBeTruthy();
    expect(queries.queryByText(/120% of/)).toBeNull();
  });

  it('opens the Expenses Review tab for records needing review', async () => {
    apiGet.mockImplementation((path: string) => {
      if (path === '/dashboard/summary') return Promise.resolve({ ...summary, recordsNeedingReview: 3 });
      if (path === '/insights/expense-overview') return Promise.resolve(overview);
      return Promise.reject(new Error(`unexpected path ${path}`));
    });
    const queries = await render(
      <ThemeProvider initialMode="light"><DashboardScreen navigation={navigation} /></ThemeProvider>,
    );
    await fireEvent.press(await queries.findByRole('button', { name: '3 to review' }));
    expect(navigation.navigate).toHaveBeenLastCalledWith('Insights', { initial: false, screen: 'ExpenseBehavior', params: { section: 'alerts' } });
  });

  it('keeps the cached overview visible and names the failed refresh', async () => {
    beginServerStateSession('dashboard-refresh');
    let failOverview = false;
    apiGet.mockImplementation((path: string) => {
      if (path === '/dashboard/summary') return Promise.resolve(summary);
      if (path === '/insights/expense-overview') {
        return failOverview
          ? Promise.reject(new Error('Could not refresh expense details.'))
          : Promise.resolve(overview);
      }
      return Promise.reject(new Error(`unexpected path ${path}`));
    });

    const queries = await render(
      <ThemeProvider initialMode="light">
        <DashboardScreen navigation={navigation} />
      </ThemeProvider>,
    );

    await queries.findByText('Where it went');
    failOverview = true;
    invalidateServerState({ pathPrefixes: ['/insights/expense-overview'] });

    expect(await queries.findByText("Couldn't refresh")).toBeTruthy();
    expect(queries.getByText('Where it went')).toBeTruthy();
    expect(queries.queryByRole('button', { name: 'Save on Stock' })).toBeNull();
  });

  it('shows one "Where it went" card in place of More charts, linking to the trend screens', async () => {
    beginServerStateSession('dashboard-where-it-went');
    navigation.navigate.mockReset();
    apiGet.mockImplementation((path: string) => {
      if (path === '/dashboard/summary') return Promise.resolve(summary);
      if (path === '/insights/expense-overview') return Promise.resolve(overview);
      return Promise.reject(new Error(`unexpected path ${path}`));
    });

    const queries = await render(
      <ThemeProvider initialMode="light">
        <DashboardScreen navigation={navigation} />
      </ThemeProvider>,
    );

    await queries.findByText('Where it went');
    expect(queries.queryByRole('button', { name: 'More charts' })).toBeNull();
    // Home no longer loads the cashflow series; its own screen does.
    expect(apiGet.mock.calls.some((call) => call[0] === '/dashboard/cashflow')).toBe(false);
    expect(queries.getByText('Where it went')).toBeTruthy();
    await fireEvent.press(queries.getByRole('link', { name: 'Money in and out' }));
    expect(navigation.navigate).toHaveBeenCalledWith('MoneyFlow');
    await fireEvent.press(queries.getByRole('link', { name: 'Spending trends' }));
    expect(navigation.navigate).toHaveBeenCalledWith('Insights', { initial: false, screen: 'ExpenseBehavior' });
  });
});

describe('Dashboard record-derived financial figures', () => {
  it('shows the funds provenance and no budget card', async () => {
    beginServerStateSession('dashboard-record-derived-zero');
    apiGet.mockImplementation((path: string) => {
      if (path === '/dashboard/summary') return Promise.resolve(recordDerivedZeroSummary);
      if (path === '/insights/expense-overview') return Promise.resolve(overview);
      return Promise.reject(new Error(`unexpected path ${path}`));
    });

    const queries = await render(
      <ThemeProvider initialMode="light">
        <DashboardScreen navigation={navigation} />
      </ThemeProvider>,
    );

    expect(await queries.findByText('₱9,200.00')).toBeTruthy();
    await fireEvent.press(await queries.findByRole('button', { name: 'How available funds are worked out' }));
    expect(queries.getByText('Available funds are the money you set aside for your business.')).toBeTruthy();
    expect(
      queries.getByText(
        'Started at ₱5,000.00 on Aug 1, 2026. You added ₱2,000.00. Added ₱3,000.00 from 2 confirmed sales. Deducted ₱800.00 from 1 confirmed expense.',
      ),
    ).toBeTruthy();
    expect(queries.queryByRole('button', { name: 'Open budget' })).toBeNull();
    expect(apiGet.mock.calls.some((call) => call[0] === '/insights/budget')).toBe(false);
  });
});

it('opens Net guidance with the dashboard amounts and no reduction opportunity', async () => {
  apiGet.mockImplementation((path: string) => {
    if (path === '/dashboard/summary') {
      return Promise.resolve({
        ...summary,
        overview: { ...summary.overview, totalSalesReference: 1000 },
      });
    }
    if (path === '/insights/expense-overview') return Promise.resolve(overview);
    return Promise.reject(new Error(`unexpected path ${path}`));
  });
  const queries = await render(
    <ThemeProvider initialMode="light"><DashboardScreen navigation={navigation} /></ThemeProvider>,
  );

  await fireEvent.press(await queries.findByRole('button', { name: 'How can I improve this?' }));
  expect(await queries.findByText('Improve your Net')).toBeTruthy();
  expect(queries.getByText(/expenses exceeded sales by.*₱1,000\.00/i)).toBeTruthy();
  expect(queries.queryByText(opportunity.observation)).toBeNull();
  expect(queries.queryByRole('button', { name: /reduction opportunities/i })).toBeNull();

  await fireEvent.press(queries.getByRole('button', { name: 'Calculate gross margin' }));
  const cost = queries.getByLabelText('Cost of goods sold');
  await fireEvent.changeText(cost, '600');
  expect(queries.getByText('40.0%')).toBeTruthy();
  expect(queries.getByText('Your other costs are the gap')).toBeTruthy();

  // Per item: 10 items at ₱60 against ₱1,000 sales is ₱100 each; ₱1,400 other costs need 35 items.
  await fireEvent.press(queries.getByRole('button', { name: /Per item/ }));
  await fireEvent.changeText(queries.getByLabelText('Items sold'), '10');
  await fireEvent.changeText(queries.getByLabelText('Cost per item'), '60');
  expect(queries.getByText('₱100.00')).toBeTruthy();
  expect(queries.getByText('35')).toBeTruthy();
});

it('binds the dashboard view to its own reporting period scope', () => {
  const wrapper = TypedDashboardScreen({} as never);
  expect(wrapper.props.scope).toBe('dashboard');
  expect(typeof wrapper.props.children.type).toBe('function');
});
