import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render } from '@testing-library/react-native';
import { ThemeProvider } from '../../src/context/ThemeContext';
import type { RecurringSchedule } from '../../src/lib/types';

const insight = vi.hoisted(() => ({
  state: { data: null as unknown, rawError: null as unknown, load: vi.fn() },
  queries: [] as unknown[],
}));
vi.mock('../../src/lib/useInsight', () => ({
  useInsight: (_path: string, query: unknown) => { insight.queries.push(query); return insight.state; },
}));
vi.mock('../../src/components/charts', () => ({ CashflowChart: () => null }));

import { CashFlowCard } from '../../src/components/CashFlowCard';

const rent = {
  id: 1, label: 'Rent', expectedAmount: 20000, intervalDays: 30, isActive: true,
  nextDueDate: new Date(Date.now() + 5 * 86_400_000).toISOString(), dueState: 'UPCOMING',
  sourcePatternId: null, categoryName: 'Rent',
} as unknown as RecurringSchedule;

async function renderCard(schedules: RecurringSchedule[] | null, onOpenCalendar = vi.fn()) {
  return render(
    <ThemeProvider initialMode="light">
      <CashFlowCard businessProfileId={7} schedules={schedules} onOpenCalendar={onOpenCalendar} />
    </ThemeProvider>,
  );
}

describe('CashFlowCard', () => {
  it('asks for balances and says what was kept, what is on hand and what is due', async () => {
    insight.state = { ...insight.state, rawError: null, data: { granularity: 'monthly', points: [
      { date: '2026-11', sales: 10000, expenses: 6000, balance: 14000 },
      { date: '2026-12', sales: 10000, expenses: 6000, balance: 18000 },
    ] } };
    const onOpenCalendar = vi.fn();
    const q = await renderCard([rent], onOpenCalendar);
    expect(insight.queries.at(-1)).toEqual({ businessProfileId: 7, granularity: 'monthly', withBalance: 'true' });
    expect(q.getByText(/You kept ₱8,000\.00, 40% of what came in\./)).toBeTruthy();
    expect(q.getByText('₱18,000.00')).toBeTruthy();
    expect(q.getByText(/Up ₱4,000\.00 since November 2026/)).toBeTruthy();
    expect(q.getByText(/1 payment in the next 30 days/)).toBeTruthy();
    expect(q.getByText(/more than your cash on hand/)).toBeTruthy();
    expect(q.queryByText(/lasts about/)).toBeNull();
    fireEvent.press(q.getByRole('link', { name: 'Open the payment calendar' }));
    expect(onOpenCalendar).toHaveBeenCalled();
  });

  it('says how long cash lasts when more goes out than comes in', async () => {
    insight.state = { ...insight.state, rawError: null, data: { granularity: 'daily', points: [
      { date: '2026-12-01', sales: 0, expenses: 350, balance: 1000 },
      { date: '2026-12-02', sales: 0, expenses: 350, balance: 650 },
    ] } };
    const q = await renderCard([]);
    expect(q.getByText(/no sales were recorded and ₱700\.00 went out\./)).toBeTruthy();
    expect(q.getByText('1 day')).toBeTruthy();
    expect(q.getByText('No scheduled payments in the next 30 days.')).toBeTruthy();
  });

  it('offers a reload when cash flow fails', async () => {
    insight.state = { ...insight.state, data: null, rawError: new Error('offline') };
    const q = await renderCard(null);
    fireEvent.press(q.getByRole('button', { name: 'Reload cash flow' }));
    expect(insight.state.load).toHaveBeenCalled();
  });
});
