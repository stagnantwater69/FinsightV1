import type { RecordItem } from "./types";

/**
 * The record an add form just saved, handed to the Records list so the row
 * shows the moment the owner lands back on it instead of after the refetch.
 * Always the server's response, never one built from the form.
 */
export interface SavedRecord {
  record: RecordItem;
  at: number;
}

let pending: SavedRecord | null = null;

/** Older than this and the owner has moved on; the list's own fetch has it by then. */
const FRESH_MS = 15_000;

export function handOffSavedRecord(record: RecordItem, now = Date.now()): void {
  pending = { record, at: now };
}

/** Takes the handoff once, for this business only. */
export function takeSavedRecord(businessProfileId: number, now = Date.now()): SavedRecord | null {
  const handed = pending;
  pending = null;
  return handed && handed.record.businessProfileId === businessProfileId && now - handed.at < FRESH_MS ? handed : null;
}

/** The server's default record order: newest date first, expenses before sales on a day, then newest id. */
function before(a: RecordItem, b: RecordItem): boolean {
  const byDate = Date.parse(b.date) - Date.parse(a.date);
  if (byDate) return byDate < 0;
  if (a.type !== b.type) return a.type === "expense";
  return a.id > b.id;
}

/**
 * `rows` with `saved` placed where the server will put it, or null when it is
 * already there or belongs on a page that has not loaded yet.
 */
export function placeSavedRecord(rows: RecordItem[], saved: RecordItem, hasMore: boolean): RecordItem[] | null {
  if (rows.some((row) => row.type === saved.type && row.id === saved.id)) return null;
  const at = rows.findIndex((row) => before(saved, row));
  if (at === -1) return hasMore ? null : [...rows, saved];
  return [...rows.slice(0, at), saved, ...rows.slice(at)];
}
