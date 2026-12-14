import { describe, expect, it } from "vitest";
import {
  DEFAULT_THRESHOLD_PERCENT,
  thresholdPercentToPesos,
  thresholdPesosToPercent,
} from "./largeExpenseThreshold";

/**
 * The threshold is the one figure the owner sees in different units from the
 * ones it is stored in, so these tests pin the seam. A conversion that drifts
 * would change which expenses get flagged for review — silently, and only for
 * businesses whose numbers happen to expose the error.
 */
describe("threshold conversion", () => {
  it("turns a percent into the peso amount it represents", () => {
    expect(thresholdPercentToPesos(500_000, 20)).toBe(100_000);
    expect(thresholdPercentToPesos(60_000, 25)).toBe(15_000);
  });

  it("round-trips a typed amount back to a percent", () => {
    expect(thresholdPesosToPercent(500_000, 100_000)).toBe(20);
    expect(thresholdPercentToPesos(500_000, thresholdPesosToPercent(500_000, 75_000))).toBe(75_000);
  });

  /*
   * The case that would otherwise reach the API as a rejected `0` or `NaN`:
   * a percentage of nothing is undefined, and an owner who has not filled in
   * their monthly expenses must not be blocked by a field they never saw.
   */
  it("falls back to the default when no percentage can be derived", () => {
    expect(thresholdPesosToPercent(0, 5_000)).toBe(DEFAULT_THRESHOLD_PERCENT);
    expect(thresholdPesosToPercent(500_000, 0)).toBe(DEFAULT_THRESHOLD_PERCENT);
    expect(thresholdPesosToPercent(Number.NaN, 5_000)).toBe(DEFAULT_THRESHOLD_PERCENT);
  });

  /** The API's ceiling is 999.99; a strange choice must not become a failed save. */
  it("clamps rather than rejecting an out-of-range amount", () => {
    expect(thresholdPesosToPercent(1_000, 1_000_000)).toBe(999.99);
  });
});
