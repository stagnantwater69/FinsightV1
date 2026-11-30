import { describe, expect, it } from "vitest";
import { claimNextBatch } from "../src/lib/loadMoreGuard";

describe("claimNextBatch", () => {
  it("fetches a cursor once however many end-of-list events arrive", () => {
    const claimed = { current: null as string | null };
    expect(claimNextBatch(claimed, "c1", false)).toBe(true);
    expect(claimNextBatch(claimed, "c1", false)).toBe(false);
    expect(claimNextBatch(claimed, "c1", false)).toBe(false);
    expect(claimNextBatch(claimed, "c2", false)).toBe(true);
  });

  it("does nothing at the end of the data or while another read runs", () => {
    const claimed = { current: null as string | null };
    expect(claimNextBatch(claimed, null, false)).toBe(false);
    expect(claimNextBatch(claimed, "c1", true)).toBe(false);
    expect(claimed.current).toBeNull();
  });

  it("can claim the same cursor again after the list starts over", () => {
    const claimed = { current: null as string | null };
    claimNextBatch(claimed, "c1", false);
    claimed.current = null;
    expect(claimNextBatch(claimed, "c1", false)).toBe(true);
  });
});
