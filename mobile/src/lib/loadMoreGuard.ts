/**
 * Whether to fetch the batch after `cursor` now. A fast fling fires
 * end-of-list several times before React re-renders with the loading flag,
 * so the claim is kept in a ref: the second call for the same cursor is
 * refused. Reset `claimed.current` to null when the list starts over.
 */
export function claimNextBatch(claimed: { current: string | null }, cursor: string | null, busy: boolean): cursor is string {
  if (!cursor || busy || claimed.current === cursor) return false;
  claimed.current = cursor;
  return true;
}
