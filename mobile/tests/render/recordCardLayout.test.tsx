import React from 'react';
import { Dimensions } from 'react-native';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react-native';
import type { RecordItem } from '../../src/lib/types';
import { ThemeProvider } from '../../src/context/ThemeContext';
import { RecordCard } from '../../src/screens/records/RecordCard';

vi.mock('react-native-gesture-handler/ReanimatedSwipeable', () => ({ default: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock('../../src/context/BusinessProfileContext', () => ({ useBusinessProfiles: () => ({}) }));

const record = (source: RecordItem['source']): RecordItem => ({
  id: 3, type: 'expense', businessProfileId: 1, categoryId: 10, duplicateOfRecordId: null,
  date: '2026-11-02T00:00:00.000Z', description: 'Helper wages for the week', amount: 3600, source,
  reviewStatus: 'Reviewed', duplicateStatus: 'Not a Duplicate', largeExpenseFlag: false, createdAt: '2026-11-02T01:00:00.000Z',
});

const setWindow = (width: number, fontScale: number) =>
  act(() => { Dimensions.set({ window: { width, height: 800, scale: 2, fontScale }, screen: { width, height: 800, scale: 2, fontScale } }); });

const mount = (r: RecordItem) => render(<ThemeProvider initialMode="light"><RecordCard r={r} categoryName="Wages" onPress={vi.fn()} /></ThemeProvider>);

afterEach(async () => {
  await cleanup();
  await setWindow(430, 1);
});

describe('RecordCard subtitle and layout', () => {
  it('leaves "Manual Entry" off the row but keeps it in the spoken label', async () => {
    const q = await mount(record('MANUAL_ENTRY'));
    expect(q.getByText(/Expense · Wages/).props.children.flat().join('')).not.toContain('Manual Entry');
    expect(q.getByRole('button').props.accessibilityLabel).toContain('Manual Entry');
  });

  it('names a scanned source on the row', async () => {
    const q = await mount(record('RECEIPT_SCAN'));
    expect(q.getByText(/Receipt Scan/)).toBeTruthy();
  });

  it.each([[360, 1], [430, 1.3]])('stacks the amount under the title at width %i, font scale %s', async (width, fontScale) => {
    await setWindow(width, fontScale);
    const q = await mount(record('MANUAL_ENTRY'));
    const title = q.getByText('Helper wages for the week');
    // Stacked, the amount shares the title's column instead of sitting beside it.
    expect(q.getByText('₱3,600.00').parent?.parent).toBe(title.parent?.parent);
  });

  it('keeps the amount beside the title on a wide phone at normal text size', async () => {
    await setWindow(430, 1);
    const q = await mount(record('MANUAL_ENTRY'));
    expect(q.getByText('₱3,600.00').parent?.parent).not.toBe(q.getByText('Helper wages for the week').parent?.parent);
  });
});
