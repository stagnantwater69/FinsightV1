import { describe, expect, it, vi } from "vitest";
import { answerTrace, groundAnswer } from "../../src/services/aiAnswer.service";
import { amountFlagEvidence } from "../../src/lib/findingReasons";
import { confidenceReason, type ReductionOpportunity } from "../../src/services/reductionOpportunity.service";
import type { AskInput, AskResult } from "../../src/services/ai.service";

/**
 * The parts of an answer that explain how FinSight reached it. Each is built
 * from what the server did or stored, never from the model's text.
 */

describe("answerTrace — How Fin got this", () => {
  it("names the period's origin, the work that ran and how the check went", () => {
    expect(answerTrace({
      period: "March 2026",
      periodSource: "page",
      intents: ["breakdown:expense:month", "tool:find_records", "whatif:cut", "starter:open-findings", "follow-up"],
      amountCheck: "revised",
    })).toEqual([
      "Period: March 2026, the period the page you asked from was showing.",
      "Totalled your expenses by month in the database.",
      "Searched your records with the filters in your question.",
      "Ran the cost-cut what-if on your real category totals.",
      "Read your question as a follow-up to the one before.",
      "The first draft had an amount FinSight couldn't match to your records, so Fin rewrote it before you saw it.",
    ]);
  });

  it("says nothing about a period it did not use, and always reports the check", () => {
    expect(answerTrace({ period: null, periodSource: null, intents: [], amountCheck: "passed" })).toEqual([
      "Checked the peso amounts and percentages in the answer against your records and your question.",
    ]);
  });

  it("rides on every grounded answer, and reports a trimmed one honestly", async () => {
    const bad = "Your rent expense was PHP 900.00.";
    const ask = vi.fn(async (_input: AskInput): Promise<AskResult> => ({ answer: bad, provider: "gemini" }));
    const result = await groundAnswer(ask, {
      context: "Rent: PHP 100.00", question: "Was rent high?", references: new Map(),
      period: "this week", periodSource: "question",
    });
    expect(result.metadata.amountCheck).toBe("trimmed");
    expect(result.metadata.trace).toEqual([
      "Period: this week, named in your question.",
      "A sentence was removed because FinSight couldn't match an amount in it to your records.",
    ]);
  });
});

describe("amountFlagEvidence — the flag's rule and learning, for the chat", () => {
  it("states the full rule, including the deviation floor, and the owner's effect", () => {
    expect(amountFlagEvidence({
      q1: 400, q3: 800, zScoreThreshold: 3, iqrFenceMultiplier: 3, minimumDeviationFraction: 0.15, stricterAfterFeedback: true,
    })).toEqual([
      "Rule: flagged when an amount is more than 3 standard deviations from the category average, or more than 3 times the usual range's width outside that range, and also at least 15 percent away from the average",
      "Learned from the owner: recent flags in this category were marked as normal, so FinSight now flags only bigger jumps here",
    ]);
    expect(amountFlagEvidence({ categoryMean: 600, stricterAfterFeedback: false })).toEqual([]);
  });

  it("adds no figure the answer checker could accept for a wrong average", async () => {
    // Reproduces GPT's finding: with the range in context, "usual average ... PHP 800.00" (the Q3) passed.
    const context = [
      "- Compared against: the owner's usual PHP 600.00 in this category, across 12 past record(s)",
      ...amountFlagEvidence({ q1: 400, q3: 800, zScoreThreshold: 2, iqrFenceMultiplier: 1.5, minimumDeviationFraction: 0.15 }).map((l) => `- ${l}`),
    ].join("\n");
    expect(context).not.toMatch(/PHP (400|800)/);
    const wrong = "The usual average in this category is PHP 800.00.";
    const ask = vi.fn(async (_input: AskInput): Promise<AskResult> => ({ answer: wrong, provider: "gemini" }));
    const result = await groundAnswer(ask, { context, question: "Why was this flagged?", references: new Map() });
    expect(result.metadata.amountCheck).toBe("trimmed");

    // The hazard itself: the old range line lets the same wrong answer through.
    const withRange = `${context}\n- Usual range: PHP 400.00 to PHP 800.00 (the middle half of past amounts in this category)`;
    const leaked = await groundAnswer(ask, { context: withRange, question: "Why was this flagged?", references: new Map() });
    expect(leaked.metadata.amountCheck).toBe("passed");
  });
});

describe("confidenceReason — why an opportunity is strong, moderate or limited", () => {
  const evidence = {
    currentAmount: 5000, previousAmount: 3000, changeAmount: 2000, changePercent: 66.7,
    expenseSharePercent: 35, recordCount: 6, unusualRecordCount: 0, possibleDuplicateCount: 0,
  };
  const opp = (over: Partial<ReductionOpportunity>): Pick<ReductionOpportunity, "type" | "confidence" | "evidence"> => ({
    type: "CATEGORY_PRESSURE", confidence: "strong", evidence, ...over,
  });

  it("names both signals when strong, and the one when moderate", () => {
    expect(confidenceReason(opp({}))).toBe(
      "Strong: two signals agree: it is 35.0% of this period's expenses, and it rose 66.7% from the previous period.",
    );
    expect(confidenceReason(opp({ confidence: "moderate", evidence: { ...evidence, changePercent: 5 } }))).toBe(
      "Moderate: one signal (it is 35.0% of this period's expenses). FinSight calls it strong only when a second signal agrees.",
    );
  });

  it("explains limited confidence by what is missing", () => {
    expect(confidenceReason(opp({ confidence: "limited", evidence: { ...evidence, previousAmount: 0 } }))).toBe(
      "Limited: this category is new this period, so there is no earlier spending to compare it with.",
    );
    expect(confidenceReason(opp({ type: "RECORD_REVIEW_FIRST", confidence: "limited", evidence: { ...evidence, recordCount: 2 } }))).toBe(
      "Limited: only 2 records in this category this period, fewer than the 3 FinSight wants before it is sure.",
    );
  });

  it("counts the checks behind a records-first card", () => {
    expect(confidenceReason(opp({
      type: "RECORD_REVIEW_FIRST", confidence: "strong", evidence: { ...evidence, possibleDuplicateCount: 1, unusualRecordCount: 2 },
    }))).toBe("Strong: two separate checks point here: 1 possible duplicate and 2 unusual records.");
  });
});
