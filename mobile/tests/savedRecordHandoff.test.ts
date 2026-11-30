import { describe, expect, it } from 'vitest';
import { handOffSavedRecord, placeSavedRecord, takeSavedRecord } from '../src/lib/savedRecordHandoff';
import type { RecordItem } from '../src/lib/types';

const row = (id: number, date: string, type: RecordItem['type'] = 'expense', businessProfileId = 7): RecordItem => ({
  id, type, businessProfileId, date: `${date}T00:00:00.000Z`, description: `r${id}`, amount: 100, source: 'MANUAL_ENTRY',
  reviewStatus: 'Reviewed', duplicateStatus: 'Not a Duplicate', duplicateOfRecordId: null, createdAt: `${date}T08:00:00.000Z`,
} as RecordItem);

describe('saved record handoff', () => {
  it('hands the record over once, and only to its own business', () => {
    handOffSavedRecord(row(9, '2026-11-30'), 1_000);
    expect(takeSavedRecord(8, 1_001)).toBeNull();
    handOffSavedRecord(row(9, '2026-11-30'), 1_000);
    expect(takeSavedRecord(7, 1_001)?.record.id).toBe(9);
    expect(takeSavedRecord(7, 1_002)).toBeNull();
  });

  it('drops a handoff the owner never came back for', () => {
    handOffSavedRecord(row(9, '2026-11-30'), 1_000);
    expect(takeSavedRecord(7, 1_000 + 60_000)).toBeNull();
  });
});

describe('placeSavedRecord', () => {
  const rows = [row(5, '2026-11-30', 'sales'), row(4, '2026-11-28'), row(3, '2026-11-28', 'sales'), row(2, '2026-11-20')];
  const ids = (list: RecordItem[] | null) => list?.map((r) => `${r.type[0]}${r.id}`);

  it('puts a new record where the server orders it: date, then expenses first, then newest', () => {
    expect(ids(placeSavedRecord(rows, row(9, '2026-11-30'), false))).toEqual(['e9', 's5', 'e4', 's3', 'e2']);
    expect(ids(placeSavedRecord(rows, row(9, '2026-11-28', 'sales'), false))).toEqual(['s5', 'e4', 's9', 's3', 'e2']);
    expect(ids(placeSavedRecord(rows, row(9, '2026-11-29'), false))).toEqual(['s5', 'e9', 'e4', 's3', 'e2']);
  });

  it('leaves a backdated record to the page it belongs on', () => {
    expect(placeSavedRecord(rows, row(9, '2026-10-01'), true)).toBeNull();
    expect(ids(placeSavedRecord(rows, row(9, '2026-10-01'), false))).toEqual(['s5', 'e4', 's3', 'e2', 'e9']);
  });

  it('does nothing once the list already has it', () => {
    expect(placeSavedRecord(rows, row(4, '2026-11-28'), false)).toBeNull();
  });
});
