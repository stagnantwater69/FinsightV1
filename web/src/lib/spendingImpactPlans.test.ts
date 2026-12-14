import { describe, expect, it } from "vitest";
import { termPreview } from "./spendingImpactPlans";

describe("termPreview", () => {
  it("matches the server's flat-interest estimate", () => {
    // ₱25,000 over 6 months at 3%: the server showed ₱4,916.66 a month and ₱4,500.00 interest.
    expect(termPreview(25_000, 6, 3)).toEqual({ monthly: 4_916.66, totalInterest: 4_500 });
    expect(termPreview(500, 6, 3)).toEqual({ monthly: 98.33, totalInterest: 90 });
    expect(termPreview(500, 3, 0)).toEqual({ monthly: 166.66, totalInterest: 0 });
  });
});
