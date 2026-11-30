import React from 'react';
import { render } from '@testing-library/react-native';
import { describe, expect, it, vi } from 'vitest';
import { ThemeProvider } from '../../src/context/ThemeContext';
import { MoneyFlowPanel, TodayGoalSummary } from '../../src/components/HomeVisuals';
import { chartRecovery } from './support/chartFixtures';

const mount = (node: React.ReactNode) => render(<ThemeProvider initialMode="light">{node}</ThemeProvider>);

describe("Home: today's sales goal", () => {
  it('does not say "reached" for today when nothing is sold, while the month row keeps its 107%', async () => {
    const recovery = { ...chartRecovery, todaysTarget: 2480, todaysSales: 0, todaysGap: -2480, monthCoveragePercent: 107, remainingOperatingDays: 1, status: 'covered' as const };
    const q = await mount(<TodayGoalSummary recovery={recovery} statusLabel="Target reached" tone="good" basisNote={null} onOpenRecovery={vi.fn()} />);
    expect(q.getByText('No sales yet')).toBeTruthy();
    expect(q.queryByText('Reached')).toBeNull();
    // The month keeps its own status, as a word beside its percentage.
    expect(q.getByText('107%')).toBeTruthy();
    expect(q.getByText('Target reached')).toBeTruthy();
    expect(q.getByText('1 day left')).toBeTruthy();
  });

  it('says "Reached" once today covers the target', async () => {
    const recovery = { ...chartRecovery, todaysTarget: 100, todaysSales: 120, todaysGap: 20 };
    const q = await mount(<TodayGoalSummary recovery={recovery} statusLabel="Behind" tone="critical" basisNote={null} onOpenRecovery={vi.fn()} />);
    expect(q.getByText('Reached')).toBeTruthy();
    expect(q.getByText('Behind')).toBeTruthy();
    expect(q.getByText('3 days left')).toBeTruthy();
  });
});

describe('Home: money flow changes', () => {
  const nothingBefore = { percent: null, amount: 5000, against: 'Oct 1–31', upIsBad: false };
  it('shows no "New" pill and no "Changes vs" line when the earlier period is empty', async () => {
    const q = await mount(<MoneyFlowPanel sales={5000} expenses={2000} funds={9000} periodPhrase="in November" provenance={null} salesDelta={nothingBefore} expensesDelta={{ ...nothingBefore, amount: 2000, upIsBad: true }} netDelta={{ ...nothingBefore, amount: 3000 }} against="Oct 1–31" />);
    expect(q.queryByText('New')).toBeNull();
    expect(q.queryByText(/Changes vs/)).toBeNull();
    expect(q.getByText('in November')).toBeTruthy();
  });

  it('keeps the pill and the line for a real change', async () => {
    const q = await mount(<MoneyFlowPanel sales={5000} expenses={2000} funds={9000} periodPhrase="in November" provenance={null} salesDelta={{ ...nothingBefore, percent: 25, amount: 1000 }} expensesDelta={null} netDelta={null} against="Oct 1–31" />);
    expect(q.getByText('▲ 25%')).toBeTruthy();
    expect(q.getByText('Changes vs Oct 1–31')).toBeTruthy();
  });
});
