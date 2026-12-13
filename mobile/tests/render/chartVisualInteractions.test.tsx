import React from 'react';
import { StyleSheet } from 'react-native';
import { fireEvent, render } from '@testing-library/react-native';
import { describe, expect, it, vi } from 'vitest';
import { ThemeProvider } from '../../src/context/ThemeContext';
import { CategoryBars, DailySpending, SpendingComparison } from '../../src/components/ExpenseVisuals';
import { MoneyFlowPanel, SpendingSplitCard } from '../../src/components/HomeVisuals';
import { ExpenseGlance, ExpenseSummaryCard } from '../../src/components/ExpenseSummary';
import { expenseSummaryFigures, expenseSummaryPoints } from '../../src/lib/expenseSummary';
import { LIGHT_HERO } from '../../src/theme/hero';
import { chartReadout, hoverChart, queryChartReadout, tapChart } from './support/chartInteractions';
import { chartCategories, chartDays, chartTrends } from './support/chartFixtures';
const mount = (node: React.ReactNode) => render(<ThemeProvider initialMode="classic">{node}</ThemeProvider>);
const summary = expenseSummaryFigures({ totals: { current: 1001, previous: 801 }, categoryTrends: chartTrends, dailyTotals: chartDays }, 2000.5);

describe('Expense chart exploration', () => {
  it('selects comparison rows and preserves exact earlier/current periods', async () => {
    const q = await mount(<SpendingComparison total={1001} previousTotal={801.25} period="October 2026" comparedWith="September 2026" />);
    await fireEvent.press(q.getByRole('button', { name: 'September 2026, ₱801.25' }));
    expect(chartReadout(q, 'Spending comparison').props.accessibilityLabel).toContain('September 2026');
    expect(chartReadout(q, 'Spending comparison').props.accessibilityLabel).toContain('₱801.25');
  });
  it('selects donut values without triggering category drilldown, which remains available', async () => {
    const open = vi.fn();
    const q = await mount(<CategoryBars trends={chartTrends} total={1001} previousTotal={801} comparedWith="September" onOpen={open} />);
    await tapChart(q, 'Category distribution', 18, 36, 112, 112);
    expect(chartReadout(q, 'Category distribution').props.accessibilityLabel).toContain('Rent');
    expect(open).not.toHaveBeenCalled();
    await fireEvent.press(q.getByRole('button', { name: 'All 2 categories' }));
    await tapChart(q, 'Stock comparison');
    expect(chartReadout(q, 'Category comparison').props.accessibilityLabel).toContain('₱750.25');
    expect(chartReadout(q, 'Category comparison').props.accessibilityLabel).toContain('₱500.75');
    await fireEvent.press(q.getAllByRole('button', { name: /Stock,.*View these records/ })[0]!);
    expect(open).toHaveBeenCalledWith(10);
  });
  it('retains the original selected day after hover and preserves it when changing daily/running mode', async () => {
    const q = await mount(<DailySpending days={chartDays} />);
    const plot = q.getByRole('button', { name: /^Daily spending chart/ });
    await fireEvent(plot, 'layout', { nativeEvent: { layout: { width: 300, height: 120 } } });
    await fireEvent(plot, 'hoverIn', { nativeEvent: { locationX: 125, locationY: 60 } });
    expect(q.getByText(/Oct 2.*Daily spending/)).toBeTruthy();
    await fireEvent(plot, 'hoverOut');
    expect(q.getByText(/Oct 3.*Daily spending/)).toBeTruthy();
    await fireEvent.press(q.getByRole('button', { name: 'Running total' }));
    expect(q.getByText(/Oct 3.*Running total/)).toBeTruthy();
    expect(q.getByText('₱650.75')).toBeTruthy();
  });
  it('does not select an unpainted category arc when the overview total includes other spending', async () => {
    const q = await mount(<CategoryBars trends={[{ ...chartTrends[0]!, current: 300 }]} total={1000} previousTotal={500.75} comparedWith="September" onOpen={vi.fn()} />);
    await tapChart(q, 'Category distribution', 84, 28, 112, 112);
    expect(chartReadout(q, 'Category distribution').props.accessibilityLabel).toContain('Stock');
    await fireEvent.press(q.getByRole('button', { name: 'Clear Category distribution value' }));
    await hoverChart(q, 'Category distribution', 20, 76);
    expect(queryChartReadout(q, 'Category distribution')).toBeNull();
  });
  it('explores the glance funds ring with named figures', async () => {
    const q = await mount(<><ExpenseGlance summary={summary} availableFunds={2000.5} fundsLoading={false} /><ExpenseSummaryCard summary={summary} points={expenseSummaryPoints(summary, { periodText: 'in October', comparedWith: 'September', allTime: false, flaggedCount: 0, unusualCount: 0 })} flaggedCount={0} unusualCount={0} questions={[]} onAsk={vi.fn()} /></>);
    // The Expense tab prints these figures as text, so it offers no separate Explore link.
    expect(q.queryByRole('button', { name: /^Explore / })).toBeNull();
    await tapChart(q, 'Share of recorded funds');
    expect(chartReadout(q, 'Spending at a glance').props.accessibilityLabel).toContain('Recorded available funds: ₱2,000.50');
  });
  it('does not present unavailable funds as zero', async () => {
    const missing = expenseSummaryFigures({ totals: { current: 1001, previous: 801 }, categoryTrends: chartTrends, dailyTotals: [] }, null);
    const q = await mount(<ExpenseGlance summary={missing} availableFunds={null} fundsLoading />);
    // With no funds figure there is no ring to tap; the tile says why instead of showing zero.
    expect(q.queryByLabelText('Share of recorded funds plot', { includeHiddenElements: true })).toBeNull();
    expect(q.getAllByText('Loading funds…').length).toBeGreaterThan(0);
    expect(q.queryByText(/₱0\.00/)).toBeNull();
  });
});

describe('Home chart exploration', () => {
  it('does not announce a loss for a sub-centavo cancellation residue', async () => {
    const q = await mount(<MoneyFlowPanel sales={0.3} expenses={0.1 + 0.2} funds={1000} periodPhrase="in October" provenance={null} salesDelta={null} expensesDelta={null} netDelta={null} against={null} />);
    expect(q.getByLabelText('Net cash flow in October ₱0.00')).toBeTruthy();
    expect(q.getByText('+₱0.00')).toBeTruthy();
    expect(StyleSheet.flatten(q.getByText('+₱0.00').props.style).color).toBe(LIGHT_HERO.goodInk);
    expect(q.queryByLabelText(/Net cash flow.*minus/)).toBeNull();
  });

  it('keeps a one-centavo loss negative in text, colour and accessibility', async () => {
    const q = await mount(<MoneyFlowPanel sales={100} expenses={100.01} funds={1000} periodPhrase="in October" provenance={null} salesDelta={null} expensesDelta={null} netDelta={null} against={null} />);
    expect(q.getByLabelText('Net cash flow in October minus ₱0.01')).toBeTruthy();
    expect(StyleSheet.flatten(q.getByText('−₱0.01').props.style).color).toBe(LIGHT_HERO.badInk);
  });

  it('explores both money-flow marks with exact cents and keeps provenance disclosure', async () => {
    const q = await mount(<MoneyFlowPanel sales={1000.25} expenses={250.75} funds={2000.50} periodPhrase="in October" provenance="Opening funds plus sales, less expenses" salesDelta={null} expensesDelta={null} netDelta={null} against={null} />);
    await fireEvent.press(q.getByRole('button', { name: /^Money in values,/ }));
    expect(chartReadout(q, 'Money flow').props.accessibilityLabel).toContain('Recorded sales: ₱1,000.25');
    await fireEvent(q.getByRole('button', { name: /^Money out values,/ }), 'hoverIn');
    expect(chartReadout(q, 'Money flow').props.accessibilityLabel).toContain('Recorded expenses: ₱250.75');
    await fireEvent(q.getByRole('button', { name: /^Money out values,/ }), 'hoverOut');
    expect(chartReadout(q, 'Money flow').props.accessibilityLabel).toContain('Recorded sales');
    await fireEvent.press(q.getByRole('button', { name: 'How available funds are worked out' }));
    expect(q.getByText('Opening funds plus sales, less expenses')).toBeTruthy();
  });
  it('maps spending segments by amount and retains navigation actions', async () => {
    const trends = vi.fn(); const flow = vi.fn();
    const q = await mount(<SpendingSplitCard rows={chartCategories} onTrends={trends} onMoneyFlow={flow} />);
    await tapChart(q, 'Spending split', 280);
    expect(chartReadout(q, 'Spending split').props.accessibilityLabel).toContain('Rent. Spending: ₱250.75');
    expect(chartReadout(q, 'Spending split').props.accessibilityLabel).toContain('25.0%');
    expect(trends).not.toHaveBeenCalled(); expect(flow).not.toHaveBeenCalled();
  });
});
