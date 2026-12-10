import { describe, expect, it } from "vitest";
import { amountFlagEvidence } from "../src/lib/findingEvidence";

describe("amountFlagEvidence", () => {
  it("says the range, the rule and the owner's effect in web's words, and only what was stored", () => {
    expect(amountFlagEvidence({ q1: 400, q3: 800, zScoreThreshold: 3, iqrFenceMultiplier: 3, minimumDeviationFraction: 0.15, stricterAfterFeedback: true })).toEqual([
      "Your usual range here is ₱400.00 to ₱800.00.",
      "FinSight flags an amount more than 3 standard deviations from the average, or more than 3 times the usual range's width outside that range, when it is also at least 15% away from the average.",
      "You marked recent flags here as normal, so FinSight now flags only bigger jumps in this category.",
    ]);
    expect(amountFlagEvidence({ categoryMean: 600 })).toEqual([]);
    expect(amountFlagEvidence(null)).toEqual([]);
  });
});
