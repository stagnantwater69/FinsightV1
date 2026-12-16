import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react-native';
import { businessProfile } from './support/fixtures';
import { testScreen } from './support/screen';

const get = vi.fn();
const post = vi.fn();
const navigate = vi.fn();
const popTo = vi.fn();
const navigation = { navigate, popTo };
let selected = businessProfile;

vi.mock('@react-navigation/native', () => ({
  useFocusEffect: (effect: () => void | (() => void)) => React.useEffect(effect, [effect]),
}));
vi.mock('@react-native-community/datetimepicker', () => ({ default: () => null }));
vi.mock('../../src/lib/api', () => ({ api: { get, post }, errorMessage: (error: Error) => error.message }));
vi.mock('../../src/context/BusinessProfileContext', () => ({ useBusinessProfiles: () => ({ selected }) }));

const { ImportHistoryScreen } = await import('../../src/screens/records/ImportHistoryScreen');
const { ThemeProvider } = await import('../../src/context/ThemeContext');
const { beginServerStateSession, clearServerStateCache } = await import('../../src/lib/serverStateCache');
const Screen = testScreen(ImportHistoryScreen);
const view = () => <ThemeProvider initialMode="light"><Screen navigation={navigation} /></ThemeProvider>;

const receipt = {
  id: 6,
  businessProfileId: businessProfile.id,
  processingStatus: 'Complete',
  confirmationStatus: 'Confirmed',
  createdAt: '2026-05-28T11:00:00.000Z',
  extractedDate: '2026-05-27',
  extractedVendor: 'Fresh Bakery',
  extractedAmount: 450,
  recordId: 19,
};
const csvBatch = { id: 7, title: 'Morning sales', uploadDate: '2026-05-28T11:00:00.000Z', status: 'Completed', processingStatus: 'COMPLETE' };

beforeEach(() => {
  get.mockReset();
  post.mockReset();
  navigate.mockReset();
  popTo.mockReset();
  selected = businessProfile;
  clearServerStateCache();
  beginServerStateSession(7);
});

afterEach(async () => {
  await cleanup();
  clearServerStateCache();
});

describe('Import history', () => {
  it('pages through funds independently and clears the list when the active profile changes', async () => {
    get.mockImplementation(async (path: string, query: { page: number }) => path === '/records/funds'
      ? { items: [{ id: 1, amount: query.page * 500, date: '2026-12-17', createdAt: '2026-12-17T07:00:00Z' }],
        totalCount: 11, page: query.page, pageSize: 10 }
      : { items: [], totalCount: 0 });
    const q = await render(view());
    await fireEvent.press(q.getByLabelText('Import history, Funds'));
    expect(await q.findByText('+₱500.00')).toBeTruthy();
    expect(get).toHaveBeenCalledWith('/records/funds', { businessProfileId: businessProfile.id, page: 1, pageSize: 10 });
    await fireEvent.press(q.getByRole('button', { name: 'Go to page 2' }));
    expect(await q.findByText('+₱1,000.00')).toBeTruthy();
    selected = { ...businessProfile, id: 911 };
    await q.rerender(view());
    expect(q.queryByText('+₱1,000.00')).toBeNull();
  });
  it('loads finished and unfinished receipts and opens the linked expense source', async () => {
    get.mockResolvedValue({
      items: [receipt, { ...receipt, id: 8, extractedVendor: 'Older scan', extractedAmount: null, confirmationStatus: 'Pending', recordId: null }],
      nextCursor: null,
      totalCount: 2,
    });

    const queries = await render(view());
    const linked = await queries.findByRole('button', { name: /Fresh Bakery.*Confirmed.*450\.00.*View receipt record/ });
    expect(queries.getByText('₱450.00')).toBeTruthy();
    expect(get).toHaveBeenCalledWith('/records/receipts', { businessProfileId: businessProfile.id, status: 'all', offset: 0, take: 10 });
    await fireEvent.press(linked);
    expect(navigate).toHaveBeenCalledWith('RecordSourceDetails', { businessProfileId: businessProfile.id, recordType: 'expense', recordId: 19 });

    await queries.findByText('Older scan');
    expect(queries.getByText(/Ready to review/)).toBeTruthy();
    // A scan ready to review offers its next step instead of a dead row.
    await fireEvent.press(queries.getByRole('button', { name: 'Review scan Older scan' }));
    expect(navigate).toHaveBeenCalledWith('ScanReceipt', { resumeScan: expect.objectContaining({ id: 8 }) });
    expect(queries.queryByRole('button', { name: 'Go to page 1' })).toBeNull();
  });

  it('opens a batch filter and refreshes its status after undo', async () => {
    let status = csvBatch.status;
    get.mockImplementation(async (path: string) => {
      if (path === '/records/receipts') return { items: [], nextCursor: null, totalCount: 0 };
      if (path === '/records/csv-imports/batches/7/undo') return { records: 3, editedRecords: 0 };
      return { items: [
        { ...csvBatch, status, sourceRecord: status === 'Undone' ? null : { id: 23, type: 'sales' } },
        { ...csvBatch, id: 8, title: 'Queued import', status: 'Needs Review', processingStatus: 'PENDING' },
        { ...csvBatch, id: 9, title: 'Failed import', status: 'Needs Review', processingStatus: 'FAILED' },
      ], nextCursor: null, totalCount: 3 };
    });
    post.mockImplementation(async () => {
      status = 'Undone';
      return { deleted: 3, kept: 0, status };
    });

    const queries = await render(view());
    await queries.findByText('No receipt scans yet');
    await fireEvent.press(queries.getByRole('button', { name: 'Import history, CSV imports' }));
    await fireEvent.press(await queries.findByRole('button', { name: /Morning sales.*Completed.*View records/ }));
    expect(popTo).toHaveBeenCalledWith('RecordsList', { importBatchId: 7 });
    expect(get).toHaveBeenCalledWith('/records/csv-imports/batches', { businessProfileId: businessProfile.id, offset: 0, pageSize: 10 });
    await fireEvent.press(queries.getByRole('button', { name: 'View import source for Morning sales' }));
    expect(navigate).toHaveBeenCalledWith('RecordSourceDetails', { businessProfileId: businessProfile.id, recordType: 'sales', recordId: 23 });
    expect(queries.queryByRole('button', { name: 'Go to page 1' })).toBeNull();
    expect(queries.getByRole('button', { name: /Queued import.*Queued.*View records/ })).toBeTruthy();
    expect(queries.getByRole('button', { name: /Failed import.*Failed.*View records/ })).toBeTruthy();
    expect(queries.queryByRole('button', { name: /Undo import Queued import/ })).toBeNull();
    expect(queries.queryByRole('button', { name: /Undo import Failed import/ })).toBeNull();

    await fireEvent.press(queries.getByRole('button', { name: 'Undo import Morning sales' }));
    await fireEvent.press(await queries.findByRole('button', { name: 'Undo import' }));
    expect(post).toHaveBeenCalledWith('/records/csv-imports/batches/7/undo', { includeEdited: false }, { cacheScope: { businessProfileId: businessProfile.id } });
    await queries.findByRole('button', { name: /Morning sales.*Undone.*View records/ });
    expect(queries.getByText('Removed 3 records.')).toBeTruthy();
    expect(queries.queryByRole('button', { name: 'Undo import Morning sales' })).toBeNull();
    expect(queries.queryByRole('button', { name: 'View import source for Morning sales' })).toBeNull();
  });

  it('uses numbered paging for receipts and shows it at exactly ten CSV batches', async () => {
    const receipts = Array.from({ length: 11 }, (_, index) => ({ ...receipt, id: index + 1, extractedVendor: `Receipt ${index + 1}` }));
    const batches = Array.from({ length: 10 }, (_, index) => ({ ...csvBatch, id: index + 1, title: `Import ${index + 1}` }));
    get.mockImplementation(async (path: string, { offset }: { offset: number }) => ({
      items: path === '/records/receipts' ? receipts.slice(offset, offset + 10) : batches.slice(offset, offset + 10),
      nextCursor: null,
      totalCount: path === '/records/receipts' ? receipts.length : batches.length,
    }));

    const queries = await render(view());
    await queries.findByText('Receipt 1');
    await fireEvent.press(queries.getByRole('button', { name: 'Go to page 2' }));
    await queries.findByText('Receipt 11');
    expect(queries.queryByText('Receipt 1')).toBeNull();
    expect(get).toHaveBeenCalledWith('/records/receipts', { businessProfileId: businessProfile.id, status: 'all', offset: 10, take: 10 });
    await fireEvent.press(queries.getByRole('button', { name: 'First page' }));
    await queries.findByText('Receipt 1');

    await fireEvent.press(queries.getByRole('button', { name: 'Import history, CSV imports' }));
    await queries.findByText('Import 1');
    expect(queries.getByRole('button', { name: 'Go to page 1' })).toBeTruthy();
    expect(queries.queryByRole('button', { name: 'Go to page 2' })).toBeNull();
  });

  it('stays on the selected CSV page after partial undo and opens its new source record', async () => {
    const batches = Array.from({ length: 10 }, (_, index) => ({ ...csvBatch, id: index + 8, title: `Other import ${index + 1}` }));
    let batch = { ...csvBatch, sourceRecord: { id: 10, type: 'expense' } };
    get.mockImplementation(async (path: string, query?: { offset: number }) => {
      if (path === '/records/receipts') return { items: [], nextCursor: null, totalCount: 0 };
      if (path === '/records/csv-imports/batches/7/undo') return { records: 3, editedRecords: 1 };
      return { items: query?.offset ? [batch] : batches, nextCursor: null, totalCount: 11 };
    });
    post.mockImplementation(async () => {
      batch = { ...batch, status: 'Partly undone', sourceRecord: { id: 11, type: 'sales' } };
      return { deleted: 2, kept: 1, status: batch.status };
    });

    const queries = await render(view());
    await fireEvent.press(queries.getByRole('button', { name: 'Import history, CSV imports' }));
    await fireEvent.press(await queries.findByRole('button', { name: 'Last page' }));
    await queries.findByText('Morning sales');
    expect(get).toHaveBeenCalledWith('/records/csv-imports/batches', { businessProfileId: businessProfile.id, offset: 10, pageSize: 10 });

    await fireEvent.press(queries.getByRole('button', { name: 'Undo import Morning sales' }));
    await fireEvent.press(await queries.findByRole('button', { name: 'Undo import' }));
    await queries.findByRole('button', { name: /Morning sales.*Partly undone.*View records/ });
    expect(queries.queryByText('Other import 1')).toBeNull();
    await fireEvent.press(queries.getByRole('button', { name: 'View import source for Morning sales' }));
    expect(navigate).toHaveBeenCalledWith('RecordSourceDetails', { businessProfileId: businessProfile.id, recordType: 'sales', recordId: 11 });
  });

  it('keeps receipt rows scoped when the active business changes', async () => {
    const newId = businessProfile.id + 1;
    get.mockImplementation(async (_path: string, query: { businessProfileId: number }) => ({
      items: query.businessProfileId === businessProfile.id ? [receipt] : [receipt, { ...receipt, id: 10, businessProfileId: newId, extractedVendor: 'New business receipt' }],
      nextCursor: null,
      totalCount: 1,
    }));

    const queries = await render(view());
    await queries.findByText('Fresh Bakery');
    selected = { ...businessProfile, id: newId };
    await queries.rerender(view());
    await waitFor(() => expect(queries.queryByText('Fresh Bakery')).toBeNull());
    await queries.findByText('New business receipt');
    expect(queries.queryByText('Fresh Bakery')).toBeNull();
  });
});
