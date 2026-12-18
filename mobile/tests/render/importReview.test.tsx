import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react-native';
import { businessProfile } from './support/fixtures';
import { testScreen } from './support/screen';

/** History → review on mobile: a reason and a fix per row, and Delete only after a confirmed duplicate. */
const get = vi.fn();
const post = vi.fn();
const navigate = vi.fn();
const popTo = vi.fn();
const setOptions = vi.fn();
const navigation = { navigate, popTo, setOptions };

vi.mock('@react-navigation/native', () => ({
  useFocusEffect: (effect: () => void | (() => void)) => React.useEffect(effect, [effect]),
}));
vi.mock('@react-native-community/datetimepicker', () => ({ default: () => null }));
vi.mock('../../src/lib/api', () => ({ api: { get, post }, errorMessage: (error: Error) => error.message }));
vi.mock('../../src/context/BusinessProfileContext', () => ({ useBusinessProfiles: () => ({ selected: businessProfile }) }));

const { HistoryScreen } = await import('../../src/screens/records/HistoryScreen');
const { ImportReviewScreen } = await import('../../src/screens/records/ImportReviewScreen');
const { ThemeProvider } = await import('../../src/context/ThemeContext');
const { beginServerStateSession, clearServerStateCache } = await import('../../src/lib/serverStateCache');
const { confirmationKey, setConfirmed } = await import('../../src/lib/confirmedDuplicates');
const History = testScreen(HistoryScreen);
const Review = testScreen(ImportReviewScreen);

function record(over: Record<string, unknown>) {
  return {
    id: 1, type: 'expense', businessProfileId: businessProfile.id, date: '2026-05-27', description: 'Rice', vendor: null, amount: 100,
    source: 'CSV_UPLOAD', reviewStatus: 'Needs Review', duplicateStatus: 'Not a Duplicate', duplicateOfRecordId: null,
    largeExpenseFlag: false, createdAt: '2026-05-27T00:00:00.000Z', ...over,
  };
}
const original = record({ id: 10, source: 'MANUAL_ENTRY' });
const copy = record({ id: 11, duplicateStatus: 'Flagged', duplicateOfRecordId: 10 });
const batch = {
  id: 7, title: 'Morning sales', uploadDate: '2026-05-28T11:00:00.000Z', status: 'Needs Review', processingStatus: 'COMPLETE', sourceRecord: null,
  review: { summary: '1 possible duplicate and 1 invalid date', possibleDuplicates: 1, largeExpenses: 0, skippedRows: 1, duplicateImport: null },
};
const review = {
  batch: { id: 7, title: 'Morning sales', uploadDate: '2026-05-28', status: 'Needs Review', processingStatus: 'COMPLETE' },
  possibleDuplicates: [{ record: copy, match: original }],
  possibleDuplicateCount: 1,
  largeExpenses: [],
  largeExpenseCount: 0,
  skippedRows: [{ row: 4, reason: 'Invalid date: "soon"', cells: { date: 'soon', description: 'Oil', amount: '200', vendor: '', category: '' } }],
  skippedRowsTruncated: false,
  sourceAvailable: true,
  duplicateImport: null,
};

beforeEach(() => {
  get.mockReset();
  post.mockReset();
  navigate.mockReset();
  setConfirmed(confirmationKey(businessProfile.id, 'csv', 7), undefined);
  clearServerStateCache();
  beginServerStateSession(7);
  get.mockImplementation(async (path: string) => {
    if (path === '/records/receipts') return { items: [], nextCursor: null, totalCount: 0 };
    if (path === '/records/csv-imports/batches/7/review') return review;
    return { items: [batch], nextCursor: null, totalCount: 1 };
  });
  post.mockImplementation(async (_path: string, body: { expenseIds?: number[] }) => ({ resolved: body.expenseIds?.length ?? 0, duplicate: false }));
});

afterEach(async () => {
  await cleanup();
  clearServerStateCache();
});

describe('Import history review', () => {
  it('shows why an import needs review and opens its review, with no delete yet', async () => {
    const queries = await render(<ThemeProvider initialMode="light"><History navigation={navigation} route={{ params: { businessProfileId: businessProfile.id, initialTab: 'receipts' } }} /></ThemeProvider>);
    await queries.findByText('No receipt scans yet');
    await fireEvent.press(queries.getByRole('tab', { name: 'CSV imports' }));
    expect(await queries.findByText(/1 possible duplicate and 1 invalid date/)).toBeTruthy();
    expect(queries.queryByRole('button', { name: /Delete duplicate/ })).toBeNull();

    await fireEvent.press(queries.getByRole('button', { name: 'Review issues Morning sales' }));
    expect(navigate).toHaveBeenCalledWith('ImportReview', {
      businessProfileId: businessProfile.id, kind: 'csv', id: 7, title: 'Morning sales', summary: '1 possible duplicate and 1 invalid date',
    });
  });

  it('offers Delete only after Confirm duplicate, and deletes only the flagged copy', async () => {
    const route = { params: { businessProfileId: businessProfile.id, kind: 'csv', id: 7, title: 'Morning sales', summary: null } };
    const queries = await render(<ThemeProvider initialMode="light"><Review navigation={navigation} route={route} /></ThemeProvider>);
    await queries.findByText('Possible duplicates');
    expect(queries.getByText('Row 4')).toBeTruthy();
    expect(queries.queryByRole('button', { name: 'Delete duplicate' })).toBeNull();

    await fireEvent.press(queries.getByRole('button', { name: 'Confirm duplicate' }));
    await fireEvent.press(await queries.findByRole('button', { name: 'Delete duplicate' }));
    const buttons = await queries.findAllByRole('button', { name: 'Delete duplicate' });
    await fireEvent.press(buttons.at(-1)!);
    await waitFor(() => expect(post).toHaveBeenCalledWith('/records/duplicates/resolve', {
      businessProfileId: businessProfile.id, action: 'discard', expenseIds: [11], salesIds: [],
    }, { cacheScope: { businessProfileId: businessProfile.id } }));
  });

  it('retries a skipped row with the correction', async () => {
    const route = { params: { businessProfileId: businessProfile.id, kind: 'csv', id: 7, title: 'Morning sales', summary: null } };
    const queries = await render(<ThemeProvider initialMode="light"><Review navigation={navigation} route={route} /></ThemeProvider>);
    await queries.findByText('Row 4');
    await fireEvent.changeText(queries.getByLabelText('Date'), '2026-05-26');
    await fireEvent.press(queries.getByRole('button', { name: 'Import row' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/records/csv-imports/batches/7/skipped-rows/4/retry', {
      businessProfileId: businessProfile.id, date: '2026-05-26', description: 'Oil', amount: '200', vendor: '', category: '',
    }, { cacheScope: { businessProfileId: businessProfile.id } }));
  });
});
