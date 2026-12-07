import React from 'react';
import { StyleSheet } from 'react-native';
import { fireEvent, render } from '@testing-library/react-native';
import { describe, expect, it, vi } from 'vitest';
import { ThemeProvider } from '../../src/context/ThemeContext';
import { CategoryBars, DailySpending, SpendingComparison } from '../../src/components/ExpenseVisuals';
import { MoneyFlowPanel, SpendingSplitCard, TodayGoalSummary } from '../../src/components/HomeVisuals';
import { CheckpointFlags, DailyTargetBreakdown, DayCalendar, ProgressBar, RecoveryCoachCard, TodayGoalCard } from '../../src/components/RecoveryVisuals';
import { RecoveryMeter } from '../../src/components/RecoveryMeter';
import { RecoveryPaceCard, RecoveryTodayCard, RecoveryTargetBreakdown } from '../../src/components/RecoveryPeriodCards';
import { ExpenseGlance, ExpenseSummaryCard } from '../../src/components/ExpenseSummary';
import { expenseSummaryFigures, expenseSummaryPoints } from '../../src/lib/expenseSummary';
import { LIGHT_HERO } from '../../src/theme/hero';
import { chartReadout, hoverChart, queryChartReadout, tapChart } from './support/chartInteractions';
import { chartCategories, chartCheckpoints, chartCoverage, chartDays, chartPeriod, chartRecovery, chartTrends } from './support/chartFixtures';
const mount = (node: React.ReactNode) => render(<ThemeProvider initialMode="classic">{node}</ThemeProvider>);
const summary = expenseSummaryFigures({ totals: { current: 1001, previous: 801 }, categoryTrends: chartTrends, dailyTotals: chartDays }, 2000.5);

describe('Expense chart exploration', () => {
  it('selects comparison rows and preserves exact earlier/current periods', async () => {
    const q = await mount(<SpendingComparison total={1001} previousTotal={801.25} period="October 2026" comparedWith="September 2026" />);
    await fireEvent.press(q.getByRole('button', { name: 'September 2026, PHP 801.25' }));
    expect(chartReadout(q, 'Spending comparison').props.accessibilityLabel).toContain('September 2026');
    expect(chartReadout(q, 'Spending comparison').props.accessibilityLabel).toContain('PHP 801.25');
  });
  it('selects donut values without triggering category drilldown, which remains available', async () => {
    const open = vi.fn();
    const q = await mount(<CategoryBars trends={chartTrends} total={1001} previousTotal={801} comparedWith="September" onOpen={open} />);
    await tapChart(q, 'Category distribution', 18, 36, 112, 112);
    expect(chartReadout(q, 'Category distribution').props.accessibilityLabel).toContain('Rent');
    expect(open).not.toHaveBeenCalled();
    await fireEvent.press(q.getByRole('button', { name: 'All 2 categories' }));
    await tapChart(q, 'Stock comparison');
    expect(chartReadout(q, 'Category comparison').props.accessibilityLabel).toContain('PHP 750.25');
    expect(chartReadout(q, 'Category comparison').props.accessibilityLabel).toContain('PHP 500.75');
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
    expect(q.getByText('PHP 650.75')).toBeTruthy();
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
    expect(chartReadout(q, 'Spending at a glance').props.accessibilityLabel).toContain('Recorded available funds: PHP 2,000.50');
  });
  it('does not present unavailable funds as zero', async () => {
    const missing = expenseSummaryFigures({ totals: { current: 1001, previous: 801 }, categoryTrends: chartTrends, dailyTotals: [] }, null);
    const q = await mount(<ExpenseGlance summary={missing} availableFunds={null} fundsLoading />);
    // With no funds figure there is no ring to tap; the tile says why instead of showing zero.
    expect(q.queryByLabelText('Share of recorded funds plot', { includeHiddenElements: true })).toBeNull();
    expect(q.getAllByText('Loading funds…').length).toBeGreaterThan(0);
    expect(q.queryByText(/PHP 0\.00/)).toBeNull();
  });
});

describe("Today's goal progress", () => {
  it.each([
    [2199.99, '<100', 99],
    [2199.9999999, '100', 100],
  ])('labels %s of PHP 2,200 as %s%%', async (todaysSales, text, now) => {
    const q = await mount(<TodayGoalCard data={{ ...chartRecovery, todaysTarget: 2200, todaysSales }} />);
    const bar = q.getByRole('progressbar', { name: `${text}% of today's target recorded` });
    expect(bar.props.accessibilityValue.now).toBe(now);
    expect(q.getByText(new RegExp(`sold · ${text}%$`))).toBeTruthy();
  });
});

describe('Near-100 coverage never reads as 100', () => {
  const nearPeriod = { ...chartPeriod, coveragePercent: 99.96 };
  const nearToday = { ...chartRecovery, todaysTarget: 2200, todaysSales: 2199.99, todaysGap: -0.01, todaysStatus: 'below' as const, monthCoveragePercent: 99.96 };
  it('Recovery hero', async () => {
    const q = await mount(<RecoveryCoachCard data={chartRecovery} period={nearPeriod} isCurrentMonth />);
    expect(q.getByText('<100% reached')).toBeTruthy();
    expect(q.getByRole('progressbar').props.accessibilityValue.now).toBe(99);
  });
  it('period pace card', async () => {
    const q = await mount(<RecoveryPaceCard period={nearPeriod} />);
    expect(q.getByText('<100% covered')).toBeTruthy();
    expect(q.getByRole('progressbar', { name: "<100% of this period's target covered" }).props.accessibilityValue.now).toBe(99);
  });
  it.each([
    [2199.99, '<100', 99],
    // Sub-centavo residue: the card shows PHP 2,200.00 sold, so it reads 100.
    [2199.996, '100', 100],
  ])('today card at %s of PHP 2,200 reads %s%%', async (todaysSales, text, now) => {
    const q = await mount(<RecoveryTodayCard data={{ ...nearToday, todaysSales }} />);
    expect(q.getByText(`${text}% of today's target recorded`)).toBeTruthy();
    expect(q.getByRole('progressbar', { name: `${text}% of today's target recorded` }).props.accessibilityValue.now).toBe(now);
  });
  it('target breakdown', async () => {
    const q = await mount(<RecoveryTargetBreakdown sales={2199.99} target={2200} />);
    expect(q.getByRole('progressbar', { name: '<100% of the target covered by recorded sales' }).props.accessibilityValue.now).toBe(99);
  });
  it('recovery meter', async () => {
    const q = await mount(<RecoveryMeter data={nearToday} />);
    expect(q.getByText(/needed this month \(<100%\)$/)).toBeTruthy();
    expect(q.getByRole('progressbar', { name: 'Expenses paid by sales so far' }).props.accessibilityValue.now).toBe(99);
  });
  it.each([
    ['hero', () => <RecoveryCoachCard data={chartRecovery} period={nearPeriod} isCurrentMonth />, 'Expenses paid by sales', 'Expenses paid by sales'],
    ["today's goal", () => <TodayGoalCard data={nearToday} />, "Today's goal", "Today's goal"],
    ['progress bar default', () => <ProgressBar percent={99.96} color="#000" label="Plain progress" />, 'Plain progress', 'Plain progress'],
    ['pace card', () => <RecoveryPaceCard period={nearPeriod} />, 'Expenses paid by sales this period', 'Expenses paid by sales this period'],
    ['today card', () => <RecoveryTodayCard data={nearToday} />, "Today's sales coverage", "Today's sales coverage"],
    ['meter', () => <RecoveryMeter data={nearToday} />, 'Expenses paid by sales so far', 'Expenses paid by sales so far'],
    ['home today', () => <TodayGoalSummary recovery={nearToday} statusLabel="Below target" tone="critical" basisNote={null} onOpenRecovery={vi.fn()} action={null} />, "Today's sales goal", 'Sales goals'],
    ['home month', () => <TodayGoalSummary recovery={nearToday} statusLabel="Below target" tone="critical" basisNote={null} onOpenRecovery={vi.fn()} action={null} />, 'Monthly expenses covered by sales', 'Sales goals'],
  ] as const)('%s readout says under 100, never 100.0', async (_name, node, plot, readout) => {
    const q = await mount(node());
    const explore = q.queryByRole('button', { name: `Explore ${plot} values` });
    if (explore) await fireEvent.press(explore); else await tapChart(q, plot);
    const name = chartReadout(q, readout).props.accessibilityLabel;
    expect(name).toContain('<100%');
    expect(name).not.toMatch(/(?<!<)100(\.0)?%/);
  });
  it('home goal summary', async () => {
    const q = await mount(<TodayGoalSummary recovery={nearToday} statusLabel="Below target" tone="critical" basisNote={null} onOpenRecovery={vi.fn()} action={null} />);
    expect(q.getByText('<100%')).toBeTruthy();
    expect(q.getByRole('progressbar', { name: "Today's sales goal" }).props.accessibilityValue.now).toBe(99);
    expect(q.getByRole('progressbar', { name: 'Monthly expenses covered by sales' }).props.accessibilityValue.now).toBe(99);
  });
});

describe('Home chart exploration', () => {
  it('does not announce a loss for a sub-centavo cancellation residue', async () => {
    const q = await mount(<MoneyFlowPanel sales={0.3} expenses={0.1 + 0.2} funds={1000} periodPhrase="in October" provenance={null} salesDelta={null} expensesDelta={null} netDelta={null} against={null} />);
    expect(q.getByLabelText('Net cash flow in October PHP 0')).toBeTruthy();
    expect(q.getByText('+PHP 0')).toBeTruthy();
    expect(StyleSheet.flatten(q.getByText('+PHP 0').props.style).color).toBe(LIGHT_HERO.goodInk);
    expect(q.queryByLabelText(/Net cash flow.*minus/)).toBeNull();
  });

  it('keeps a one-centavo loss negative in text, colour and accessibility', async () => {
    const q = await mount(<MoneyFlowPanel sales={100} expenses={100.01} funds={1000} periodPhrase="in October" provenance={null} salesDelta={null} expensesDelta={null} netDelta={null} against={null} />);
    expect(q.getByLabelText('Net cash flow in October minus PHP 0.01')).toBeTruthy();
    expect(StyleSheet.flatten(q.getByText('−PHP 0.01').props.style).color).toBe(LIGHT_HERO.badInk);
  });

  it('explores both money-flow marks with exact cents and keeps provenance disclosure', async () => {
    const q = await mount(<MoneyFlowPanel sales={1000.25} expenses={250.75} funds={2000.50} periodPhrase="in October" provenance="Opening funds plus sales, less expenses" salesDelta={null} expensesDelta={null} netDelta={null} against={null} />);
    await fireEvent.press(q.getByRole('button', { name: /^Money in values,/ }));
    expect(chartReadout(q, 'Money flow').props.accessibilityLabel).toContain('Recorded sales: PHP 1,000.25');
    await fireEvent(q.getByRole('button', { name: /^Money out values,/ }), 'hoverIn');
    expect(chartReadout(q, 'Money flow').props.accessibilityLabel).toContain('Recorded expenses: PHP 250.75');
    await fireEvent(q.getByRole('button', { name: /^Money out values,/ }), 'hoverOut');
    expect(chartReadout(q, 'Money flow').props.accessibilityLabel).toContain('Recorded sales');
    await fireEvent.press(q.getByRole('button', { name: 'How available funds are worked out' }));
    expect(q.getByText('Opening funds plus sales, less expenses')).toBeTruthy();
  });
  it('explores day/month goal figures without opening recovery', async () => {
    const open = vi.fn();
    const q = await mount(<TodayGoalSummary recovery={chartRecovery} statusLabel="Below target" tone="critical" basisNote="Monthly estimate" onOpenRecovery={open} action={null} />);
    await tapChart(q, "Today's sales goal");
    expect(chartReadout(q, 'Sales goals').props.accessibilityLabel).toContain('Sales recorded: PHP 0.00');
    expect(chartReadout(q, 'Sales goals').props.accessibilityLabel).toContain("Today's target: PHP 150.75");
    await tapChart(q, 'Monthly expenses covered by sales');
    expect(chartReadout(q, 'Sales goals').props.accessibilityLabel).toContain('Monthly expenses: PHP 1,000.50');
    expect(open).not.toHaveBeenCalled();
  });
  it('maps spending segments by amount and retains navigation actions', async () => {
    const trends = vi.fn(); const flow = vi.fn();
    const q = await mount(<SpendingSplitCard rows={chartCategories} onTrends={trends} onMoneyFlow={flow} />);
    await tapChart(q, 'Spending split', 280);
    expect(chartReadout(q, 'Spending split').props.accessibilityLabel).toContain('Rent. Spending: PHP 250.75');
    expect(chartReadout(q, 'Spending split').props.accessibilityLabel).toContain('25.0%');
    expect(trends).not.toHaveBeenCalled(); expect(flow).not.toHaveBeenCalled();
  });
});

describe('Recovery chart exploration', () => {
  it('explores coverage and current day, retaining progressbar summaries', async () => {
    const q = await mount(<><RecoveryCoachCard data={chartRecovery} period={chartPeriod} isCurrentMonth /><TodayGoalCard data={chartRecovery} /></>);
    await tapChart(q, 'Expenses paid by sales');
    expect(chartReadout(q, 'Expenses paid by sales').props.accessibilityLabel).toContain('Sales recorded: PHP 400.25');
    expect(chartReadout(q, 'Expenses paid by sales').props.accessibilityLabel).toContain('Sales coverage target: PHP 1,000.50');
    await tapChart(q, "Today's goal");
    expect(chartReadout(q, "Today's goal").props.accessibilityLabel).toContain('Sales recorded: PHP 0.00');
    expect(q.getAllByRole('progressbar')).toHaveLength(2);
  });
  it('keeps calendar closed/future days distinct and preserves the existing day modal', async () => {
    const q = await mount(<DayCalendar period={chartPeriod} rows={chartCoverage} />);
    // No Explore link on the Recovery target screen: focusing a day previews it.
    expect(q.queryByRole('button', { name: /^Explore / })).toBeNull();
    await fireEvent(q.getByRole('button', { name: /^Thu, Oct 1,/ }), 'focus');
    expect(chartReadout(q, "Each day's sales").props.accessibilityLabel).toContain('Sales recorded: PHP 0.00');
    await fireEvent(q.getByRole('button', { name: /^Fri, Oct 2,/ }), 'focus');
    expect(chartReadout(q, "Each day's sales").props.accessibilityLabel).toContain('Closed day');
    // A future day is disabled, so it previews through its cell's pointer handler.
    let futureCell = q.getByRole('button', { name: /^Sun, Oct 4,/ }).parent;
    while (futureCell && !futureCell.props.onPointerEnter) futureCell = futureCell.parent;
    await fireEvent(futureCell!, 'pointerEnter', { nativeEvent: { pointerType: 'mouse', buttons: 0 } });
    expect(chartReadout(q, "Each day's sales").props.accessibilityLabel).toContain('Future day');
    expect(chartReadout(q, "Each day's sales").props.accessibilityLabel).not.toContain('Sales recorded: PHP 0.00');
    await fireEvent.press(q.getByRole('button', { name: /^Thu, Oct 1,/ }));
    expect(q.getByRole('button', { name: 'Done' })).toBeTruthy();
    await tapChart(q, 'Sold');
    expect(chartReadout(q, 'Sold').props.accessibilityLabel).toContain('Sold: PHP 0.00');
    await tapChart(q, 'Target');
    expect(chartReadout(q, 'Target').props.accessibilityLabel).toContain('PHP 100.05');
    await fireEvent.press(q.getByRole('button', { name: 'Done' }));
    expect(q.queryByRole('button', { name: 'Done' })).toBeNull();
  });
  it.each(['mouse', 'pen'])('previews a disabled future calendar cell through its parent for %s and clears it on leave', async (pointerType) => {
    const rows = [...chartCoverage, { date: '2026-10-04', sales: 0, neededTarget: 200.05, gap: -200.05, status: 'below' as const, isOperatingDay: true }];
    const q = await mount(<DayCalendar period={chartPeriod} rows={rows} />);
    const future = q.getByRole('button', { name: 'Sun, Oct 4, not yet recorded' });
    expect(future.props.accessibilityState.disabled).toBe(true);
    expect(future.props.accessibilityLabel).not.toContain('sold');
    let cell = future.parent;
    while (cell && !cell.props.onPointerEnter) cell = cell.parent;
    if (!cell) throw new Error('Future calendar cell has no parent pointer handler');
    await fireEvent(cell, 'pointerEnter', { nativeEvent: { pointerType, buttons: 0 } });
    const name = chartReadout(q, "Each day's sales").props.accessibilityLabel;
    expect(name).toContain('Sun, Oct 4');
    expect(name).toContain('Sales recorded: Not yet recorded');
    expect(name).toContain('Daily target: PHP 200.05');
    expect(name).not.toContain('Sales recorded: PHP 0.00');
    await fireEvent.press(future);
    expect(q.queryByRole('button', { name: 'Done' })).toBeNull();
    await fireEvent(cell, 'pointerLeave', { nativeEvent: { pointerType } });
    expect(queryChartReadout(q, "Each day's sales")).toBeNull();
  });
  it('keeps every calendar cell one fixed height, with or without a sale, so a week never stretches', async () => {
    const q = await mount(<DayCalendar period={chartPeriod} rows={chartCoverage} />);
    const cellOf = (name: RegExp) => {
      let cell = q.getByRole('button', { name }).parent;
      while (cell && !cell.props.onPointerEnter) cell = cell.parent;
      return StyleSheet.flatten(cell!.props.style);
    };
    const heights = [/^Thu, Oct 1,/, /^Fri, Oct 2,/, /^Sat, Oct 3,/, /^Sun, Oct 4,/].map((name) => {
      const style = cellOf(name);
      expect(style.minHeight).toBeUndefined();
      return style.height;
    });
    expect(new Set(heights).size).toBe(1);
    // The day and the amount (Oct 3 sold PHP 150.75) fit inside that height.
    const amount = StyleSheet.flatten(q.getByText('151').props.style);
    expect(2 * amount.lineHeight + 3 * 2 + 2 + 3).toBeLessThanOrEqual(heights[0]);
  });
  it('ignores touch and pressed mouse movement over a future calendar cell', async () => {
    const q = await mount(<DayCalendar period={chartPeriod} rows={chartCoverage} />);
    const future = q.getByRole('button', { name: 'Sun, Oct 4, not yet recorded' });
    let cell = future.parent;
    while (cell && !cell.props.onPointerEnter) cell = cell.parent;
    if (!cell) throw new Error('Future calendar cell has no parent pointer handler');
    await fireEvent(cell, 'pointerEnter', { nativeEvent: { pointerType: 'touch', buttons: 0 } });
    expect(queryChartReadout(q, "Each day's sales")).toBeNull();
    await fireEvent(cell, 'pointerEnter', { nativeEvent: { pointerType: 'mouse', buttons: 1 } });
    expect(queryChartReadout(q, "Each day's sales")).toBeNull();
    await fireEvent.press(future);
    expect(q.queryByRole('button', { name: 'Done' })).toBeNull();
  });
  it('explores checkpoint marks with pending values and status', async () => {
    const q = await mount(<CheckpointFlags checkpoints={chartCheckpoints} today="2026-10-03" />);
    const marks = q.getAllByRole('button', { name: /^Checkpoint / });
    await fireEvent.press(marks[0]!);
    expect(chartReadout(q, 'Weekly checkpoints').props.accessibilityLabel).toContain('Goal so far: PHP 200.25. Sales recorded: PHP 100.00');
    await fireEvent(marks[1]!, 'hoverIn');
    expect(chartReadout(q, 'Weekly checkpoints').props.accessibilityLabel).toContain('Next check');
    await fireEvent(marks[1]!, 'hoverOut');
    expect(chartReadout(q, 'Weekly checkpoints').props.accessibilityLabel).toContain('Behind target');
  });
  it('names remaining target and estimated operating-day tiles', async () => {
    const q = await mount(<DailyTargetBreakdown period={{ ...chartPeriod, operatingDaysIsApproximated: true }} />);
    await tapChart(q, 'Remaining target breakdown');
    expect(chartReadout(q, 'Daily target breakdown').props.accessibilityLabel).toContain('Remaining target: PHP 600.25');
    await tapChart(q, 'Open days left');
    expect(chartReadout(q, 'Daily target breakdown').props.accessibilityLabel).toMatch(/Operating days: .*3 days/);
    expect(chartReadout(q, 'Daily target breakdown').props.accessibilityLabel).toContain('Operating days are estimated');
  });
  it('explores legacy meter, pace, today and target breakdown charts', async () => {
    const q = await mount(<><RecoveryMeter data={chartRecovery} /><RecoveryPaceCard period={chartPeriod} /><RecoveryTodayCard data={chartRecovery} /><RecoveryTargetBreakdown sales={400.25} target={1000.50} /></>);
    for (const [label, amount] of [['Expenses paid by sales so far', '400.25'], ["Today's progress", '150.75'], ['Expenses paid by sales this period', '1,000.50'], ["Today's sales coverage", '150.75'], ['Target breakdown', '600.25']]) {
      // RecoveryMeter is not on any screen and keeps its link; the Recovery target cards open on a tap.
      const explore = q.queryByRole('button', { name: `Explore ${label} values` });
      if (explore) await fireEvent.press(explore); else await tapChart(q, label!);
      expect(chartReadout(q, label!).props.accessibilityLabel).toContain(amount);
    }
  });
  it('resets a recovery value when period boundaries change with equal totals', async () => {
    const q = await mount(<RecoveryCoachCard data={chartRecovery} period={chartPeriod} isCurrentMonth />);
    await tapChart(q, 'Expenses paid by sales');
    await q.rerender(<ThemeProvider initialMode="classic"><RecoveryCoachCard data={chartRecovery} period={{ ...chartPeriod, start: '2026-09-01', end: '2026-09-05' }} isCurrentMonth={false} /></ThemeProvider>);
    expect(queryChartReadout(q, 'Expenses paid by sales')).toBeNull();
  });
});
