import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react-native';

const apiGet = vi.fn();
const apiPost = vi.fn();

vi.mock('../../src/lib/api', () => ({
  api: {
    get: (...args: unknown[]) => apiGet(...args),
    post: (...args: unknown[]) => apiPost(...args),
  },
  errorMessage: (err: unknown) => (err instanceof Error ? err.message : 'Something went wrong.'),
  ApiError: class ApiError extends Error {},
}));

const { HeldLargeExpensesCard } = await import('../../src/components/HeldLargeExpensesCard');
const { ThemeProvider } = await import('../../src/context/ThemeContext');

afterEach(() => {
  cleanup();
  apiGet.mockReset();
  apiPost.mockReset();
});

function renderCard(onChanged = vi.fn()) {
  return render(
    <ThemeProvider initialMode="light">
      <HeldLargeExpensesCard businessProfileId={7} refreshKey={null} onChanged={onChanged} />
    </ThemeProvider>,
  );
}

describe('HeldLargeExpensesCard', () => {
  it('shows nothing when no large expense is on hold', async () => {
    apiGet.mockResolvedValue({ count: 0, total: 0, ids: [], sample: [] });
    const queries = await renderCard();
    await waitFor(() => expect(apiGet).toHaveBeenCalledWith('/records/large-expenses/held', { businessProfileId: 7 }));
    expect(queries.queryByText(/counted yet/)).toBeNull();
  });

  it('confirms exactly the previewed ids after the owner agrees', async () => {
    apiGet.mockResolvedValue({
      count: 2, total: 15000, ids: [5, 6],
      sample: [{ id: 5, date: '2026-03-04', description: 'Freezer', amount: 9000 }, { id: 6, date: '2026-03-05', description: 'Oven', amount: 6000 }],
    });
    apiPost.mockResolvedValue({ confirmed: 2 });
    const onChanged = vi.fn();
    const queries = await renderCard(onChanged);

    expect(await queries.findByText("2 large expenses aren't counted yet")).toBeTruthy();
    await fireEvent.press(queries.getByRole('button', { name: 'Confirm all 2' }));
    expect(apiPost).not.toHaveBeenCalled();
    await fireEvent.press(await queries.findByRole('button', { name: 'Confirm 2' }));
    await waitFor(() => expect(apiPost).toHaveBeenCalledExactlyOnceWith('/records/large-expenses/confirm', { businessProfileId: 7, expenseIds: [5, 6] }));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });
});
