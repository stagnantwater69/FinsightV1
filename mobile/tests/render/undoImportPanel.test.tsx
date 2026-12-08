import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, waitFor } from '@testing-library/react-native';

const get = vi.fn();
const post = vi.fn();
vi.mock('../../src/lib/api', () => ({ api: { get, post }, errorMessage: (error: Error) => error.message }));
const { ThemeProvider } = await import('../../src/context/ThemeContext');
const { UndoImportPanel } = await import('../../src/components/UndoImportPanel');

async function renderPanel(onUndone = vi.fn()) {
  const queries = await render(
    <ThemeProvider initialMode="light">
      <UndoImportPanel batchId={7} businessProfileId={3} onUndone={onUndone} />
    </ThemeProvider>,
  );
  return { queries, onUndone };
}

describe('undo import panel', () => {
  beforeEach(() => {
    get.mockReset();
    post.mockReset();
  });

  it('keeps edited records unless the owner ticks the box', async () => {
    get.mockResolvedValue({ records: 5, editedRecords: 2 });
    post.mockResolvedValue({ deleted: 3, kept: 2, status: 'Partly undone' });
    const { queries, onUndone } = await renderPanel();

    await fireEvent.press(queries.getByText('Undo this import'));
    await waitFor(() => expect(queries.getByText(/deletes 3 records/)).toBeTruthy());
    await fireEvent.press(queries.getByText('Undo import'));

    await waitFor(() => expect(onUndone).toHaveBeenCalled());
    expect(post).toHaveBeenCalledWith('/records/csv-imports/batches/7/undo', { includeEdited: false }, { cacheScope: { businessProfileId: 3 } });
  });

  it('sends includeEdited when the box is ticked', async () => {
    get.mockResolvedValue({ records: 5, editedRecords: 2 });
    post.mockResolvedValue({ deleted: 5, kept: 0, status: 'Undone' });
    const { queries } = await renderPanel();

    await fireEvent.press(queries.getByText('Undo this import'));
    await waitFor(() => expect(queries.getByText('Also delete the 2 records I edited')).toBeTruthy());
    await fireEvent.press(queries.getByText('Also delete the 2 records I edited'));
    expect(queries.getByText(/deletes 5 records/)).toBeTruthy();
    await fireEvent.press(queries.getByText('Undo import'));

    await waitFor(() => expect(post).toHaveBeenCalled());
    expect(post.mock.calls[0][1]).toEqual({ includeEdited: true });
  });

  it('says so instead of asking when nothing is left', async () => {
    get.mockResolvedValue({ records: 0, editedRecords: 0 });
    const { queries } = await renderPanel();

    await fireEvent.press(queries.getByText('Undo this import'));
    await waitFor(() => expect(queries.getByText('This import has no records left to remove.')).toBeTruthy());
    expect(post).not.toHaveBeenCalled();
  });
});
