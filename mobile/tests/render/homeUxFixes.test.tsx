import React from 'react';
import { render } from '@testing-library/react-native';
import { describe, expect, it } from 'vitest';
import { ThemeProvider } from '../../src/context/ThemeContext';
import { MoneyFlowPanel } from '../../src/components/HomeVisuals';

const mount = (node: React.ReactNode) => render(<ThemeProvider initialMode="light">{node}</ThemeProvider>);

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
