import { testScreen } from './support/screen';
import React from 'react';
import { Alert } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react-native';
import type { RecordWithCost } from '../../src/lib/recordUpdate';
import type { BusinessProfile, RecordItem } from '../../src/lib/types';
import { ThemeProvider } from '../../src/context/ThemeContext';
import * as fixtures from './support/fixtures';

/*
 * Edit record as a form: per-field messages, locked inputs while the PATCH is
 * in flight, Save pinned in the footer, the native header title, and no
 * discard prompt raised by the business-mismatch reset.
 */

const apiPatch = vi.fn();
const goBack = vi.fn();
const dispatch = vi.fn();
const setOptions = vi.fn();
const preventRemove = vi.fn();
let selected: BusinessProfile;
const refresh = vi.fn();

vi.mock('@react-navigation/native', () => ({
  usePreventRemove: (...args: unknown[]) => preventRemove(...args),
  useFocusEffect: (effect: () => void | (() => void)) => React.useEffect(effect, [effect]),
}));
vi.mock('../../src/context/BusinessProfileContext', () => ({
  useBusinessProfiles: () => ({ selected, categories: fixtures.categories, refresh, refreshCategories: refresh }),
}));
vi.mock('../../src/context/AuthContext', () => ({ useAuth: () => ({ profile: { id: 17 } }) }));
vi.mock('../../src/lib/api', () => ({
  api: {
    get: vi.fn().mockResolvedValue({ origin: null }),
    post: vi.fn(),
    patch: (...args: unknown[]) => apiPatch(...args),
    delete: vi.fn(),
  },
  ApiError: class ApiError extends Error {},
  errorMessage: (error: unknown) => error instanceof Error ? error.message : 'Request failed.',
  getFieldErrors: (error: { fieldErrors?: Record<string, string> } | null) => error?.fieldErrors ?? {},
}));
vi.mock('../../src/lib/flash', () => ({ setFlash: vi.fn() }));
vi.mock('@react-native-community/datetimepicker', () => ({ default: () => null }));
// The native picker is out of reach here; the stand-in reports whether the screen disabled it and
// lets a test pick a date. Everything else, including the real formatDateLabel, is the module's own.
vi.mock('../../src/components/DateField', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { TextInput } = await import('react-native');
  return {
    ...actual,
    DateField: ({ label, value, disabled, onChange }: { label: string; value: string; disabled?: boolean; onChange: (iso: string) => void }) =>
      React.createElement(TextInput, { accessibilityLabel: label, value, editable: !disabled, onChangeText: onChange }),
  };
});
const DateFieldModule = await vi.importActual<Record<string, unknown>>('../../src/components/DateField');
const { businessToday } = await import('../../src/lib/businessDate');

const { EditRecordScreen: TypedEditRecordScreen } = await import('../../src/screens/records/EditRecordScreen');
const EditRecordScreen = testScreen(TypedEditRecordScreen);

const expense = {
  id: 8, type: 'expense', businessProfileId: 1, date: '2026-10-01', categoryId: 10,
  description: 'Synthetic stock run', vendor: 'Synthetic supplier', amount: 500, source: 'Manual',
  duplicateStatus: 'Not a Duplicate', reviewStatus: 'Reviewed',
} as RecordItem;
const navigation = { goBack, dispatch, setOptions };
const tree = (record: RecordItem = expense) =>
  <ThemeProvider initialMode="light"><EditRecordScreen navigation={navigation} route={{ params: { record } }} /></ThemeProvider>;

async function openEdit(record: RecordWithCost = expense) {
  const screen = await render(tree(record));
  await waitFor(() => expect(screen.getByLabelText('Amount (PHP)').props.value).toBe(record.amount.toFixed(2)));
  return screen;
}

function guardEnabled() {
  return (preventRemove.mock.lastCall as [boolean])[0];
}

/** Runs the latest captured usePreventRemove callback, as a back gesture would. */
async function tryToLeave(action: object) {
  const onRemove = (preventRemove.mock.lastCall as [boolean, (event: { data: { action: object } }) => void])[1];
  await act(async () => { onRemove({ data: { action } }); });
}

type Node = { type: unknown; parent: Node | null };
function insideScrollView(node: Node): boolean {
  for (let current = node.parent; current; current = current.parent) {
    const type = current.type as string | { displayName?: string; name?: string };
    const name = typeof type === 'string' ? type : type?.displayName ?? type?.name ?? '';
    if (/ScrollView/.test(name)) return true;
  }
  return false;
}

beforeEach(() => {
  selected = { ...fixtures.businessProfile, id: 1 };
  apiPatch.mockReset().mockResolvedValue({});
  goBack.mockReset(); dispatch.mockReset(); setOptions.mockReset(); preventRemove.mockReset();
  refresh.mockReset().mockResolvedValue(undefined);
  (SecureStore as unknown as { __reset: () => void }).__reset();
});
afterEach(async () => { await cleanup(); vi.restoreAllMocks(); });

describe('Edit record form', () => {
  it('changes the saved cost type for just this expense and guards unsaved changes', async () => {
    const screen = await openEdit({ ...expense, costBehaviorSnapshot: 'FIXED' });
    expect(screen.getByRole('button', { name: 'Fixed', selected: true })).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Variable' }));
    expect(guardEnabled()).toBe(true);
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    expect(apiPatch).toHaveBeenCalledWith('/records/expenses/8',
      expect.objectContaining({ categoryId: 10, costBehaviorSnapshot: 'VARIABLE' }), expect.anything());
  });

  it.each([['FIXED', 'Undetermined', 'UNCLASSIFIED'], ['UNCLASSIFIED', 'Fixed', 'FIXED']] as const)(
    'can change a saved %s expense to %s', async (from, label, to) => {
      const screen = await openEdit({ ...expense, costBehaviorSnapshot: from });
      await fireEvent.press(screen.getByRole('button', { name: label }));
      await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
      expect(apiPatch.mock.calls[0]?.[1]).toMatchObject({ categoryId: 10, costBehaviorSnapshot: to });
    },
  );

  it('drops the cost correction when changing the category', async () => {
    const screen = await openEdit({ ...expense, costBehaviorSnapshot: 'VARIABLE' });
    await fireEvent.press(screen.getByRole('button', { name: 'Fixed' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Stock, category' }));
    await fireEvent.press(screen.getByText('Utilities'));
    expect(screen.queryByText('Cost type')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    expect(apiPatch.mock.calls[0]?.[1]).toMatchObject({ categoryId: 11 });
    expect(apiPatch.mock.calls[0]?.[1]).not.toHaveProperty('costBehaviorSnapshot');
  });

  it('sets the native header title per record type instead of an in-card heading', async () => {
    const screen = await openEdit();
    expect(setOptions).toHaveBeenCalledWith({ title: 'Edit expense' });
    expect(screen.queryByText('Edit expense')).toBeNull();
    await cleanup();
    setOptions.mockReset();
    const sale = { ...expense, id: 9, type: 'sales', categoryId: undefined, vendor: undefined } as RecordItem;
    const sales = await openEdit(sale);
    expect(setOptions).toHaveBeenCalledWith({ title: 'Edit sale' });
    expect(sales.queryByText('Edit sales')).toBeNull();
  });

  it('keeps Save in the pinned footer, outside the scrolling form', async () => {
    const screen = await openEdit();
    expect(insideScrollView(screen.getByLabelText('Description') as unknown as Node)).toBe(true);
    expect(insideScrollView(screen.getByRole('button', { name: 'Save changes' }) as unknown as Node)).toBe(false);
  });

  it('shows each local validation message on its own field, not as a general note', async () => {
    const screen = await openEdit();
    await fireEvent.changeText(screen.getByLabelText('Amount (PHP)'), '1.234');
    await fireEvent.changeText(screen.getByLabelText('Description'), '   ');
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    expect(screen.getByLabelText('Amount (PHP), Use up to 2 decimal places, like 1250.50.')).toBeTruthy();
    expect(screen.getByLabelText('Description, Give this record a description.')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(apiPatch).not.toHaveBeenCalled();
    // Typing into the field clears its message.
    await fireEvent.changeText(screen.getByLabelText(/^Amount \(PHP\)/), '12.50');
    expect(screen.getByLabelText('Amount (PHP)')).toBeTruthy();
  });

  it('refuses an amount above the stored maximum before sending', async () => {
    const screen = await openEdit();
    await fireEvent.changeText(screen.getByLabelText('Amount (PHP)'), '10000000000');
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    expect(screen.getByLabelText('Amount (PHP), Enter an amount of 9,999,999,999.99 or less.')).toBeTruthy();
    expect(apiPatch).not.toHaveBeenCalled();
  });

  it('locks every input, the category and the date while the save is in flight', async () => {
    let finish!: (value: unknown) => void;
    apiPatch.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const screen = await openEdit();
    await fireEvent.changeText(screen.getByLabelText('Amount (PHP)'), '650');
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(apiPatch).toHaveBeenCalledTimes(1));
    expect(screen.getByLabelText('Amount (PHP)').props.editable).toBe(false);
    expect(screen.getByLabelText('Description').props.editable).toBe(false);
    expect(screen.getByLabelText('Vendor (optional)').props.editable).toBe(false);
    expect(screen.getByLabelText('Date').props.editable).toBe(false);
    expect(screen.getByRole('button', { name: 'Stock, category' })).toBeDisabled();
    await act(async () => { finish({}); });
    await waitFor(() => expect(goBack).toHaveBeenCalledTimes(1));
  });

  it('blocks leaving mid-save without offering a discard, then leaves once saved', async () => {
    let finish!: (value: unknown) => void;
    apiPatch.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const alert = vi.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    const screen = await openEdit();
    await fireEvent.changeText(screen.getByLabelText('Amount (PHP)'), '650');
    // Pressed without awaiting the handler's promise, so the test reaches the back attempt while the PATCH is pending.
    type Fiber = { return?: Fiber; memoizedProps?: { onPress?: () => unknown } };
    let fiber = (screen.getByRole('button', { name: 'Save changes' }) as unknown as { unstable_fiber: Fiber }).unstable_fiber;
    while (!fiber.memoizedProps?.onPress && fiber.return) fiber = fiber.return;
    await act(async () => { void fiber.memoizedProps!.onPress!(); });
    await waitFor(() => expect(apiPatch).toHaveBeenCalledTimes(1));
    // A dirty-only guard would ask "Discard changes?" here; a busy guard swallows the attempt.
    expect(guardEnabled()).toBe(true);
    const back = { type: 'GO_BACK' };
    await tryToLeave(back);
    expect(alert).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
    await act(async () => { finish({}); });
    await waitFor(() => expect(goBack).toHaveBeenCalledTimes(1));
    await tryToLeave(back);
    expect(alert).not.toHaveBeenCalled();
    expect(dispatch).toHaveBeenCalledWith(back);
  });

  it("captions the record's own date with the shared formatter, and keeps it while the date is edited", async () => {
    const formatDateLabel = DateFieldModule.formatDateLabel as (iso: string, referenceDay: string) => string;
    expect(formatDateLabel, 'DateField exports formatDateLabel').toBeTypeOf('function');
    const referenceDay = businessToday(selected.timezone);
    const original = formatDateLabel(expense.date.slice(0, 10), referenceDay);
    // 2026-10-01 is neither today nor yesterday, so the formatter must have changed the raw ISO text.
    expect(original).not.toBe(expense.date.slice(0, 10));
    const screen = await openEdit();
    const endsWith = (tail: string) => new RegExp(`· ${tail.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
    const caption = () => screen.getByText(endsWith(original));
    expect(caption()).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText('Date'), '2026-11-15');
    expect(screen.getByLabelText('Date').props.value).toBe('2026-11-15');
    expect(caption()).toBeTruthy();
    expect(screen.queryByText(endsWith(formatDateLabel('2026-11-15', referenceDay)))).toBeNull();
  });

  it('puts a server rejection of a rendered field on that field and hides the general note', async () => {
    apiPatch.mockRejectedValueOnce(Object.assign(new Error('Validation failed'), {
      status: 400, fieldErrors: { amount: 'Amount must have at most 2 decimal places' },
    }));
    const screen = await openEdit();
    await fireEvent.changeText(screen.getByLabelText('Amount (PHP)'), '650');
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(screen.getByLabelText('Amount (PHP), Amount must have at most 2 decimal places')).toBeTruthy());
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByLabelText(/^Amount \(PHP\)/).props.value).toBe('650');
  });

  it('keeps the general note when the server names a field the form does not show', async () => {
    apiPatch.mockRejectedValueOnce(Object.assign(new Error('Validation failed'), {
      status: 400, fieldErrors: { amount: 'Amount is invalid', date: 'Date is invalid' },
    }));
    const screen = await openEdit();
    await fireEvent.changeText(screen.getByLabelText('Amount (PHP)'), '650');
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
    expect(screen.getByLabelText('Amount (PHP), Amount is invalid')).toBeTruthy();
  });

  it('does not raise a discard prompt when the business no longer matches', async () => {
    const screen = await openEdit();
    expect(guardEnabled()).toBe(false);
    selected = { ...fixtures.businessProfile, id: 2 };
    await screen.rerender(tree());
    await act(async () => { await Promise.resolve(); });
    expect(screen.getByText('Record unavailable')).toBeTruthy();
    expect(guardEnabled()).toBe(false);
  });
});
