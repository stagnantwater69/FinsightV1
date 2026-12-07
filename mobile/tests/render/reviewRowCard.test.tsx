import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react-native';
import { ThemeProvider } from '../../src/context/ThemeContext';
import { ReviewRowCard } from '../../src/screens/records/importCsv/ReviewRowCard';
import type { AnalysedRow } from '../../src/lib/csvImport';

afterEach(cleanup);

function renderRow(problem: AnalysedRow['problem']) {
  const row = {
    rowNumber: 10,
    values: { date: '2026-11-12', description: 'Ice for cooler', amount: 'abc' },
    problem,
    rowType: 'expense',
    excluded: false,
  } as AnalysedRow;
  return render(
    <ThemeProvider initialMode="light">
      <ReviewRowCard row={row} corrected={{}} selecting={false} selected={false} disabled={false} duplicate={false}
        duplicateStale={false} signedAmounts={false} onEdit={vi.fn()} onSelect={vi.fn()} onRestore={vi.fn()} onSetNotDuplicate={vi.fn()} />
    </ThemeProvider>,
  );
}

describe('ReviewRowCard invalid amount', () => {
  it('names the amount invalid and shows the raw text once when the problem already quotes it', async () => {
    const q = await renderRow({ field: 'amount', reason: 'Invalid amount: "abc"' } as AnalysedRow['problem']);
    expect(q.getByText('Invalid amount')).toBeTruthy();
    expect(q.getAllByText('Invalid amount: "abc"')).toHaveLength(1);
  });

  it('keeps the raw amount visible when another problem leads the row', async () => {
    const q = await renderRow({ field: 'date', reason: 'Future date: "2027-01-20"' } as AnalysedRow['problem']);
    expect(q.getByText('Future date: "2027-01-20"')).toBeTruthy();
    expect(q.getByText('Invalid amount: "abc"')).toBeTruthy();
    expect(q.getByRole('button').props.accessibilityLabel).toContain('Invalid amount "abc"');
  });
});
