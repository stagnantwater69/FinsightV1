import { testScreen } from './support/screen';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react-native';

import * as fixtures from './support/fixtures';
import type { RecordItem } from '../../src/lib/types';

const apiGet = vi.fn();
const apiPost = vi.fn();
vi.mock('expo-crypto', () => ({ randomUUID: () => globalThis.crypto.randomUUID() }));
const apiPatch = vi.fn();
const apiDelete = vi.fn();
const navigate = vi.fn();
const setParams = vi.fn();
const setParentParams = vi.fn();

vi.mock('@react-navigation/native', () => ({
  useFocusEffect: (effect: () => void | (() => void)) => {
    React.useEffect(() => effect(), [effect]);
  },
}));

// The gesture-aware list needs the native gesture module; off-device the
// plain React Native list renders the same rows.
vi.mock('react-native-gesture-handler', async () => {
  const RN = await import('react-native');
  return { FlatList: RN.FlatList, RefreshControl: RN.RefreshControl };
});

vi.mock('react-native-gesture-handler/ReanimatedSwipeable', () => ({
  default: ({
    children,
    renderLeftActions,
    renderRightActions,
  }: {
    children: React.ReactNode;
    renderLeftActions?: () => React.ReactNode;
    renderRightActions?: () => React.ReactNode;
  }) => (
    <>
      {renderLeftActions?.()}
      {children}
      {renderRightActions?.()}
    </>
  ),
}));

vi.mock('@react-native-community/datetimepicker', () => ({
  default: () => null,
}));

vi.mock('../../src/lib/api', () => ({
  api: {
    get: (...args: unknown[]) => apiGet(...args),
    patch: (...args: unknown[]) => apiPatch(...args),
    delete: (...args: unknown[]) => apiDelete(...args),
    post: (...args: unknown[]) => apiPost(...args),
  },
  errorMessage: (error: unknown) =>
    error instanceof Error ? error.message : 'Something went wrong.',
  ApiError: class ApiError extends Error {},
}));

vi.mock('../../src/context/BusinessProfileContext', () => ({
  useBusinessProfiles: () => ({
    profiles: [fixtures.businessProfile],
    selected: fixtures.businessProfile,
    categories: fixtures.categories,
    categoriesLoading: false,
    categoriesError: null,
    loading: false,
    error: null,
    selectProfile: vi.fn(),
    refresh: vi.fn(),
    refreshCategories: vi.fn(),
    createCategory: vi.fn(),
  }),
  BusinessProfileProvider: ({ children }: { children: React.ReactNode }) => children,
}));

const { RecordsScreen: TypedRecordsScreen } = await import('../../src/screens/records/RecordsListScreen');
const RecordsScreen = testScreen(TypedRecordsScreen);
const { ThemeProvider } = await import('../../src/context/ThemeContext');
const { beginServerStateSession, clearServerStateCache } = await import('../../src/lib/serverStateCache');

const navigation = {
  navigate,
  setParams,
  getParent: () => ({ setParams: setParentParams }),
};
const route = { params: {} };

function record(id: number, description: string): RecordItem {
  return {
    id,
    type: 'expense',
    businessProfileId: fixtures.businessProfile.id,
    categoryId: fixtures.categories[0]!.id,
    duplicateOfRecordId: null,
    date: '2026-08-20',
    description,
    amount: 1200,
    source: 'MANUAL_ENTRY',
    reviewStatus: 'Needs Review',
    duplicateStatus: 'Flagged',
    largeExpenseFlag: true,
    createdAt: '2026-08-20T02:00:00.000Z',
  };
}

function searchCalls() {
  return apiGet.mock.calls.filter((call) => call[0] === '/records/search');
}

async function renderScreen() {
  return render(
    <ThemeProvider initialMode="light">
      <RecordsScreen navigation={navigation} route={route} />
    </ThemeProvider>,
  );
}

beforeEach(() => {
  clearServerStateCache();
  beginServerStateSession(7);
  apiGet.mockReset();
  apiPost.mockReset();
  apiPatch.mockReset().mockResolvedValue(undefined);
  apiDelete.mockReset().mockResolvedValue(undefined);
  navigate.mockReset();
  setParams.mockReset();
  setParentParams.mockReset();
  apiGet.mockImplementation(async (path: string) => {
    if (path === '/records/search') return { items: [record(1, 'Shop rent')], nextCursor: null };
    if (path === '/records/flagged/count') return { expenses: 0, sales: 0, total: 0 };
    if (path.includes('import')) return [];
    throw new Error(`Unexpected path ${path}`);
  });
});

afterEach(async () => {
  await cleanup();
  clearServerStateCache();
});

describe('Records filters', () => {
  it('leaves history, adding sales and adding funds to the plus menu', async () => {
    const q = await renderScreen();
    expect(q.queryByRole('button', { name: 'Add sale' })).toBeNull();
    expect(q.queryByRole('button', { name: 'Add funds' })).toBeNull();
    expect(q.queryByRole('button', { name: /history/i })).toBeNull();
  });

  it('scopes cost-type review links to the business and recovery month', async () => {
    const params = { type: 'expense', costBehavior: 'UNCLASSIFIED', dateFrom: '2026-08-01', dateTo: '2026-08-20' };
    const tree = (businessProfileId: number) => (
      <ThemeProvider initialMode="light">
        <RecordsScreen navigation={navigation} route={{ params: { ...params, businessProfileId } }} />
      </ThemeProvider>
    );
    const q = await render(tree(42));
    await q.findByText('Shop rent');
    expect(searchCalls().every(([, query]) => !query.costBehavior && !query.dateFrom)).toBe(true);
    await q.rerender(tree(fixtures.businessProfile.id));
    await waitFor(() => expect(searchCalls().at(-1)?.[1]).toMatchObject({ ...params, businessProfileId: fixtures.businessProfile.id }));
    expect(q.getByRole('button', { name: 'Remove filter: Cost type: Undetermined' })).toBeTruthy();
  });

  it('opens just the expenses needing a category for the recovery month, and ignores a stale business link', async () => {
    const params = { type: 'expense', categoryStatus: 'undetermined', dateFrom: '2026-08-01', dateTo: '2026-08-20' };
    const tree = (businessProfileId: number) => (
      <ThemeProvider initialMode="light">
        <RecordsScreen navigation={navigation} route={{ params: { ...params, businessProfileId } }} />
      </ThemeProvider>
    );
    const q = await render(tree(42));
    await q.findByText('Shop rent');
    expect(searchCalls().every(([, query]) => !query.categoryStatus && !query.dateFrom)).toBe(true);
    await q.rerender(tree(fixtures.businessProfile.id));
    await waitFor(() => expect(searchCalls().at(-1)?.[1]).toMatchObject({ ...params, businessProfileId: fixtures.businessProfile.id }));
    expect(q.getByRole('button', { name: 'Remove filter: Needs category' })).toBeTruthy();
    expect(q.queryByText('How it was added')).toBeNull();
    expect(setParams).toHaveBeenCalledWith(expect.objectContaining({ categoryStatus: undefined, businessProfileId: undefined }));
  });

  it('clears conflicting cost filters and resets the category status on Sales', async () => {
    const q = await renderScreen();
    await q.findByText('Shop rent');
    await fireEvent.press(q.getByRole('button', { name: 'Filters' }));
    await fireEvent.press(q.getByRole('button', { name: 'Same every month' }));
    await fireEvent.press(q.getByRole('button', { name: 'Needs category' }));
    await waitFor(() => expect(searchCalls().at(-1)?.[1]).toMatchObject({ categoryStatus: 'undetermined', costBehavior: undefined }));
    expect(q.queryByRole('button', { name: /Category: any/ })).toBeNull();
    await fireEvent.press(q.getByRole('button', { name: 'Has category' }));
    await waitFor(() => expect(searchCalls().at(-1)?.[1]).toMatchObject({ categoryStatus: 'determined' }));
    await fireEvent.press(q.getByRole('radio', { name: 'Sales' }));
    await waitFor(() => expect(searchCalls().at(-1)?.[1]).toMatchObject({ type: 'sales', categoryStatus: undefined }));
  });

  it('explains available funds from the Records heading', async () => {
    const queries = await renderScreen();
    await fireEvent.press(queries.getByRole('button', { name: 'What are available funds?' }));
    expect(await queries.findByText(/money you set aside for your business/i)).toBeTruthy();
    await fireEvent.press(queries.getByRole('button', { name: 'Close Available funds' }));
    expect(queries.queryByText(/money you set aside for your business/i)).toBeNull();
  });

  it('keeps the paged funds ledger available through the Funds filter', async () => {
    apiGet.mockImplementation(async (path: string, query: { page: number }) => path === '/records/funds'
      ? { items: [{ id: 1, amount: query.page * 500, date: '2026-12-17', createdAt: '2026-12-17T07:00:00Z' }],
        totalCount: 11, page: query.page, pageSize: 10 }
      : { items: [], totalCount: 0 });
    const q = await renderScreen();
    await fireEvent.press(q.getByRole('radio', { name: 'Funds' }));
    expect(await q.findByText('+₱500.00')).toBeTruthy();
    expect(apiGet).toHaveBeenCalledWith('/records/funds', { businessProfileId: fixtures.businessProfile.id, page: 1, pageSize: 10 });
    await fireEvent.press(q.getByRole('button', { name: 'Go to page 2' }));
    expect(await q.findByText('+₱1,000.00')).toBeTruthy();
    await fireEvent.press(q.getByRole('radio', { name: 'Sales' }));
    expect(q.queryByText('+₱1,000.00')).toBeNull();
  });

  it('adds funds from an empty ledger with no category, validating cents and reusing the same request after an error', async () => {
    const item = { id: 1, amount: 800.25, date: '2026-12-17', createdAt: '2026-12-17T07:00:00Z' };
    apiGet.mockImplementation(async (path: string) => path === '/records/funds'
      ? { items: [item], totalCount: 1, page: 1, pageSize: 10 }
      : { items: [], total: 0, nextCursor: null });
    apiPost.mockRejectedValueOnce(new Error('Try again')).mockResolvedValueOnce(item);
    const q = await render(
      <ThemeProvider initialMode="light">
        <RecordsScreen navigation={navigation} route={{ params: { addFunds: true } }} />
      </ThemeProvider>,
    );
    expect(q.getByText(/money you set aside for your business/)).toBeTruthy();
    expect(q.queryByText('Category')).toBeNull();
    const input = q.getByLabelText('Amount (₱)');
    for (const invalid of ['0', '-1', '200.123', '10000000000']) {
      await fireEvent.changeText(input, invalid);
      await fireEvent.press(q.getByRole('button', { name: 'Save funds' }));
    }
    expect(apiPost).not.toHaveBeenCalled();
    await fireEvent.changeText(input, '800.25');
    await fireEvent.press(q.getByRole('button', { name: 'Save funds' }));
    await q.findByText('Try again');
    await fireEvent.press(q.getByRole('button', { name: 'Save funds' }));
    await waitFor(() => expect(apiPost).toHaveBeenCalledTimes(2));
    expect(apiPost.mock.calls[0]).toEqual(['/records/funds', {
      businessProfileId: fixtures.businessProfile.id, amount: 800.25,
      clientRequestId: expect.stringMatching(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i),
    }]);
    expect(apiPost.mock.calls[1]).toEqual(apiPost.mock.calls[0]);
    expect(await q.findByText('+₱800.25')).toBeTruthy();
    expect(q.queryByText("No sales or expenses yet")).toBeNull();
    await fireEvent.press(q.getByRole('radio', { name: 'Sales' }));
    expect(q.queryByText('+₱800.25')).toBeNull();
  });

  it('consumes the quick menu command once and blocks repeated saves while the first is pending', async () => {
    const q = await render(
      <ThemeProvider initialMode="light">
        <RecordsScreen navigation={navigation} route={{ params: { addFunds: true } }} />
      </ThemeProvider>,
    );
    expect(setParams).toHaveBeenCalledWith({ addFunds: undefined });
    expect(setParentParams).toHaveBeenCalledWith({ screen: undefined, params: undefined });
    apiPost.mockImplementationOnce(() => new Promise(() => {}));
    await fireEvent.changeText(await q.findByLabelText('Amount (₱)'), '1,000.00');
    const submit = q.getByRole('button', { name: 'Save funds' });
    await fireEvent.press(submit);
    await fireEvent.press(submit);
    await waitFor(() => expect(apiPost).toHaveBeenCalledTimes(1));
    expect(apiPost).toHaveBeenCalledWith('/records/funds', expect.objectContaining({ amount: 1000 }));
  });

  it('replaces the current filters with the batch selected in History', async () => {
    const queries = await renderScreen();
    await queries.findByText('Shop rent');
    await fireEvent.press(queries.getByRole('radio', { name: 'Sales' }));
    await fireEvent.changeText(queries.getByLabelText('Search descriptions'), 'rent');
    await waitFor(() => expect(searchCalls().at(-1)?.[1]).toEqual(expect.objectContaining({ type: 'sales', keyword: 'rent' })));
    await queries.rerender(
      <ThemeProvider initialMode="light">
        <RecordsScreen navigation={navigation} route={{ params: { importBatchId: 7 } }} />
      </ThemeProvider>,
    );

    await waitFor(() => expect(searchCalls().at(-1)?.[1]).toEqual(expect.objectContaining({ type: 'all', source: 'CSV_UPLOAD', importBatchId: 7, keyword: undefined })));
    expect(queries.getByRole('button', { name: 'Remove filter: One import' })).toBeTruthy();
    expect(queries.queryByText('How it was added')).toBeNull();
  });

  it('reaches an older import page and filters records by the chosen older batch', async () => {
    apiGet.mockImplementation(async (path: string, query?: { cursor?: string }) => {
      if (path === '/records/csv-imports/batches') return query?.cursor
        ? { items: [{ id: 5, title: 'Newer inventory' }, { id: 4, title: 'Older stock count' }], nextCursor: null }
        : { items: [{ id: 5, title: 'Newer inventory' }], nextCursor: 'older-imports' };
      if (path === '/records/search') return { items: [record(1, 'Shop rent')], nextCursor: null };
      if (path === '/records/flagged/count') return { expenses: 0, sales: 0, total: 0 };
      throw new Error(`Unexpected path ${path}`);
    });
    const queries = await renderScreen();
    await queries.findByText('Shop rent');
    await fireEvent.press(queries.getByRole('button', { name: 'Filters' }));
    await fireEvent.press(queries.getByRole('button', { name: 'CSV file' }));
    await queries.findByRole('button', { name: 'Newer inventory' });
    await fireEvent.press(queries.getByRole('button', { name: 'Older imports…' }));
    await queries.findByRole('button', { name: 'Older stock count' });
    expect(queries.getAllByRole('button', { name: 'Newer inventory' })).toHaveLength(1);
    expect(apiGet).toHaveBeenCalledWith('/records/csv-imports/batches', expect.objectContaining({ businessProfileId: fixtures.businessProfile.id, pageSize: 50, cursor: 'older-imports' }));
    await fireEvent.press(queries.getByRole('button', { name: 'Older stock count' }));
    await waitFor(() => expect(searchCalls().at(-1)?.[1]).toEqual(expect.objectContaining({ importBatchId: 4, source: 'CSV_UPLOAD' })));
    await fireEvent.press(queries.getByRole('button', { name: 'Show results' }));
    expect(queries.getByRole('button', { name: 'Remove filter: Older stock count' })).toBeTruthy();
  });

  it('retains loaded imports after an older page fails and retries the same cursor', async () => {
    let olderAttempts = 0;
    apiGet.mockImplementation(async (path: string, query?: { cursor?: string }) => {
      if (path === '/records/csv-imports/batches') {
        if (!query?.cursor) return { items: [{ id: 5, title: 'Loaded import' }], nextCursor: 'older-imports' };
        olderAttempts += 1;
        if (olderAttempts === 1) throw new Error('Older imports unavailable');
        return { items: [{ id: 4, title: 'Recovered older import' }], nextCursor: null };
      }
      if (path === '/records/search') return { items: [record(1, 'Shop rent')], nextCursor: null };
      if (path === '/records/flagged/count') return { expenses: 0, sales: 0, total: 0 };
      throw new Error(`Unexpected path ${path}`);
    });
    const queries = await renderScreen();
    await queries.findByText('Shop rent');
    await fireEvent.press(queries.getByRole('button', { name: 'Filters' }));
    await fireEvent.press(queries.getByRole('button', { name: 'CSV file' }));
    await queries.findByRole('button', { name: 'Loaded import' });
    await fireEvent.press(queries.getByRole('button', { name: 'Older imports…' }));
    await queries.findByText('Older imports unavailable');
    expect(queries.getByRole('button', { name: 'Loaded import' })).toBeTruthy();
    await fireEvent.press(queries.getByRole('button', { name: 'Retry imports' }));
    await queries.findByRole('button', { name: 'Recovered older import' });
    expect(apiGet.mock.calls.filter(([path, query]) => path === '/records/csv-imports/batches' && query?.cursor).map(([, query]) => query.cursor)).toEqual(['older-imports', 'older-imports']);
    expect(queries.queryByText('Older imports unavailable')).toBeNull();
  });

  it('keeps the filters in a sheet behind one button, with nothing filtered at first', async () => {
    const queries = await renderScreen();
    expect(await queries.findByText('Shop rent')).toBeTruthy();
    expect(queries.getByRole('button', { name: 'Filters' })).toBeTruthy();
    expect(queries.queryByText('How it was added')).toBeNull();
    expect(queries.queryByText('Clear all')).toBeNull();
  });

  it('shows the category cost type and clears the expense-only filter when switching to Sales', async () => {
    const queries = await renderScreen();
    // The fixture category carries no cost type, as before the conversion ran.
    expect(await queries.findByText(/Stock · Undetermined/)).toBeTruthy();
    await fireEvent.press(queries.getByRole('button', { name: 'Filters' }));
    expect(queries.queryByRole('button', { name: 'Not set' })).toBeNull();
    await fireEvent.press(queries.getByRole('button', { name: 'Undetermined' }));
    await waitFor(() => expect(searchCalls().at(-1)?.[1]).toMatchObject({ costBehavior: 'UNCLASSIFIED' }));
    await fireEvent.press(queries.getByRole('button', { name: 'Same every month' }));
    await waitFor(() => expect(searchCalls().at(-1)?.[1]).toEqual(expect.objectContaining({ costBehavior: 'FIXED' })));
    expect(queries.getByRole('button', { name: 'Remove filter: Cost type: Same every month' })).toBeTruthy();
    await fireEvent.press(queries.getByRole('radio', { name: 'Sales' }));
    await waitFor(() => expect(searchCalls().at(-1)?.[1]).toEqual(expect.objectContaining({ type: 'sales', costBehavior: undefined })));
    expect(queries.queryByRole('button', { name: 'Remove filter: Cost type: Same every month' })).toBeNull();
  });

  it('applies a source chosen in the sheet, shows it as a removable chip, and removes it', async () => {
    const queries = await renderScreen();
    await queries.findByText('Shop rent');
    await fireEvent.press(queries.getByRole('button', { name: 'Filters' }));
    expect(queries.getByText('How it was added')).toBeTruthy();
    await fireEvent.press(queries.getByRole('button', { name: 'Receipt' }));
    await waitFor(() => expect(searchCalls().at(-1)?.[1]).toEqual(expect.objectContaining({ source: 'RECEIPT_SCAN' })));
    await fireEvent.press(queries.getByRole('button', { name: 'Show results' }));

    expect(await queries.findByRole('button', { name: 'Filters, 1 on' })).toBeTruthy();
    await fireEvent.press(queries.getByRole('button', { name: 'Remove filter: Receipt' }));
    // The unfiltered page is already cached, so the list returns without a new request.
    expect(await queries.findByRole('button', { name: 'Filters' })).toBeTruthy();
    expect(queries.queryByRole('button', { name: 'Remove filter: Receipt' })).toBeNull();
  });

  it('picks a category from a searchable list inside the sheet', async () => {
    const queries = await renderScreen();
    await queries.findByText('Shop rent');
    await fireEvent.press(queries.getByRole('button', { name: 'Filters' }));
    await fireEvent.press(queries.getByRole('button', { name: /^Category: any/ }));
    const target = fixtures.categories[1]!;
    await fireEvent.changeText(queries.getByLabelText('Search categories'), target.name.slice(0, 4));
    await fireEvent.press(queries.getByRole('button', { name: target.name }));
    await waitFor(() => expect(searchCalls().at(-1)?.[1]).toEqual(expect.objectContaining({ categoryId: target.id })));
    expect(queries.getByRole('button', { name: `Category: ${target.name}. Change` })).toBeTruthy();
  });

  it('says so when the category search matches nothing', async () => {
    const queries = await renderScreen();
    await queries.findByText('Shop rent');
    await fireEvent.press(queries.getByRole('button', { name: 'Filters' }));
    await fireEvent.press(queries.getByRole('button', { name: /^Category: any/ }));
    expect(queries.queryByText(/No categories match/)).toBeNull();
    await fireEvent.changeText(queries.getByLabelText('Search categories'), 'zzzz');
    expect(queries.getByText('No categories match "zzzz".')).toBeTruthy();
    expect(queries.getByRole('button', { name: 'Any category' })).toBeTruthy();
  });

  it('switches record type with the small chips', async () => {
    const queries = await renderScreen();
    await queries.findByText('Shop rent');
    await fireEvent.press(queries.getByRole('radio', { name: 'Sales' }));
    await waitFor(() => expect(searchCalls().at(-1)?.[1]).toEqual(expect.objectContaining({ type: 'sales' })));
  });
});

describe('Records empty states', () => {
  beforeEach(() => {
    apiGet.mockImplementation(async (path: string) => {
      if (path === '/records/search') return { items: [], nextCursor: null };
      if (path === '/records/flagged/count') return { expenses: 0, sales: 0, total: 0 };
      if (path.includes('import')) return [];
      throw new Error(`Unexpected path ${path}`);
    });
  });

  it('shows the first-record state only when nothing narrows the list', async () => {
    const queries = await renderScreen();
    expect(await queries.findByText("No sales or expenses yet")).toBeTruthy();
    expect(queries.getByRole('button', { name: 'Add your first expense' })).toBeTruthy();
    expect(queries.queryByText('No records match these filters')).toBeNull();
  });

  it('says the type filter matched nothing, and Clear filters returns to every record', async () => {
    const queries = await renderScreen();
    await queries.findByText("No sales or expenses yet");
    await fireEvent.press(queries.getByRole('radio', { name: 'Sales' }));
    expect(await queries.findByText('No records match these filters')).toBeTruthy();
    expect(queries.queryByText("No sales or expenses yet")).toBeNull();
    await fireEvent.press(queries.getByRole('button', { name: 'Clear filters' }));
    // The unfiltered query is served from the cache, so the reset is read off the controls rather than a new request.
    await waitFor(() => expect(queries.getByRole('radio', { name: 'All' }).props.accessibilityState).toEqual(expect.objectContaining({ checked: true })));
    expect(await queries.findByText("No sales or expenses yet")).toBeTruthy();
  });

  it('says a sheet filter matched nothing, and Clear filters removes it and the search', async () => {
    const queries = await renderScreen();
    await queries.findByText("No sales or expenses yet");
    await fireEvent.changeText(queries.getByLabelText('Search descriptions'), 'rent');
    await fireEvent.press(queries.getByRole('button', { name: 'Filters' }));
    await fireEvent.press(queries.getByRole('button', { name: 'Receipt' }));
    await fireEvent.press(queries.getByRole('button', { name: 'Show results' }));
    expect(await queries.findByText('No records match these filters')).toBeTruthy();
    await fireEvent.press(queries.getByRole('button', { name: 'Clear filters' }));
    await waitFor(() => expect(queries.queryByRole('button', { name: 'Remove filter: Receipt' })).toBeNull());
    expect(queries.getByRole('button', { name: 'Filters' })).toBeTruthy();
    expect(queries.getByLabelText('Search descriptions').props.value).toBe('');
    expect(await queries.findByText("No sales or expenses yet")).toBeTruthy();
  });

  it('says a search alone matched nothing and offers Clear search', async () => {
    const queries = await renderScreen();
    await queries.findByText("No sales or expenses yet");
    await fireEvent.changeText(queries.getByLabelText('Search descriptions'), 'zzzz');
    expect(await queries.findByText('No records match that search')).toBeTruthy();
    expect(queries.queryByRole('button', { name: 'Clear filters' })).toBeNull();
    await fireEvent.press(queries.getByRole('button', { name: 'Clear search' }));
    expect(queries.getByLabelText('Search descriptions').props.value).toBe('');
    expect(await queries.findByText("No sales or expenses yet")).toBeTruthy();
  });
});
