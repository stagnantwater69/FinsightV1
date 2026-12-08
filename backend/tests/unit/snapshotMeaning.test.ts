import { describe, expect, it } from "vitest";
import { snapshotMeaning } from "../../src/services/aiContext.service";
import { statedFigures } from "../../src/services/aiAnswer.service";

const base = {
  totalCurrent: 0, totalPrevious: 0, salesTotal: 0, trends: [], needsReview: 0, flagged: 0,
  recoveryStatus: "on_pace" as const,
};

describe("snapshotMeaning", () => {
  it("names the category that moved most in the overall direction", () => {
    const text = snapshotMeaning({
      ...base,
      totalCurrent: 900, totalPrevious: 500, salesTotal: 600,
      trends: [
        { categoryName: "Rent", current: 300, previous: 300 },
        { categoryName: "Supplies", current: 400, previous: 100 },
        { categoryName: "Wages", current: 200, previous: 100 },
      ],
    }).join("\n");
    expect(text).toContain("spending is higher");
    expect(text).toContain("Supplies changed the most");
    expect(text).toContain("counted expenses were more than sales");
  });

  it("never carries a figure the answer check would have to bind", () => {
    const text = snapshotMeaning({
      ...base, totalCurrent: 100, totalPrevious: 900, salesTotal: 5000, needsReview: 3, flagged: 2, recoveryStatus: "behind",
      trends: [{ categoryName: "Stock", current: 100, previous: 900 }],
    }).join("\n");
    expect(text).toContain("spending is lower");
    expect(text).toContain("sales recorded this period covered");
    expect(text).toContain("Needs review");
    expect(statedFigures(text)).toEqual([]);
  });
});
