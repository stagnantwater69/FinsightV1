import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react-native';
import { ThemeProvider } from '../../src/context/ThemeContext';
import type { BusinessProfile, ChatAction, ChatAnswerMetadata, RecordItem } from '../../src/lib/types';
import * as fixtures from './support/fixtures';
import { chatMetadata, deferred } from './support/chatFixtures';

const apiGet = vi.fn();
const apiPatch = vi.fn();
const apiPost = vi.fn();
const navigate = vi.fn();
const onRate = vi.fn();
const onLeave = vi.fn();
let selected: BusinessProfile | null = fixtures.businessProfile;

vi.mock('../../src/lib/api', () => ({
  api: {
    get: (...args: unknown[]) => apiGet(...args),
    patch: (...args: unknown[]) => apiPatch(...args),
    post: (...args: unknown[]) => apiPost(...args),
  },
}));
vi.mock('@react-navigation/native', () => ({ useNavigation: () => ({ navigate }) }));
vi.mock('../../src/context/BusinessProfileContext', () => ({ useBusinessProfiles: () => ({ selected }) }));
const { ChatReplyExtras, ChatMarkdown, ReplyActions } = await import('../../src/components/ChatReply');

const reviewAction: ChatAction = {
  kind: 'review-finding', findingId: 51, label: 'Mark expected', status: 'DISMISSED', feedback: 'EXPECTED_TRANSACTION',
};
const record = { id: 41, type: 'expense', businessProfileId: 1, amount: 6800.25, date: '2026-10-12' } as RecordItem;
function tree(metadata: ChatAnswerMetadata = chatMetadata, latest = true, feedback: 'up' | 'down' | null = null) {
  return <ThemeProvider initialMode="light"><ChatReplyExtras metadata={metadata} latest={latest}
    scopeKey={`${selected?.id ?? 'none'}:17`} onLeave={onLeave} /><ReplyActions text="Answer" feedback={feedback} onRate={onRate} /></ThemeProvider>;
}

function pressHandler(node: ReturnType<Awaited<ReturnType<typeof render>>['getByRole']>): () => void {
  type Fiber = { return?: Fiber; memoizedProps?: { onPress?: () => void } };
  let fiber = (node as unknown as { unstable_fiber: Fiber }).unstable_fiber;
  while (!fiber.memoizedProps?.onPress && fiber.return) fiber = fiber.return;
  expect(fiber.memoizedProps?.onPress).toBeTypeOf('function');
  return fiber.memoizedProps!.onPress!;
}

beforeEach(() => {
  selected = fixtures.businessProfile;
  for (const spy of [apiGet, apiPatch, apiPost, navigate, onRate, onLeave]) spy.mockReset();
  apiGet.mockResolvedValue(record);
  apiPatch.mockResolvedValue(undefined);
  apiPost.mockResolvedValue(undefined);
});
afterEach(async () => { await cleanup(); vi.restoreAllMocks(); });

describe('chat reply record references and actions', () => {
  it('expands server-provided records with exact decimal amounts and dates without fetching', async () => {
    const queries = await render(tree());
    const records = queries.getByRole('button', { name: 'Based on 2 records · October 2026', expanded: false });
    expect(queries.queryByRole('link', { name: /^Open record Weekly stock/ })).toBeNull();
    expect(apiGet).not.toHaveBeenCalled();
    await fireEvent.press(records);
    expect(queries.getByRole('button', { name: 'Based on 2 records · October 2026', expanded: true })).toBeTruthy();
    const stock = queries.getByRole('link', { name: /^Open record Weekly stock/ });
    const sales = queries.getByRole('link', { name: /^Open record Counter sales/ });
    expect(stock.props.accessibilityLabel).toBe('Open record Weekly stock, PHP 6,800.25, Oct 12, 2026');
    expect(sales.props.accessibilityLabel).toBe('Open record Counter sales, PHP 5,400.75, Oct 5, 2026');
    expect(queries.getByText(/PHP 6,800\.25/)).toBeTruthy();
    expect(queries.getByText(/PHP 5,400\.75/)).toBeTruthy();
    expect(apiGet).not.toHaveBeenCalled();
    await fireEvent.press(queries.getByRole('button', { name: 'Based on 2 records · October 2026' }));
    expect(queries.queryByRole('link', { name: /^Open record Weekly stock/ })).toBeNull();
  });

  it('shows How Fin got this behind a toggle, only when the answer carries steps', async () => {
    const trace = ['Period: March 2026, named in your question.', 'Checked the peso amounts and percentages in the answer against your records and your question.'];
    const queries = await render(tree({ ...chatMetadata, trace }));
    const toggle = queries.getByRole('button', { name: 'How Fin got this', expanded: false });
    expect(queries.queryByText(`1. ${trace[0]}`)).toBeNull();
    await fireEvent.press(toggle);
    expect(queries.getByText(`1. ${trace[0]}`)).toBeTruthy();
    expect(queries.getByText(`2. ${trace[1]}`)).toBeTruthy();
    await cleanup();
    const plain = await render(tree());
    expect(plain.queryByRole('button', { name: 'How Fin got this' })).toBeNull();
  });

  it('loads record details through the owner endpoint before leaving and navigating', async () => {
    const pending = deferred<RecordItem>();
    apiGet.mockReturnValueOnce(pending.promise);
    const queries = await render(tree());
    await fireEvent.press(queries.getByRole('button', { name: 'Based on 2 records · October 2026' }));
    await fireEvent.press(queries.getByRole('link', { name: /^Open record Weekly stock/ }));
    expect(apiGet.mock.calls[0]?.[0]).toBe('/records/expenses/41');
    expect(onLeave).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    await act(async () => { pending.resolve(record); await pending.promise; });
    await waitFor(() => expect(navigate).toHaveBeenCalledExactlyOnceWith('Records', { initial: false, screen: 'EditRecord', params: { record } }));
    expect(onLeave).toHaveBeenCalledTimes(1);
  });

  it('opens page metadata using only the fixed route map, and leaves follow-ups to the composer row', async () => {
    const queries = await render(tree());
    expect(queries.queryByText(chatMetadata.followUps[0]!)).toBeNull();
    expect(apiGet).not.toHaveBeenCalled();
    expect(apiPatch).not.toHaveBeenCalled();
    await fireEvent.press(queries.getByRole('link', { name: /Open Expense Insights/ }));
    expect(onLeave).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledExactlyOnceWith('Insights', { initial: false, screen: 'ExpenseBehavior' });
  });

  it('withholds actions from old replies while keeping their evidence and feedback', async () => {
    const queries = await render(tree({ ...chatMetadata, actions: [reviewAction] }, false));
    expect(queries.queryByRole('button', { name: 'Mark expected' })).toBeNull();
    expect(queries.getByRole('button', { name: 'Based on 2 records · October 2026' })).toBeTruthy();
    await fireEvent.press(queries.getByRole('button', { name: 'Not helpful' }));
    expect(onRate).toHaveBeenCalledExactlyOnceWith('down');
    expect(apiPatch).not.toHaveBeenCalled();
    await queries.rerender(tree(chatMetadata, false, 'down'));
    await fireEvent.press(queries.getByRole('button', { name: 'Not helpful', selected: true }));
    expect(onRate).toHaveBeenLastCalledWith(null);
  });

  it('serializes same-frame review presses and submits only the server action fields', async () => {
    const pending = deferred<void>();
    apiPatch.mockReturnValueOnce(pending.promise);
    const queries = await render(tree({ ...chatMetadata, actions: [reviewAction] }));
    expect(apiPatch).not.toHaveBeenCalled();
    const run = pressHandler(queries.getByRole('button', { name: 'Mark expected' }));
    await act(async () => { run(); run(); });
    expect(apiPatch).toHaveBeenCalledTimes(1);
    expect(apiPatch.mock.calls[0]?.slice(0, 2)).toEqual(['/insights/findings/51/review', {
      status: 'DISMISSED', feedback: 'EXPECTED_TRANSACTION',
    }]);
    await act(async () => { pending.resolve(); await pending.promise; });
    expect(await queries.findByText(/Saved: Mark expected/)).toBeTruthy();
    expect(navigate).not.toHaveBeenCalled();
  });

  it.each([
    ['expense', 'AddExpense', { description: 'rice', vendor: '', categoryId: null, amount: 500 }],
    ['sales', 'AddSales', { description: 'rice', amount: 500 }],
  ] as const)('opens the %s form filled in from a prefill action without saving anything', async (recordType, screen, prefill) => {
    const action: ChatAction = { kind: 'prefill-record', recordType, amount: 500, description: 'rice', label: 'Add this' };
    const queries = await render(tree({ ...chatMetadata, actions: [action] }));
    await fireEvent.press(queries.getByRole('button', { name: 'Add this' }));
    expect(onLeave).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledExactlyOnceWith('Records', { initial: false, screen, params: { prefill } });
    expect(apiPatch).not.toHaveBeenCalled();
    expect(apiPost).not.toHaveBeenCalled();
  });

  it('watches a suggested repeating payment for the selected business only when pressed', async () => {
    const action: ChatAction = { kind: 'watch-recurring-pattern', patternId: 9, label: 'Watch LPG refill' };
    const queries = await render(tree({ ...chatMetadata, actions: [action] }));
    expect(apiPost).not.toHaveBeenCalled();
    await fireEvent.press(queries.getByRole('button', { name: 'Watch LPG refill' }));
    expect(apiPost).toHaveBeenCalledExactlyOnceWith('/insights/recurring-patterns/9/confirm', undefined, {
      cacheScope: { businessProfileId: fixtures.businessProfile.id },
    });
    expect(await queries.findByText(/now on your Payment calendar/)).toBeTruthy();
  });

  it('ignores an action kind this build does not know', async () => {
    const action = { kind: 'something-new', label: 'Mystery' } as unknown as ChatAction;
    const queries = await render(tree({ ...chatMetadata, actions: [action] }));
    await fireEvent.press(queries.getByRole('button', { name: 'Mystery' }));
    expect(apiPatch).not.toHaveBeenCalled();
    expect(apiPost).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it.each(['success', 'failure'])('discards a late record %s after a business change', async (outcome) => {
    const pending = deferred<RecordItem>();
    apiGet.mockReturnValueOnce(pending.promise);
    const queries = await render(tree());
    await fireEvent.press(queries.getByRole('button', { name: 'Based on 2 records · October 2026' }));
    await fireEvent.press(queries.getByRole('link', { name: /^Open record Weekly stock/ }));
    selected = { ...fixtures.businessProfile, id: 2, name: 'Second business' };
    await queries.rerender(tree());
    await act(async () => {
      if (outcome === 'success') pending.resolve(record);
      else pending.reject(new Error('Expired owner result'));
      await pending.promise.catch(() => undefined);
    });
    expect(onLeave).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    expect(queries.queryByText(/couldn't be opened|Expired owner result/)).toBeNull();
  });

  it('drops an in-flight review completion when the answer is no longer latest', async () => {
    const pending = deferred<void>();
    apiPatch.mockReturnValueOnce(pending.promise);
    const metadata = { ...chatMetadata, actions: [reviewAction] };
    const queries = await render(tree(metadata));
    await fireEvent.press(queries.getByRole('button', { name: 'Mark expected' }));
    await queries.rerender(tree(metadata, false));
    await act(async () => { pending.resolve(); await pending.promise; });
    expect(queries.queryByText(/Saved: Mark expected/)).toBeNull();
    expect(queries.queryByRole('button', { name: 'Mark expected' })).toBeNull();
    expect(onLeave).not.toHaveBeenCalled();
  });

  it('allows a new-scope record fetch while preventing an old result from unlocking or opening it', async () => {
    const oldRequest = deferred<RecordItem>();
    const newRequest = deferred<RecordItem>();
    apiGet.mockReturnValueOnce(oldRequest.promise).mockReturnValueOnce(newRequest.promise);
    const queries = await render(tree());
    await fireEvent.press(queries.getByRole('button', { name: 'Based on 2 records · October 2026' }));
    await fireEvent.press(queries.getByRole('link', { name: /^Open record Weekly stock/ }));
    selected = { ...fixtures.businessProfile, id: 2, name: 'Second business' };
    const metadata: ChatAnswerMetadata = {
      ...chatMetadata,
      references: [{ ...chatMetadata.references[0]!, id: 43, label: 'Second business stock' }],
    };
    await queries.rerender(tree(metadata));
    await fireEvent.press(queries.getByRole('button', { name: 'Based on 1 record · October 2026' }));
    await fireEvent.press(queries.getByRole('link', { name: /^Open record Second business stock/ }));
    expect(apiGet.mock.calls.map(([path]) => path)).toEqual(['/records/expenses/41', '/records/expenses/43']);
    await act(async () => { oldRequest.resolve(record); await oldRequest.promise; });
    expect(queries.getByRole('link', { name: /^Open record Second business stock/, disabled: true, busy: true })).toBeTruthy();
    expect(navigate).not.toHaveBeenCalled();
    expect(onLeave).not.toHaveBeenCalled();
    const newRecord = { ...record, id: 43, businessProfileId: 2 };
    await act(async () => { newRequest.resolve(newRecord); await newRequest.promise; });
    expect(navigate).toHaveBeenCalledExactlyOnceWith('Records', { initial: false, screen: 'EditRecord', params: { record: newRecord } });
  });

  it('ignores malformed record, page and action identities without issuing requests', async () => {
    const metadata = {
      ...chatMetadata,
      references: [{ ...chatMetadata.references[0]!, id: 0 }],
      pages: [{ key: '__proto__', label: 'External location' }],
      actions: [{ ...reviewAction, findingId: Number.NaN }],
    } as unknown as ChatAnswerMetadata;
    const queries = await render(tree(metadata));
    const records = queries.queryByRole('button', { name: /^Based on/ });
    if (records) await fireEvent.press(records);
    for (const node of [
      queries.queryByRole('link', { name: /^Open record Weekly stock/ }),
      queries.queryByRole('link', { name: /External location/ }),
      queries.queryByRole('button', { name: 'Mark expected' }),
    ]) if (node) await fireEvent.press(node);
    expect(apiGet).not.toHaveBeenCalled();
    expect(apiPatch).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('renders markup-looking model text as text rather than a navigable link', async () => {
    const text = '<script>wrong()</script> [Pay here](https://example.invalid) **PHP 1,234.56**';
    const queries = await render(<ThemeProvider initialMode="light"><ChatMarkdown text={text} color="#1a2022" /></ThemeProvider>);
    expect(queries.getByText(/<script>wrong\(\)<\/script> \[Pay here\]\(https:\/\/example\.invalid\) PHP 1,234\.56/)).toBeTruthy();
    expect(queries.queryByRole('link')).toBeNull();
    expect(apiGet).not.toHaveBeenCalled();
  });

  it('sets the closing Worth checking paragraph apart from the explanation', async () => {
    const queries = await render(<ThemeProvider initialMode="light"><ChatMarkdown text={'Sales covered your expenses.\n\nWorth checking: the bills still to pay.'} color="#1a2022" /></ThemeProvider>);
    const sideLine = (pattern: RegExp) => {
      for (let node = queries.getByText(pattern).parent; node; node = node.parent) {
        if (node.props.style?.borderLeftWidth !== undefined) return node.props.style.borderLeftWidth;
      }
      return undefined;
    };
    expect(sideLine(/^Worth checking/)).toBe(2);
    expect(sideLine(/^Sales covered/)).toBeUndefined();
  });
});

describe('chat reply ranked table, basis and records button', () => {
  const ranked: ChatAnswerMetadata = {
    ...chatMetadata,
    references: [],
    period: '2025',
    actions: [{ kind: 'open-records', recordType: 'expense', dateFrom: '2025-03-01', dateTo: '2025-03-31', label: 'Open March 2025 expenses' }],
    table: {
      title: 'Expenses by month, 2025 (lowest to highest)',
      valueLabel: 'Expenses',
      rows: [
        { label: 'March 2025', amount: 300, count: 1 },
        { label: 'June 2025', amount: 2500, count: 1, note: 'In progress' },
      ],
      total: 2800,
    },
    basis: { expenseRecords: 2, salesRecords: 0, from: '2025-01-01', to: '2025-12-31' },
  };

  it('draws the server rows in order with exact figures, the total and the basis line', async () => {
    const queries = await render(tree(ranked));
    expect(queries.getByText('Expenses by month, 2025 (lowest to highest)')).toBeTruthy();
    const march = queries.getByText(/^March 2025/);
    const june = queries.getByText(/^June 2025/);
    expect(march).toBeTruthy();
    expect(june).toBeTruthy();
    expect(queries.getByText(/PHP 2,800\.00/)).toBeTruthy();
    expect(queries.getByText('Figures from 2 expense records, 2025-01-01 to 2025-12-31.')).toBeTruthy();
    expect(queries.queryByText('Based on records for 2025.')).toBeNull();
  });

  it('opens Records filtered to the named month', async () => {
    const queries = await render(tree(ranked));
    pressHandler(queries.getByRole('button', { name: 'Open March 2025 expenses' }))();
    expect(onLeave).toHaveBeenCalledOnce();
    expect(navigate).toHaveBeenCalledWith('Records', {
      initial: false,
      screen: 'RecordsList',
      params: { type: 'expense', dateFrom: '2025-03-01', dateTo: '2025-03-31' },
    });
  });

  it('ignores a records button with malformed dates', async () => {
    const bad: ChatAnswerMetadata = {
      ...ranked,
      actions: [{ kind: 'open-records', recordType: 'expense', dateFrom: 'yesterday', dateTo: '2025-03-31', label: 'Open bad' }],
    };
    const queries = await render(tree(bad));
    pressHandler(queries.getByRole('button', { name: 'Open bad' }))();
    expect(navigate).not.toHaveBeenCalled();
  });
});
